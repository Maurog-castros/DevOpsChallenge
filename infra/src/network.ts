import * as aws from '@pulumi/aws';
import * as pulumi from '@pulumi/pulumi';

import { cidrSubnet } from './cidr.js';
import { commonTags, resourceName, type InfraConfig } from './config.js';
import { permissionsBoundaryArn, serviceTrustPolicy } from './iam.js';

/**
 * Red de la aplicación.
 *
 *   VPC
 *   ├── Subredes públicas (una por AZ)  → ALB y NAT Gateways. Ruta 0.0.0.0/0 → IGW.
 *   └── Subredes privadas (una por AZ)  → tareas ECS. Sin ruta al IGW: salen a
 *                                         internet solo a través del NAT de su zona.
 *
 * Las tareas ECS nunca son alcanzables desde internet: no tienen IP pública y sus
 * subredes no tienen ruta de entrada. El único punto de entrada es el ALB.
 */

/** Número de zonas de disponibilidad (mínimo exigido por el ALB). */
export const AZ_COUNT = 2;

/** Bits que se agregan al prefijo de la VPC para cada subred (/16 → /20). */
const SUBNET_NEW_BITS = 4;

/**
 * Índices de subred dentro de la VPC. Las públicas usan 0..AZ_COUNT-1 y las privadas
 * los siguientes; el resto del rango queda libre para crecer (otra AZ, bases de datos).
 */
export function subnetCidrs(vpcCidr: string): { public: string[]; private: string[] } {
  const indexes = Array.from({ length: AZ_COUNT }, (_, i) => i);
  return {
    public: indexes.map((i) => cidrSubnet(vpcCidr, SUBNET_NEW_BITS, i)),
    private: indexes.map((i) => cidrSubnet(vpcCidr, SUBNET_NEW_BITS, AZ_COUNT + i)),
  };
}

/** Elige las primeras AZ_COUNT zonas; falla si la región no tiene suficientes. */
export function pickAvailabilityZones(names: readonly string[]): string[] {
  if (names.length < AZ_COUNT) {
    throw new Error(
      `La región necesita al menos ${AZ_COUNT} zonas disponibles (tiene ${names.length})`,
    );
  }
  return names.slice(0, AZ_COUNT);
}

/**
 * [EXTRA] Política del endpoint de S3: solo permite leer los buckets donde ECR guarda
 * las capas de las imágenes. Cualquier otro acceso a S3 desde las subredes privadas
 * (por ejemplo, exfiltrar datos a un bucket ajeno) queda bloqueado en este camino.
 */
export function s3EndpointPolicy(region: string): string {
  return JSON.stringify({
    Version: '2012-10-17',
    Statement: [
      {
        Sid: 'AllowEcrImageLayers',
        Effect: 'Allow',
        Principal: '*',
        Action: ['s3:GetObject'],
        Resource: [`arn:aws:s3:::prod-${region}-starport-layer-bucket/*`],
      },
    ],
  });
}

export interface NetworkArgs {
  config: InfraConfig;
}

export class Network extends pulumi.ComponentResource {
  public readonly vpcId: pulumi.Output<string>;
  public readonly vpcCidr: string;
  public readonly availabilityZones: pulumi.Output<string[]>;
  public readonly publicSubnetIds: pulumi.Output<string>[];
  public readonly privateSubnetIds: pulumi.Output<string>[];
  public readonly publicRouteTableId: pulumi.Output<string>;
  public readonly privateRouteTableIds: pulumi.Output<string>[];
  public readonly natGatewayIds: pulumi.Output<string>[];
  public readonly s3EndpointId: pulumi.Output<string>;
  public readonly defaultSecurityGroupId: pulumi.Output<string>;
  public readonly flowLogId: pulumi.Output<string>;
  public readonly flowLogGroupName: pulumi.Output<string>;

