/**
 * Punto de entrada del programa Pulumi.
 *
 * Solo orquesta: lee y valida la configuración del stack y compone los módulos
 * (red → seguridad → cómputo). Cada módulo es un componente testeable con mocks.
 */
import * as aws from '@pulumi/aws';
import * as pulumi from '@pulumi/pulumi';

import { Compute, createAppLogGroup } from './compute.js';
import { loadInfraConfig, resourceName } from './config.js';
import { Network } from './network.js';
import { Security } from './security.js';

const config = loadInfraConfig();

// ---------------------------------------------------------------------------
// Recursos compartidos del stack bootstrap (ECR). Se crean una sola vez y antes que
// este stack: el pipeline sube la imagen a ECR antes de ejecutar `pulumi up`.
// ---------------------------------------------------------------------------
const bootstrap = new pulumi.StackReference(
  config.bootstrapStack ?? `${pulumi.getOrganization()}/hello-api-bootstrap/shared`,
);
const ecrRepositoryUrl = bootstrap.requireOutput('ecrRepositoryUrl').apply(String);
const ecrRepositoryArn = bootstrap.requireOutput('ecrRepositoryArn').apply(String);

// ---------------------------------------------------------------------------
// Composición
// ---------------------------------------------------------------------------
const network = new Network(resourceName(config, 'network'), { config });

const appLogGroup = createAppLogGroup(config);

const security = new Security(resourceName(config, 'security'), {
  config,
  vpcId: network.vpcId,
  ecrRepositoryArn,
  logGroupArn: appLogGroup.arn,
});

const compute = new Compute(resourceName(config, 'compute'), {
  config,
  vpcId: network.vpcId,
  publicSubnetIds: network.publicSubnetIds,
  privateSubnetIds: network.privateSubnetIds,
  albSecurityGroupId: security.albSecurityGroupId,
  ecsSecurityGroupId: security.ecsSecurityGroupId,
  executionRoleArn: security.executionRoleArn,
  taskRoleArn: security.taskRoleArn,
  ecrRepositoryUrl,
  logGroupName: appLogGroup.name,
});

// ---------------------------------------------------------------------------
// Outputs operativos (`pulumi stack output`): lo necesario para usar, depurar y
// operar el servicio sin entrar a la consola de AWS.
// ---------------------------------------------------------------------------
export const environment = config.environment;
export const awsRegion = aws.getRegionOutput().region;

// Acceso
export const albUrl = compute.albUrl;
export const albDnsName = compute.albDnsName;
export const healthCheckUrl = pulumi.interpolate`${compute.albUrl}/health`;

// Despliegue
export const imageTag = config.imageTag;
export const imageUri = compute.imageUri;
export const clusterName = compute.clusterName;
export const ecsServiceName = compute.serviceName;
export const taskDefinitionArn = compute.taskDefinitionArn;
export const capacityProvider = config.useFargateSpot ? 'FARGATE_SPOT' : 'FARGATE';

// Observabilidad
export const logGroupName = appLogGroup.name;
export const vpcFlowLogGroup = network.flowLogGroupName;

// Red y seguridad
export const vpcId = network.vpcId;
export const vpcCidr = network.vpcCidr;
export const availabilityZones = network.availabilityZones;
export const publicSubnetIds = pulumi.all(network.publicSubnetIds);
export const privateSubnetIds = pulumi.all(network.privateSubnetIds);
export const natGatewayCount = network.natGatewayIds.length;
export const albSecurityGroupId = security.albSecurityGroupId;
export const ecsSecurityGroupId = security.ecsSecurityGroupId;
export const executionRoleArn = security.executionRoleArn;
export const taskRoleArn = security.taskRoleArn;
