import { describe, expect, it } from 'vitest';

import { cidrsOverlap } from '../src/cidr.js';
import type { RawConfig } from '../src/config.js';
import {
  AZ_COUNT,
  Network,
  pickAvailabilityZones,
  s3EndpointPolicy,
  subnetCidrs,
} from '../src/network.js';
import {
  byType,
  MOCK_ACCOUNT_ID,
  MOCK_AZS,
  promiseOf,
  settle,
  setupMocks,
  testConfig,
  type MockResource,
} from './mocks.js';

interface Route {
  cidrBlock?: string;
  gatewayId?: string;
  natGatewayId?: string;
}

async function buildNetwork(overrides: RawConfig = {}) {
  const resources = await setupMocks();
  const network = new Network('net', { config: testConfig(overrides) });
  await promiseOf(network.flowLogId);
  await settle(resources);
  return { network, resources };
}

const subnets = (resources: MockResource[], tier: 'public' | 'private') =>
  byType(resources, 'aws:ec2/subnet:Subnet').filter(
    (s) => (s.inputs.tags as Record<string, string>).Tier === tier,
  );

const routesOf = (table: MockResource) => (table.inputs.routes ?? []) as Route[];

describe('subnetCidrs', () => {
  it('divide la VPC en subredes /20 públicas y privadas sin solaparse', () => {
    const cidrs = subnetCidrs('10.10.0.0/16');
    expect(cidrs).toEqual({
      public: ['10.10.0.0/20', '10.10.16.0/20'],
      private: ['10.10.32.0/20', '10.10.48.0/20'],
    });
    const all = [...cidrs.public, ...cidrs.private];
    for (const [i, a] of all.entries()) {
      for (const b of all.slice(i + 1)) expect(cidrsOverlap(a, b)).toBe(false);
    }
  });
});

describe('pickAvailabilityZones', () => {
  it(`toma las primeras ${AZ_COUNT} zonas`, () => {
    expect(pickAvailabilityZones(['a', 'b', 'c'])).toEqual(['a', 'b']);
  });

  it('falla si la región no tiene suficientes zonas', () => {
    expect(() => pickAvailabilityZones(['a'])).toThrow(/al menos 2 zonas disponibles \(tiene 1\)/);
  });
});

