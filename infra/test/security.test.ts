import { describe, expect, it } from 'vitest';

import type { RawConfig } from '../src/config.js';
import type { PolicyDocument } from '../src/iam.js';
import { permissionsBoundaryName, serviceTrustPolicy } from '../src/iam.js';
import { ALB_LISTENER_PORT, ECS_EGRESS_PORT, Security } from '../src/security.js';
import {
  byType,
  MOCK_ACCOUNT_ID,
  promiseOf,
  settle,
  setupMocks,
  testConfig,
  type MockResource,
} from './mocks.js';

const REPO_ARN = `arn:aws:ecr:us-east-1:${MOCK_ACCOUNT_ID}:repository/hello-api`;
const LOG_GROUP_ARN = `arn:aws:logs:us-east-1:${MOCK_ACCOUNT_ID}:log-group:/ecs/hello-api-staging`;
const BOUNDARY_ARN = `arn:aws:iam::${MOCK_ACCOUNT_ID}:policy/hello-api-staging-permissions-boundary`;

const INGRESS = 'aws:vpc/securityGroupIngressRule:SecurityGroupIngressRule';
const EGRESS = 'aws:vpc/securityGroupEgressRule:SecurityGroupEgressRule';

async function buildSecurity(overrides: RawConfig = {}) {
  const resources = await setupMocks();
  const security = new Security('sec', {
    config: testConfig(overrides),
    vpcId: 'vpc-123',
    ecrRepositoryArn: REPO_ARN,
    logGroupArn: LOG_GROUP_ARN,
  });
  await promiseOf(security.taskRoleArn);
  await settle(resources);
  return { security, resources };
}

const ALB_SG_ID = 'sec-alb-sg-id';
const ECS_SG_ID = 'sec-ecs-sg-id';

const rulesOf = (resources: MockResource[], type: string, sgId: string) =>
  byType(resources, type).filter((r) => r.inputs.securityGroupId === sgId);

const roleNamed = (resources: MockResource[], suffix: string) =>
  byType(resources, 'aws:iam/role:Role').find((r) => r.name === `sec-${suffix}`);

const parsePolicy = (value: unknown) => JSON.parse(value as string) as PolicyDocument;

const asArray = (value: string | string[] | undefined) =>
  value === undefined ? [] : Array.isArray(value) ? value : [value];

describe('Security groups', () => {
  it('ECS no admite tráfico desde 0.0.0.0/0 ni desde ningún rango CIDR', async () => {
    const { resources } = await buildSecurity();
    const ecsIngress = rulesOf(resources, INGRESS, ECS_SG_ID);
    expect(ecsIngress.length).toBeGreaterThan(0);
    for (const rule of ecsIngress) {
      expect(rule.inputs.cidrIpv4).toBeUndefined();
      expect(rule.inputs.cidrIpv6).toBeUndefined();
      expect(rule.inputs.prefixListId).toBeUndefined();
    }
  });

  it('ECS solo admite tráfico desde el SG del ALB en el puerto configurado', async () => {
    const { resources } = await buildSecurity({ containerPort: '8080' });
    const ecsIngress = rulesOf(resources, INGRESS, ECS_SG_ID);
    expect(ecsIngress.map((r) => r.inputs)).toEqual([
      expect.objectContaining({
        ipProtocol: 'tcp',
        fromPort: 8080,
        toPort: 8080,
        referencedSecurityGroupId: ALB_SG_ID,
      }),
    ]);
  });

  it('ninguna regla abre el puerto 22 (SSH), ni explícitamente ni por rango', async () => {
    const { resources } = await buildSecurity();
    const rules = [...byType(resources, INGRESS), ...byType(resources, EGRESS)];
    expect(rules).toHaveLength(4);
    for (const { inputs } of rules) {
      expect(inputs.ipProtocol).not.toBe('-1'); // "-1" = todos los protocolos y puertos
      const from = inputs.fromPort as number;
      const to = inputs.toPort as number;
      expect(from <= 22 && 22 <= to, `regla ${String(from)}-${String(to)}`).toBe(false);
    }
  });

  it('el ALB solo acepta HTTP desde internet', async () => {
    const { resources } = await buildSecurity();
    expect(rulesOf(resources, INGRESS, ALB_SG_ID).map((r) => r.inputs)).toEqual([
      expect.objectContaining({
        ipProtocol: 'tcp',
        fromPort: ALB_LISTENER_PORT,
        toPort: ALB_LISTENER_PORT,
        cidrIpv4: '0.0.0.0/0',
      }),
    ]);
  });

  it('el ALB solo puede enviar tráfico a las tareas ECS, en el puerto de la app', async () => {
    const { resources } = await buildSecurity();
    expect(rulesOf(resources, EGRESS, ALB_SG_ID).map((r) => r.inputs)).toEqual([
      expect.objectContaining({
        fromPort: 3000,
        toPort: 3000,
        referencedSecurityGroupId: ECS_SG_ID,
      }),
    ]);
  });

  it('[EXTRA] las tareas ECS solo pueden salir por HTTPS', async () => {
    const { resources } = await buildSecurity();
    expect(rulesOf(resources, EGRESS, ECS_SG_ID).map((r) => r.inputs)).toEqual([
      expect.objectContaining({
        ipProtocol: 'tcp',
        fromPort: ECS_EGRESS_PORT,
        toPort: ECS_EGRESS_PORT,
      }),
    ]);
  });

  it('cada regla tiene descripción y los SG se crean en la VPC indicada', async () => {
    const { resources } = await buildSecurity();
    for (const rule of [...byType(resources, INGRESS), ...byType(resources, EGRESS)]) {
      expect(rule.inputs.description).toEqual(expect.any(String));
    }
    for (const sg of byType(resources, 'aws:ec2/securityGroup:SecurityGroup')) {
      expect(sg.inputs).toMatchObject({ vpcId: 'vpc-123', revokeRulesOnDelete: true });
      expect(sg.inputs.ingress ?? []).toEqual([]);
      expect(sg.inputs.egress ?? []).toEqual([]);
    }
  });
});

