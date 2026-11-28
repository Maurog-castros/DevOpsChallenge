import { describe, expect, it } from 'vitest';

import {
  appLogGroupName,
  Compute,
  CONTAINER_NAME,
  CONTAINER_USER,
  containerDefinitions,
  createAppLogGroup,
  ELB_NAME_MAX_LENGTH,
  STOP_TIMEOUT_SECONDS,
  targetGroupName,
} from '../src/compute.js';
import type { RawConfig } from '../src/config.js';
import {
  BOOTSTRAP_OUTPUTS,
  byType,
  MOCK_ACCOUNT_ID,
  MOCK_REGION,
  promiseOf,
  settle,
  setupMocks,
  testConfig,
  type MockResource,
} from './mocks.js';

/** ARN que los mocks asignan al target group del componente. */
const TG_ARN = `arn:aws:mock:${MOCK_REGION}:${MOCK_ACCOUNT_ID}:cmp-tg`;

async function buildCompute(overrides: RawConfig = {}) {
  const resources = await setupMocks();
  const compute = new Compute('cmp', {
    config: testConfig(overrides),
    vpcId: 'vpc-123',
    publicSubnetIds: ['subnet-pub-a', 'subnet-pub-b'],
    privateSubnetIds: ['subnet-priv-a', 'subnet-priv-b'],
    albSecurityGroupId: 'sg-alb',
    ecsSecurityGroupId: 'sg-ecs',
    executionRoleArn: 'arn:aws:iam::123456789012:role/exec',
    taskRoleArn: 'arn:aws:iam::123456789012:role/task',
    ecrRepositoryUrl: BOOTSTRAP_OUTPUTS.ecrRepositoryUrl,
    logGroupName: '/ecs/hello-api-staging',
  });
  await promiseOf(compute.serviceName);
  await settle(resources);
  return { compute, resources };
}

const one = (resources: MockResource[], type: string) => {
  const found = byType(resources, type);
  expect(found, type).toHaveLength(1);
  return found[0]?.inputs ?? {};
};

const containerOf = (resources: MockResource[]) => {
  const task = one(resources, 'aws:ecs/taskDefinition:TaskDefinition');
  const [container] = JSON.parse(task.containerDefinitions as string) as ReturnType<
    typeof containerDefinitions
  >;
  return container;
};

describe('targetGroupName', () => {
  it('es <servicio>-<entorno>-tg<puerto>', () => {
    expect(targetGroupName(testConfig())).toBe('hello-api-staging-tg3000');
  });

  it('cambia con el puerto (permite reemplazo sin conflicto de nombres)', () => {
    expect(targetGroupName(testConfig({ containerPort: '8080' }))).toBe('hello-api-staging-tg8080');
  });

  it('respeta el límite de 32 caracteres de AWS en el peor caso y conserva el puerto', () => {
    const name = targetGroupName(
      testConfig({
        serviceName: 'a'.repeat(16),
        environment: 'b'.repeat(10),
        containerPort: '65535',
      }),
    );
    expect(name.length).toBeLessThanOrEqual(ELB_NAME_MAX_LENGTH);
    expect(name).toMatch(/-tg65535$/);
    expect(name).not.toMatch(/--/);
  });
});

describe('createAppLogGroup', () => {
  it('crea el log group /ecs/<servicio>-<entorno> con la retención configurada', async () => {
    const resources = await setupMocks();
    const logGroup = createAppLogGroup(testConfig({ logRetentionDays: '90' }));
    await promiseOf(logGroup.arn);
    expect(one(resources, 'aws:cloudwatch/logGroup:LogGroup')).toMatchObject({
      name: '/ecs/hello-api-staging',
      retentionInDays: 90,
    });
    expect(appLogGroupName(testConfig())).toBe('/ecs/hello-api-staging');
  });
});

describe('containerDefinitions', () => {
  const [container] = containerDefinitions(testConfig({ containerPort: '8080' }), {
    imageUri: 'repo:abc1234',
    logGroupName: '/ecs/x',
    region: 'us-east-1',
  });

  it('expone el puerto configurado y lo pasa a la app como PORT', () => {
    expect(container?.portMappings).toEqual([
      { containerPort: 8080, protocol: 'tcp', name: 'http' },
    ]);
    expect(container?.environment).toContainEqual({ name: 'PORT', value: '8080' });
  });

  it('no incluye secretos en las variables de entorno', () => {
    const names = container?.environment.map((e) => e.name) ?? [];
    for (const name of names) expect(name).not.toMatch(/SECRET|PASSWORD|TOKEN|KEY/i);
    expect(container).not.toHaveProperty('secrets');
  });

  it('[EXTRA] corre endurecido: no-root, solo lectura, sin privilegios ni capacidades', () => {
    expect(container).toMatchObject({
      user: CONTAINER_USER,
      readonlyRootFilesystem: true,
      privileged: false,
      linuxParameters: { capabilities: { drop: ['ALL'] }, initProcessEnabled: true },
      stopTimeout: STOP_TIMEOUT_SECONDS,
    });
  });

  it('usa el healthcheck en Node de la imagen distroless', () => {
    expect(container?.healthCheck.command).toEqual([
      'CMD',
      '/nodejs/bin/node',
      'dist/healthcheck.js',
    ]);
  });

  it('[EXTRA] envía logs a CloudWatch en modo no bloqueante', () => {
    expect(container?.logConfiguration).toEqual({
      logDriver: 'awslogs',
      options: {
        'awslogs-group': '/ecs/x',
        'awslogs-region': 'us-east-1',
        'awslogs-stream-prefix': 'hello-api',
        mode: 'non-blocking',
        'max-buffer-size': '25m',
      },
    });
  });
});