describe('Network', () => {
  it('crea una VPC con DNS habilitado y el CIDR configurado', async () => {
    const { network, resources } = await buildNetwork({ vpcCidr: '10.10.0.0/16' });
    const [vpc] = byType(resources, 'aws:ec2/vpc:Vpc');
    expect(vpc?.inputs).toMatchObject({
      cidrBlock: '10.10.0.0/16',
      enableDnsSupport: true,
      enableDnsHostnames: true,
    });
    expect(await promiseOf(network.vpcId)).toBe('net-vpc-id');
  });

  it(`reparte las subredes en ${AZ_COUNT} zonas de disponibilidad distintas`, async () => {
    const { network, resources } = await buildNetwork();
    expect(await promiseOf(network.availabilityZones)).toEqual(MOCK_AZS.slice(0, AZ_COUNT));
    for (const tier of ['public', 'private'] as const) {
      const azs = subnets(resources, tier).map((s) => s.inputs.availabilityZone);
      expect(azs).toHaveLength(AZ_COUNT);
      expect(new Set(azs).size).toBe(AZ_COUNT);
    }
  });

  it('ninguna subred asigna IP pública automáticamente', async () => {
    const { resources } = await buildNetwork();
    const all = byType(resources, 'aws:ec2/subnet:Subnet');
    expect(all).toHaveLength(AZ_COUNT * 2);
    for (const subnet of all) expect(subnet.inputs.mapPublicIpOnLaunch).toBe(false);
  });

  it('las subredes públicas salen a internet por el Internet Gateway', async () => {
    const { resources } = await buildNetwork();
    const [publicRt] = byType(resources, 'aws:ec2/routeTable:RouteTable').filter((rt) =>
      rt.name.includes('public'),
    );
    expect(publicRt && routesOf(publicRt)).toEqual([
      { cidrBlock: '0.0.0.0/0', gatewayId: 'net-igw-id' },
    ]);
  });

  it('las subredes privadas NO tienen ninguna ruta hacia el Internet Gateway', async () => {
    const { resources } = await buildNetwork();
    const privateRts = byType(resources, 'aws:ec2/routeTable:RouteTable').filter((rt) =>
      rt.name.includes('private'),
    );
    expect(privateRts).toHaveLength(AZ_COUNT);
    for (const rt of privateRts) {
      for (const route of routesOf(rt)) {
        expect(route.gatewayId).toBeUndefined();
        expect(route.natGatewayId).toMatch(/^net-nat-\d-id$/);
      }
    }
  });

  it('cada subred está asociada a la tabla de rutas de su tipo', async () => {
    const { resources } = await buildNetwork();
    const associations = byType(
      resources,
      'aws:ec2/routeTableAssociation:RouteTableAssociation',
    ).map((a) => [a.inputs.subnetId, a.inputs.routeTableId]);
    expect(associations).toEqual(
      expect.arrayContaining([
        ['net-public-0-id', 'net-public-rt-id'],
        ['net-public-1-id', 'net-public-rt-id'],
        ['net-private-0-id', 'net-private-rt-0-id'],
        ['net-private-1-id', 'net-private-rt-1-id'],
      ]),
    );
  });

  it('natGateways=single crea un NAT compartido por ambas zonas', async () => {
    const { network, resources } = await buildNetwork({ natGateways: 'single' });
    expect(byType(resources, 'aws:ec2/natGateway:NatGateway')).toHaveLength(1);
    expect(byType(resources, 'aws:ec2/eip:Eip')).toHaveLength(1);
    expect(network.natGatewayIds).toHaveLength(1);
    const natTargets = byType(resources, 'aws:ec2/routeTable:RouteTable')
      .filter((rt) => rt.name.includes('private'))
      .map((rt) => routesOf(rt)[0]?.natGatewayId);
    expect(natTargets).toEqual(['net-nat-0-id', 'net-nat-0-id']);
  });

  it('natGateways=perAz crea un NAT por zona, cada uno en su subred pública', async () => {
    const { resources } = await buildNetwork({ natGateways: 'perAz' });
    const nats = byType(resources, 'aws:ec2/natGateway:NatGateway');
    expect(nats.map((n) => n.inputs.subnetId)).toEqual(['net-public-0-id', 'net-public-1-id']);
    const natTargets = byType(resources, 'aws:ec2/routeTable:RouteTable')
      .filter((rt) => rt.name.includes('private'))
      .map((rt) => routesOf(rt)[0]?.natGatewayId);
    expect(natTargets).toEqual(['net-nat-0-id', 'net-nat-1-id']);
  });

  it('[EXTRA] deja el security group por defecto sin ninguna regla', async () => {
    const { resources } = await buildNetwork();
    const [defaultSg] = byType(resources, 'aws:ec2/defaultSecurityGroup:DefaultSecurityGroup');
    expect(defaultSg?.inputs).toMatchObject({ ingress: [], egress: [] });
  });

  it('[EXTRA] crea un endpoint gateway de S3 en las tablas privadas, limitado a ECR', async () => {
    const { resources } = await buildNetwork();
    const [endpoint] = byType(resources, 'aws:ec2/vpcEndpoint:VpcEndpoint');
    expect(endpoint?.inputs).toMatchObject({
      serviceName: 'com.amazonaws.us-east-1.s3',
      vpcEndpointType: 'Gateway',
      routeTableIds: ['net-private-rt-0-id', 'net-private-rt-1-id'],
      policy: s3EndpointPolicy('us-east-1'),
    });
  });

  it('[EXTRA] la política del endpoint solo permite leer el bucket de capas de ECR', () => {
    const policy = JSON.parse(s3EndpointPolicy('sa-east-1')) as {
      Statement: { Action: string[]; Resource: string[] }[];
    };
    expect(policy.Statement).toHaveLength(1);
    expect(policy.Statement[0]?.Action).toEqual(['s3:GetObject']);
    expect(policy.Statement[0]?.Resource).toEqual([
      'arn:aws:s3:::prod-sa-east-1-starport-layer-bucket/*',
    ]);
  });

  it('[EXTRA] activa Flow Logs de todo el tráfico con la retención configurada', async () => {
    const { network, resources } = await buildNetwork({ logRetentionDays: '30' });
    const [flowLog] = byType(resources, 'aws:ec2/flowLog:FlowLog');
    expect(flowLog?.inputs).toMatchObject({
      trafficType: 'ALL',
      logDestinationType: 'cloud-watch-logs',
      vpcId: 'net-vpc-id',
    });
    const [logGroup] = byType(resources, 'aws:cloudwatch/logGroup:LogGroup');
    expect(logGroup?.inputs).toMatchObject({
      name: '/vpc/hello-api-staging-flow-logs',
      retentionInDays: 30,
    });
    expect(await promiseOf(network.flowLogGroupName)).toBe('/vpc/hello-api-staging-flow-logs');
  });

  it('[EXTRA] el rol de Flow Logs solo lo asume el servicio, desde esta cuenta', async () => {
    const { resources } = await buildNetwork();
    const [role] = byType(resources, 'aws:iam/role:Role');
    const trust = JSON.parse(role?.inputs.assumeRolePolicy as string) as {
      Statement: { Principal: unknown; Condition: unknown }[];
    };
    expect(trust.Statement[0]).toMatchObject({
      Principal: { Service: 'vpc-flow-logs.amazonaws.com' },
      Condition: { StringEquals: { 'aws:SourceAccount': MOCK_ACCOUNT_ID } },
    });
    expect(role?.inputs.permissionsBoundary).toBe(
      `arn:aws:iam::${MOCK_ACCOUNT_ID}:policy/hello-api-staging-permissions-boundary`,
    );
  });

  it('[EXTRA] la política de Flow Logs se limita a su propio log group', async () => {
    const { resources } = await buildNetwork();
    const [policy] = byType(resources, 'aws:iam/rolePolicy:RolePolicy');
    const doc = JSON.parse(policy?.inputs.policy as string) as {
      Statement: { Action: string[]; Resource: string[] }[];
    };
    for (const statement of doc.Statement) {
      expect(statement.Action).not.toContain('*');
      expect(statement.Action.every((a) => a.startsWith('logs:'))).toBe(true);
      for (const resource of statement.Resource) {
        expect(resource).toMatch(/net-flow-logs(:\*)?$/);
      }
    }
  });

  it('etiqueta todos los recursos con Project, Environment y ManagedBy', async () => {
    const { resources } = await buildNetwork();
    const taggable = resources.filter(
      (r) =>
        r.type.startsWith('aws:') &&
        !r.type.includes('routeTableAssociation') &&
        !r.type.includes('rolePolicy'),
    );
    expect(taggable.length).toBeGreaterThan(10);
    for (const resource of taggable) {
      expect(resource.inputs.tags, resource.name).toMatchObject({
        Project: 'hello-api',
        Environment: 'staging',
        ManagedBy: 'pulumi',
      });
    }
  });
});