  constructor(name: string, args: NetworkArgs, opts?: pulumi.ComponentResourceOptions) {
    super('hello-api:network:Network', name, {}, opts);

    const cfg = args.config;
    const parent = { parent: this };
    const tags = (suffix: string) => ({ ...commonTags(cfg), Name: resourceName(cfg, suffix) });
    const region = aws.getRegionOutput({}, parent).region;

    // Zonas de disponibilidad: se consultan a AWS en lugar de escribirlas a mano.
    this.availabilityZones = aws
      .getAvailabilityZonesOutput(
        {
          state: 'available',
          filters: [{ name: 'opt-in-status', values: ['opt-in-not-required'] }],
        },
        parent,
      )
      .names.apply(pickAvailabilityZones);
    const azAt = (i: number) => this.availabilityZones.apply((azs) => azs[i] ?? '');

    // ---------------------------------------------------------------------------
    // VPC e Internet Gateway
    // ---------------------------------------------------------------------------
    this.vpcCidr = cfg.vpcCidr;
    const vpc = new aws.ec2.Vpc(
      `${name}-vpc`,
      {
        cidrBlock: cfg.vpcCidr,
        // Necesarios para resolver los endpoints de ECR y los VPC endpoints.
        enableDnsSupport: true,
        enableDnsHostnames: true,
        tags: tags('vpc'),
      },
      parent,
    );
    this.vpcId = vpc.id;

    const igw = new aws.ec2.InternetGateway(
      `${name}-igw`,
      { vpcId: vpc.id, tags: tags('igw') },
      parent,
    );

    // [EXTRA] El security group por defecto de la VPC permite todo el tráfico entre sus
    // miembros. Se deja sin reglas (CIS AWS Benchmark 5.4) para que asignarlo por error
    // no abra nada; los recursos usan security groups propios y explícitos.
    const defaultSg = new aws.ec2.DefaultSecurityGroup(
      `${name}-default-sg`,
      { vpcId: vpc.id, ingress: [], egress: [], tags: tags('default-sg-locked') },
      parent,
    );
    this.defaultSecurityGroupId = defaultSg.id;

    // ---------------------------------------------------------------------------
    // Subredes
    // ---------------------------------------------------------------------------
    const cidrs = subnetCidrs(cfg.vpcCidr);

    const publicSubnets = cidrs.public.map(
      (cidrBlock, i) =>
        new aws.ec2.Subnet(
          `${name}-public-${i}`,
          {
            vpcId: vpc.id,
            cidrBlock,
            availabilityZone: azAt(i),
            // Nada recibe IP pública por defecto: el ALB gestiona sus propias IPs.
            mapPublicIpOnLaunch: false,
            tags: { ...tags(`public-${i}`), Tier: 'public' },
          },
          parent,
        ),
    );

    const privateSubnets = cidrs.private.map(
      (cidrBlock, i) =>
        new aws.ec2.Subnet(
          `${name}-private-${i}`,
          {
            vpcId: vpc.id,
            cidrBlock,
            availabilityZone: azAt(i),
            mapPublicIpOnLaunch: false,
            tags: { ...tags(`private-${i}`), Tier: 'private' },
          },
          parent,
        ),
    );

    this.publicSubnetIds = publicSubnets.map((s) => s.id);
    this.privateSubnetIds = privateSubnets.map((s) => s.id);

    // ---------------------------------------------------------------------------
    // Rutas públicas: 0.0.0.0/0 → Internet Gateway
    // ---------------------------------------------------------------------------
    const publicRouteTable = new aws.ec2.RouteTable(
      `${name}-public-rt`,
      {
        vpcId: vpc.id,
        routes: [{ cidrBlock: '0.0.0.0/0', gatewayId: igw.id }],
        tags: tags('public-rt'),
      },
      parent,
    );
    this.publicRouteTableId = publicRouteTable.id;

    publicSubnets.forEach(
      (subnet, i) =>
        new aws.ec2.RouteTableAssociation(
          `${name}-public-rta-${i}`,
          { subnetId: subnet.id, routeTableId: publicRouteTable.id },
          parent,
        ),
    );

    // ---------------------------------------------------------------------------
    // NAT Gateways: "single" = uno compartido (staging), "perAz" = uno por zona (prod),
    // para que la caída de una AZ no deje sin salida a internet a la otra.
    // ---------------------------------------------------------------------------
    const natCount = cfg.natGateways === 'perAz' ? AZ_COUNT : 1;
    const natGateways = publicSubnets.slice(0, natCount).map((publicSubnet, i) => {
      const eip = new aws.ec2.Eip(
        `${name}-nat-eip-${i}`,
        { domain: 'vpc', tags: tags(`nat-eip-${i}`) },
        { ...parent, dependsOn: [igw] },
      );
      return new aws.ec2.NatGateway(
        `${name}-nat-${i}`,
        { allocationId: eip.id, subnetId: publicSubnet.id, tags: tags(`nat-${i}`) },
        parent,
      );
    });
    this.natGatewayIds = natGateways.map((n) => n.id);

    // ---------------------------------------------------------------------------
    // Rutas privadas: una tabla por AZ, con salida por el NAT de su zona (o el único).
    // No existe ninguna ruta hacia el Internet Gateway.
    // ---------------------------------------------------------------------------
    const privateRouteTables = privateSubnets.map((subnet, i) => {
      const nat = natGateways[i % natCount];
      if (!nat) throw new Error(`Falta el NAT Gateway para la subred privada ${i}`);
      const routeTable = new aws.ec2.RouteTable(
        `${name}-private-rt-${i}`,
        {
          vpcId: vpc.id,
          routes: [{ cidrBlock: '0.0.0.0/0', natGatewayId: nat.id }],
          tags: tags(`private-rt-${i}`),
        },
        parent,
      );
      new aws.ec2.RouteTableAssociation(
        `${name}-private-rta-${i}`,
        { subnetId: subnet.id, routeTableId: routeTable.id },
        parent,
      );
      return routeTable;
    });
    this.privateRouteTableIds = privateRouteTables.map((rt) => rt.id);

    // ---------------------------------------------------------------------------
    // [EXTRA] Endpoint gateway de S3 (sin costo): las capas de las imágenes de ECR se
    // descargan desde S3 sin pasar por el NAT (más barato y sin salir a internet).
    // ---------------------------------------------------------------------------
    const s3Endpoint = new aws.ec2.VpcEndpoint(
      `${name}-s3-endpoint`,
      {
        vpcId: vpc.id,
        serviceName: pulumi.interpolate`com.amazonaws.${region}.s3`,
        vpcEndpointType: 'Gateway',
        routeTableIds: this.privateRouteTableIds,
        policy: region.apply(s3EndpointPolicy),
        tags: tags('s3-endpoint'),
      },
      parent,
    );
    this.s3EndpointId = s3Endpoint.id;

    // ---------------------------------------------------------------------------
    // [EXTRA] VPC Flow Logs: registro de todas las conexiones aceptadas y rechazadas,
    // para auditoría e investigación de incidentes. Misma retención que la aplicación.
    // ---------------------------------------------------------------------------
    const flowLogGroup = new aws.cloudwatch.LogGroup(
      `${name}-flow-logs`,
      {
        name: `/vpc/${resourceName(cfg, 'flow-logs')}`,
        retentionInDays: cfg.logRetentionDays,
        tags: tags('flow-logs'),
      },
      parent,
    );
    this.flowLogGroupName = flowLogGroup.name;

    const accountId = aws.getCallerIdentityOutput({}, parent).accountId;
    const flowLogRole = new aws.iam.Role(
      `${name}-flow-logs-role`,
      {
        name: resourceName(cfg, 'flow-logs'),
        description: 'Permite a VPC Flow Logs escribir en su log group',
        // Protección "confused deputy": solo flow logs de esta cuenta.
        assumeRolePolicy: accountId.apply((account) =>
          JSON.stringify(serviceTrustPolicy('vpc-flow-logs.amazonaws.com', account)),
        ),
        // Como todo rol del stack, lleva el permissions boundary del entorno.
        permissionsBoundary: permissionsBoundaryArn(cfg, accountId),
        tags: tags('flow-logs-role'),
      },
      parent,
    );

    new aws.iam.RolePolicy(
      `${name}-flow-logs-policy`,
      {
        role: flowLogRole.id,
        policy: flowLogGroup.arn.apply((arn) =>
          JSON.stringify({
            Version: '2012-10-17',
            Statement: [
              {
                Effect: 'Allow',
                Action: [
                  'logs:CreateLogStream',
                  'logs:PutLogEvents',
                  'logs:DescribeLogGroups',
                  'logs:DescribeLogStreams',
                ],
                Resource: [arn, `${arn}:*`],
              },
            ],
          }),
        ),
      },
      parent,
    );

    const flowLog = new aws.ec2.FlowLog(
      `${name}-flow-log`,
      {
        vpcId: vpc.id,
        trafficType: 'ALL',
        logDestinationType: 'cloud-watch-logs',
        logDestination: flowLogGroup.arn,
        iamRoleArn: flowLogRole.arn,
        maxAggregationInterval: 60,
        tags: tags('flow-log'),
      },
      parent,
    );
    this.flowLogId = flowLog.id;

    this.registerOutputs({
      vpcId: this.vpcId,
      publicSubnetIds: this.publicSubnetIds,
      privateSubnetIds: this.privateSubnetIds,
      natGatewayIds: this.natGatewayIds,
      flowLogGroupName: this.flowLogGroupName,
    });
  }
}
