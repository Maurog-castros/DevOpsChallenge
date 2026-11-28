import * as pulumi from '@pulumi/pulumi';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { byType, promiseOf, settle, setupMocks, type MockResource } from './mocks.js';

/**
 * Test del programa COMPLETO (src/index.ts) con la configuración real del stack staging.
 *
 * Los tests de cada módulo verifican piezas aisladas; este verifica las reglas de
 * seguridad exigidas por el challenge sobre TODOS los recursos que se desplegarían,
 * tal como quedan conectados entre sí. Si un cambio futuro en cualquier módulo rompe
 * una de estas reglas, este test falla.
 */

const CONTAINER_PORT = 3000;

let resources: MockResource[];
let program: typeof import('../src/index.js');

beforeAll(async () => {
  resources = await setupMocks('staging');
  pulumi.runtime.setAllConfig({
    'aws:region': 'us-east-1',
    'hello-api:serviceName': 'hello-api',
    'hello-api:imageTag': 'abc1234',
    'hello-api:containerPort': String(CONTAINER_PORT),
    'hello-api:logRetentionDays': '14',
    'hello-api:vpcCidr': '10.10.0.0/16',
    'hello-api:natGateways': 'single',
    'hello-api:useFargateSpot': 'true',
  });
  program = await import('../src/index.js');
  await promiseOf(program.ecsServiceName);
  await settle(resources);
});

afterAll(() => {
  pulumi.runtime.setAllConfig({});
});

const securityGroupRules = () => [
  ...byType(resources, 'aws:vpc/securityGroupIngressRule:SecurityGroupIngressRule'),
  ...byType(resources, 'aws:vpc/securityGroupEgressRule:SecurityGroupEgressRule'),
];

describe('Requisitos de seguridad del challenge (programa completo)', () => {
  it('1. ningún ingress hacia ECS desde 0.0.0.0/0', () => {
    const ecsSg = byType(resources, 'aws:ec2/securityGroup:SecurityGroup').find(
      (sg) => sg.inputs.name === 'hello-api-staging-ecs-sg',
    );
    expect(ecsSg).toBeDefined();
    const ecsSgId = `${ecsSg?.name ?? ''}-id`;

    const ecsIngress = byType(
      resources,
      'aws:vpc/securityGroupIngressRule:SecurityGroupIngressRule',
    ).filter((rule) => rule.inputs.securityGroupId === ecsSgId);

    expect(ecsIngress.length).toBeGreaterThan(0);
    for (const rule of ecsIngress) {
      expect(rule.inputs.cidrIpv4).not.toBe('0.0.0.0/0');
      expect(rule.inputs.cidrIpv6).not.toBe('::/0');
      expect(rule.inputs.referencedSecurityGroupId).toMatch(/alb-sg-id$/);
    }
    // Ningún SG define reglas en línea que pudieran saltarse este control.
    for (const sg of byType(resources, 'aws:ec2/securityGroup:SecurityGroup')) {
      expect(sg.inputs.ingress ?? []).toEqual([]);
    }
  });

  it('2. ningún security group abre el puerto 22', () => {
    const rules = securityGroupRules();
    expect(rules.length).toBeGreaterThan(0);
    for (const { inputs } of rules) {
      expect(inputs.ipProtocol).not.toBe('-1');
      const from = inputs.fromPort as number;
      const to = inputs.toPort as number;
      expect(from <= 22 && 22 <= to).toBe(false);
    }
  });

  it('3. las tareas ECS no reciben IP pública', () => {
    const services = byType(resources, 'aws:ecs/service:Service');
    expect(services).toHaveLength(1);
    for (const service of services) {
      const network = service.inputs.networkConfiguration as Record<string, unknown>;
      expect(network.assignPublicIp).toBe(false);
      // Y además corren en las subredes privadas.
      expect(network.subnets).toEqual([
        expect.stringContaining('private'),
        expect.stringContaining('private'),
      ]);
    }
  });

  it('4. todos los log groups tienen retención configurada', () => {
    const logGroups = byType(resources, 'aws:cloudwatch/logGroup:LogGroup');
    expect(logGroups.map((lg) => lg.inputs.name)).toEqual(
      expect.arrayContaining(['/ecs/hello-api-staging', '/vpc/hello-api-staging-flow-logs']),
    );
    for (const logGroup of logGroups) {
      expect(logGroup.inputs.retentionInDays).toBe(14);
    }
  });

  it('5. el contenedor expone el puerto configurado', () => {
    const [task] = byType(resources, 'aws:ecs/taskDefinition:TaskDefinition');
    const containers = JSON.parse(task?.inputs.containerDefinitions as string) as {
      portMappings: { containerPort: number }[];
    }[];
    expect(containers[0]?.portMappings.map((p) => p.containerPort)).toEqual([CONTAINER_PORT]);

    const [service] = byType(resources, 'aws:ecs/service:Service');
    const [lb] = service?.inputs.loadBalancers as { containerPort: number }[];
    expect(lb?.containerPort).toBe(CONTAINER_PORT);
    expect(byType(resources, 'aws:lb/targetGroup:TargetGroup')[0]?.inputs.port).toBe(
      CONTAINER_PORT,
    );
  });
});

describe('Controles adicionales sobre el programa completo', () => {
  it('ningún recurso usa AdministratorAccess', () => {
    expect(JSON.stringify(resources.map((r) => r.inputs))).not.toMatch(/AdministratorAccess/);
  });

  it('[EXTRA] todos los roles IAM llevan el permissions boundary', () => {
    const roles = byType(resources, 'aws:iam/role:Role');
    expect(roles.map((r) => r.inputs.name)).toEqual(
      expect.arrayContaining([
        'hello-api-staging-ecsTaskExecutionRole',
        'hello-api-staging-appTaskRole',
        'hello-api-staging-flow-logs',
      ]),
    );
    for (const role of roles) {
      expect(role.inputs.permissionsBoundary).toMatch(
        /:policy\/hello-api-staging-permissions-boundary$/,
      );
    }
  });

  it('el rol de ejecución solo accede al ECR del stack bootstrap y al log group de la app', () => {
    const [policy] = byType(resources, 'aws:iam/rolePolicy:RolePolicy').filter((p) =>
      String(p.inputs.role).includes('execution-role'),
    );
    const doc = policy?.inputs.policy as string;
    expect(doc).toContain(':repository/hello-api');
    // En los mocks, el ARN de un recurso termina en su nombre lógico.
    expect(doc).toContain(':hello-api-staging-app-logs');
  });

  it('lee el ECR del stack bootstrap mediante StackReference', () => {
    const [reference] = byType(resources, 'pulumi:pulumi:StackReference');
    // Por defecto: <organización actual>/hello-api-bootstrap/shared.
    expect(reference?.name).toBe('test-org/hello-api-bootstrap/shared');
  });

  it('expone los outputs operativos del stack', async () => {
    expect(await promiseOf(program.albUrl)).toMatch(/^http:\/\//);
    expect(await promiseOf(program.healthCheckUrl)).toMatch(/\/health$/);
    expect(await promiseOf(program.imageUri)).toMatch(/\/hello-api:abc1234$/);
    expect(await promiseOf(program.clusterName)).toBe('hello-api-staging-cluster');
    expect(await promiseOf(program.ecsServiceName)).toBe('hello-api-staging-service');
    expect(await promiseOf(program.logGroupName)).toBe('/ecs/hello-api-staging');
    expect(program.capacityProvider).toBe('FARGATE_SPOT');
    expect(program.environment).toBe('staging');
    expect(program.natGatewayCount).toBe(1);
  });
});