describe('Compute', () => {
  it('las tareas ECS corren en subredes privadas y SIN IP pública', async () => {
    const { resources } = await buildCompute();
    expect(one(resources, 'aws:ecs/service:Service').networkConfiguration).toEqual({
      subnets: ['subnet-priv-a', 'subnet-priv-b'],
      securityGroups: ['sg-ecs'],
      assignPublicIp: false,
    });
  });

  it('el contenedor expone el puerto configurado y el ALB apunta a ese puerto', async () => {
    const { resources } = await buildCompute({ containerPort: '8080' });
    expect(containerOf(resources)?.portMappings[0]?.containerPort).toBe(8080);
    expect(one(resources, 'aws:lb/targetGroup:TargetGroup').port).toBe(8080);
    expect(one(resources, 'aws:ecs/service:Service').loadBalancers).toEqual([
      { targetGroupArn: TG_ARN, containerName: CONTAINER_NAME, containerPort: 8080 },
    ]);
  });

  it('despliega la imagen del ECR compartido con el tag configurado', async () => {
    const { compute, resources } = await buildCompute({ imageTag: 'deadbeef' });
    const expected = `${BOOTSTRAP_OUTPUTS.ecrRepositoryUrl}:deadbeef`;
    expect(containerOf(resources)?.image).toBe(expected);
    expect(await promiseOf(compute.imageUri)).toBe(expected);
    expect(containerOf(resources)?.environment).toContainEqual({
      name: 'APP_VERSION',
      value: 'deadbeef',
    });
  });

  it('la task definition es Fargate awsvpc con la CPU/memoria y los roles indicados', async () => {
    const { resources } = await buildCompute({ cpu: '512', memory: '1024' });
    expect(one(resources, 'aws:ecs/taskDefinition:TaskDefinition')).toMatchObject({
      family: 'hello-api-staging-task',
      requiresCompatibilities: ['FARGATE'],
      networkMode: 'awsvpc',
      cpu: '512',
      memory: '1024',
      runtimePlatform: { operatingSystemFamily: 'LINUX', cpuArchitecture: 'X86_64' },
      executionRoleArn: 'arn:aws:iam::123456789012:role/exec',
      taskRoleArn: 'arn:aws:iam::123456789012:role/task',
    });
  });

  it('el ALB es público, en subredes públicas, y descarta headers inválidos', async () => {
    const { resources } = await buildCompute();
    expect(one(resources, 'aws:lb/loadBalancer:LoadBalancer')).toMatchObject({
      name: 'hello-api-staging-alb',
      loadBalancerType: 'application',
      internal: false,
      subnets: ['subnet-pub-a', 'subnet-pub-b'],
      securityGroups: ['sg-alb'],
      dropInvalidHeaderFields: true,
    });
  });

  it('el listener HTTP:80 reenvía al target group con health check a /health', async () => {
    const { resources } = await buildCompute();
    const listener = one(resources, 'aws:lb/listener:Listener');
    expect(listener).toMatchObject({ port: 80, protocol: 'HTTP' });
    expect(listener.defaultActions).toEqual([{ type: 'forward', targetGroupArn: TG_ARN }]);
    expect(one(resources, 'aws:lb/targetGroup:TargetGroup')).toMatchObject({
      name: 'hello-api-staging-tg3000',
      targetType: 'ip',
      deregistrationDelay: STOP_TIMEOUT_SECONDS,
      healthCheck: { path: '/health', matcher: '200' },
    });
  });

  it('[EXTRA] despliega sin downtime, con rollback automático y espera estado estable', async () => {
    const { resources } = await buildCompute();
    expect(one(resources, 'aws:ecs/service:Service')).toMatchObject({
      deploymentMinimumHealthyPercent: 100,
      deploymentMaximumPercent: 200,
      deploymentCircuitBreaker: { enable: true, rollback: true },
      waitForSteadyState: true,
      enableExecuteCommand: false,
    });
  });

  it('[EXTRA] activa Container Insights en el cluster', async () => {
    const { resources } = await buildCompute();
    expect(one(resources, 'aws:ecs/cluster:Cluster').settings).toEqual([
      { name: 'containerInsights', value: 'enabled' },
    ]);
  });

  it.each([
    ['true', 'FARGATE_SPOT'],
    ['false', 'FARGATE'],
  ])('[EXTRA] useFargateSpot=%s usa %s', async (useFargateSpot, provider) => {
    const { resources } = await buildCompute({ useFargateSpot });
    expect(one(resources, 'aws:ecs/service:Service').capacityProviderStrategies).toEqual([
      { capacityProvider: provider, weight: 1 },
    ]);
    expect(one(resources, 'aws:ecs/service:Service').launchType).toBeUndefined();
  });

  it.each([
    ['true', true],
    ['false', false],
  ])('[EXTRA] albDeletionProtection=%s', async (albDeletionProtection, expected) => {
    const { resources } = await buildCompute({ albDeletionProtection });
    expect(one(resources, 'aws:lb/loadBalancer:LoadBalancer').enableDeletionProtection).toBe(
      expected,
    );
  });

  it('expone la URL pública del ALB', async () => {
    const { compute } = await buildCompute();
    expect(await promiseOf(compute.albUrl)).toMatch(/^http:\/\//);
  });
});