describe('Roles IAM de la tarea', () => {
  it('crea ecsTaskExecutionRole y appTaskRole con prefijo de servicio y entorno', async () => {
    const { resources } = await buildSecurity();
    const names = byType(resources, 'aws:iam/role:Role').map((r) => r.inputs.name);
    expect(names).toEqual([
      'hello-api-staging-ecsTaskExecutionRole',
      'hello-api-staging-appTaskRole',
    ]);
  });

  it('ambos roles solo los asume ECS desde esta cuenta (confused deputy)', async () => {
    const { resources } = await buildSecurity();
    for (const suffix of ['execution-role', 'task-role']) {
      const trust = parsePolicy(roleNamed(resources, suffix)?.inputs.assumeRolePolicy);
      expect(trust).toEqual(
        serviceTrustPolicy(
          'ecs-tasks.amazonaws.com',
          MOCK_ACCOUNT_ID,
          `arn:aws:ecs:us-east-1:${MOCK_ACCOUNT_ID}:*`,
        ),
      );
    }
  });

  it('[EXTRA] ambos roles llevan el permissions boundary del entorno', async () => {
    const { resources } = await buildSecurity();
    for (const role of byType(resources, 'aws:iam/role:Role')) {
      expect(role.inputs.permissionsBoundary).toBe(BOUNDARY_ARN);
    }
    expect(permissionsBoundaryName(testConfig())).toBe('hello-api-staging-permissions-boundary');
  });

  it('ecsTaskExecutionRole solo descarga la imagen de la app y escribe en su log group', async () => {
    const { resources } = await buildSecurity();
    const [policy] = byType(resources, 'aws:iam/rolePolicy:RolePolicy');
    expect(policy?.inputs.role).toBe('sec-execution-role-id');
    const statements = parsePolicy(policy?.inputs.policy).Statement;

    const bySid = new Map(statements.map((s) => [s.Sid, s]));
    expect(bySid.get('EcrAuthToken')).toMatchObject({
      Action: 'ecr:GetAuthorizationToken',
      Resource: '*',
    });
    expect(bySid.get('PullAppImage')?.Resource).toBe(REPO_ARN);
    expect(bySid.get('WriteAppLogs')?.Resource).toEqual([LOG_GROUP_ARN, `${LOG_GROUP_ARN}:*`]);

    // Solo GetAuthorizationToken (que AWS no permite acotar) usa Resource "*".
    for (const statement of statements) {
      if (statement.Sid !== 'EcrAuthToken') {
        expect(asArray(statement.Resource)).not.toContain('*');
      }
      for (const action of asArray(statement.Action)) expect(action).not.toMatch(/\*/);
    }
  });

  it('appTaskRole no tiene ninguna política, ni en línea ni gestionada', async () => {
    const { resources } = await buildSecurity();
    const taskRoleRefs = ['sec-task-role-id', 'hello-api-staging-appTaskRole'];
    const attached = resources.filter(
      (r) =>
        (r.type === 'aws:iam/rolePolicy:RolePolicy' ||
          r.type === 'aws:iam/rolePolicyAttachment:RolePolicyAttachment') &&
        taskRoleRefs.includes(r.inputs.role as string),
    );
    expect(attached).toEqual([]);
    const taskRole = roleNamed(resources, 'task-role');
    expect(taskRole?.inputs.inlinePolicies ?? []).toEqual([]);
    expect(taskRole?.inputs.managedPolicyArns ?? []).toEqual([]);
  });

  it('[EXTRA] fuerza que appTaskRole siga sin políticas (elimina las agregadas a mano)', async () => {
    const { resources } = await buildSecurity();
    const [inline] = byType(resources, 'aws:iam/rolePoliciesExclusive:RolePoliciesExclusive');
    const [managed] = byType(
      resources,
      'aws:iam/rolePolicyAttachmentsExclusive:RolePolicyAttachmentsExclusive',
    );
    expect(inline?.inputs).toEqual({ roleName: 'hello-api-staging-appTaskRole', policyNames: [] });
    expect(managed?.inputs).toEqual({ roleName: 'hello-api-staging-appTaskRole', policyArns: [] });
  });

  it('no se usa AdministratorAccess ni permisos comodín "*:*" en ningún recurso', async () => {
    const { resources } = await buildSecurity();
    const serialized = JSON.stringify(resources.map((r) => r.inputs));
    expect(serialized).not.toMatch(/AdministratorAccess/);
    expect(serialized).not.toMatch(/\\"Action\\":\\"\*\\"/);
    expect(serialized).not.toMatch(/\\"Action\\":\[[^\]]*\\"\*\\"/);
  });

  it('expone los ARN de los roles y los IDs de los SG', async () => {
    const { security } = await buildSecurity();
    expect(await promiseOf(security.albSecurityGroupId)).toBe(ALB_SG_ID);
    expect(await promiseOf(security.ecsSecurityGroupId)).toBe(ECS_SG_ID);
    expect(await promiseOf(security.executionRoleName)).toBe(
      'hello-api-staging-ecsTaskExecutionRole',
    );
    expect(await promiseOf(security.taskRoleName)).toBe('hello-api-staging-appTaskRole');
    expect(await promiseOf(security.executionRoleArn)).toMatch(/sec-execution-role$/);
  });
});
