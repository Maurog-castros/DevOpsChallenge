import * as aws from '@pulumi/aws';
import * as pulumi from '@pulumi/pulumi';

import { commonTags, resourceName, type InfraConfig, type NamingConfig } from './config.js';
import { ALB_LISTENER_PORT } from './security.js';

/**
 * Cómputo: log group, ALB público y servicio ECS Fargate en subredes privadas.
 *
 *   Internet → ALB (subredes públicas) → Target group (IP) → Tareas Fargate (privadas)
 */

/** Usuario no-root de la imagen distroless (mismo UID que el Dockerfile). */
export const CONTAINER_USER = '65532:65532';

/** Tiempo que ECS espera tras SIGTERM antes de SIGKILL (igual que en docker-compose). */
export const STOP_TIMEOUT_SECONDS = 30;

/** Nombre del contenedor dentro de la task definition. */
export const CONTAINER_NAME = 'api';

/** Longitud máxima de los nombres de ALB y target groups en AWS. */
export const ELB_NAME_MAX_LENGTH = 32;

/**
 * Nombre del target group: `<servicio>-<entorno>-tg<puerto>`. Si excede el límite de AWS
 * (32), se recorta la parte base para que el sufijo con el puerto siempre se conserve.
 *
 * No se usa el autonaming de Pulumi: agrega 7 caracteres aleatorios al nombre lógico y
 * supera el límite (error detectado en el primer despliegue real; los mocks no validan
 * restricciones de AWS).
 */
export function targetGroupName(
  cfg: Pick<InfraConfig, 'serviceName' | 'environment' | 'containerPort'>,
): string {
  const suffix = `-tg${cfg.containerPort}`;
  const base = `${cfg.serviceName}-${cfg.environment}`
    .slice(0, ELB_NAME_MAX_LENGTH - suffix.length)
    .replace(/-+$/, '');
  return `${base}${suffix}`;
}

/** Nombre del log group de la aplicación. */
export function appLogGroupName(cfg: NamingConfig): string {
  return `/ecs/${cfg.serviceName}-${cfg.environment}`;
}

/**
 * Log group de la aplicación. Se crea aparte del componente Compute porque el rol de
 * ejecución (módulo de seguridad) necesita su ARN antes de crear la task definition.
 */
export function createAppLogGroup(
  cfg: InfraConfig,
  opts?: pulumi.CustomResourceOptions,
): aws.cloudwatch.LogGroup {
  return new aws.cloudwatch.LogGroup(
    resourceName(cfg, 'app-logs'),
    {
      name: appLogGroupName(cfg),
      // Requisito del challenge: retención explícita (sin ella, los logs se guardan
      // para siempre y el costo crece sin límite).
      retentionInDays: cfg.logRetentionDays,
      tags: { ...commonTags(cfg), Name: resourceName(cfg, 'app-logs') },
    },
    opts,
  );
}

export interface ContainerDefinitionInput {
  imageUri: string;
  logGroupName: string;
  region: string;
}

/**
 * Definición del contenedor (función pura: se testea sin el motor de Pulumi).
 * Replica el endurecimiento del docker-compose local.
 */
export function containerDefinitions(cfg: InfraConfig, input: ContainerDefinitionInput) {
  return [
    {
      name: CONTAINER_NAME,
      image: input.imageUri,
      essential: true,
      portMappings: [{ containerPort: cfg.containerPort, protocol: 'tcp', name: 'http' }],

      // Configuración 12-factor. Sin secretos: si en el futuro hicieran falta, irían en
      // `secrets` referenciando Secrets Manager o SSM Parameter Store (nunca aquí).
      environment: [
        { name: 'NODE_ENV', value: 'production' },
        { name: 'HOST', value: '0.0.0.0' },
        { name: 'PORT', value: String(cfg.containerPort) },
        { name: 'LOG_LEVEL', value: 'info' },
        { name: 'SERVICE_NAME', value: cfg.serviceName },
        { name: 'APP_VERSION', value: cfg.imageTag },
      ],

      // [EXTRA] Endurecimiento del contenedor (equivalente al docker-compose).
      user: CONTAINER_USER,
      readonlyRootFilesystem: true,
      privileged: false,
      linuxParameters: {
        capabilities: { drop: ['ALL'] },
        // tini como PID 1: reenvía SIGTERM y recoge procesos zombie.
        initProcessEnabled: true,
      },

      // Mismo script que el HEALTHCHECK del Dockerfile (la imagen no tiene shell ni curl).
      healthCheck: {
        command: ['CMD', '/nodejs/bin/node', 'dist/healthcheck.js'],
        interval: 30,
        timeout: 5,
        retries: 3,
        startPeriod: 10,
      },
      stopTimeout: STOP_TIMEOUT_SECONDS,

      logConfiguration: {
        logDriver: 'awslogs',
        options: {
          'awslogs-group': input.logGroupName,
          'awslogs-region': input.region,
          'awslogs-stream-prefix': cfg.serviceName,
          // [EXTRA] Si CloudWatch se ralentiza, la app no se bloquea esperando a escribir
          // logs: se usa un buffer en memoria (puede perder logs solo si se llena).
          mode: 'non-blocking',
          'max-buffer-size': '25m',
        },
      },
    },
  ];
}

export interface ComputeArgs {
  config: InfraConfig;
  vpcId: pulumi.Input<string>;
  publicSubnetIds: pulumi.Input<string>[];
  privateSubnetIds: pulumi.Input<string>[];
  albSecurityGroupId: pulumi.Input<string>;
  ecsSecurityGroupId: pulumi.Input<string>;
  executionRoleArn: pulumi.Input<string>;
  taskRoleArn: pulumi.Input<string>;
  ecrRepositoryUrl: pulumi.Input<string>;
  logGroupName: pulumi.Input<string>;
}

export class Compute extends pulumi.ComponentResource {
  public readonly albDnsName: pulumi.Output<string>;
  public readonly albUrl: pulumi.Output<string>;
  public readonly clusterName: pulumi.Output<string>;
  public readonly serviceName: pulumi.Output<string>;
  public readonly taskDefinitionArn: pulumi.Output<string>;
  public readonly targetGroupArn: pulumi.Output<string>;
  public readonly imageUri: pulumi.Output<string>;

  constructor(name: string, args: ComputeArgs, opts?: pulumi.ComponentResourceOptions) {
    super('hello-api:compute:Compute', name, {}, opts);

    const cfg = args.config;
    const parent = { parent: this };
    const tags = (suffix: string) => ({ ...commonTags(cfg), Name: resourceName(cfg, suffix) });
    const region = aws.getRegionOutput({}, parent).region;

    this.imageUri = pulumi.interpolate`${args.ecrRepositoryUrl}:${cfg.imageTag}`;

    // =========================================================================
    // Application Load Balancer (único punto de entrada público)
    // =========================================================================
    const alb = new aws.lb.LoadBalancer(
      `${name}-alb`,
      {
        name: resourceName(cfg, 'alb'),
        loadBalancerType: 'application',
        internal: false,
        subnets: args.publicSubnetIds,
        securityGroups: [args.albSecurityGroupId],
        // [EXTRA] Descarta headers HTTP malformados (mitiga HTTP request smuggling).
        dropInvalidHeaderFields: true,
        // [EXTRA] En prod impide borrar el ALB por error (pulumi destroy, refactor).
        enableDeletionProtection: cfg.albDeletionProtection,
        enableHttp2: true,
        idleTimeout: 60,
        tags: tags('alb'),
      },
      parent,
    );

    // Target group de tipo "ip": obligatorio con Fargate (awsvpc). El nombre incluye el
    // puerto: si cambia, el reemplazo crea el nuevo antes de borrar el anterior sin
    // conflicto de nombres (create-before-delete, sin downtime).
    const targetGroup = new aws.lb.TargetGroup(
      `${name}-tg`,
      {
        name: targetGroupName(cfg),
        targetType: 'ip',
        protocol: 'HTTP',
        port: cfg.containerPort,
        vpcId: args.vpcId,
        // Alineado con el apagado ordenado: ECS deja de enviar tráfico, espera a que se
        // drenen las conexiones y recién entonces detiene la tarea.
        deregistrationDelay: STOP_TIMEOUT_SECONDS,
        healthCheck: {
          enabled: true,
          path: '/health',
          protocol: 'HTTP',
          port: 'traffic-port',
          matcher: '200',
          interval: 15,
          timeout: 5,
          healthyThreshold: 2,
          unhealthyThreshold: 3,
        },
        tags: tags('tg'),
      },
      parent,
    );

    const listener = new aws.lb.Listener(
      `${name}-http`,
      {
        loadBalancerArn: alb.arn,
        port: ALB_LISTENER_PORT,
        protocol: 'HTTP',
        defaultActions: [{ type: 'forward', targetGroupArn: targetGroup.arn }],
        tags: tags('http'),
      },
      parent,
    );

    // =========================================================================
    // Cluster ECS
    // =========================================================================
    const cluster = new aws.ecs.Cluster(
      `${name}-cluster`,
      {
        name: resourceName(cfg, 'cluster'),
        // [EXTRA] Métricas de CPU, memoria y red por tarea y por servicio.
        settings: [{ name: 'containerInsights', value: 'enabled' }],
        tags: tags('cluster'),
      },
      parent,
    );

    const capacityProvider = cfg.useFargateSpot ? 'FARGATE_SPOT' : 'FARGATE';
    const clusterCapacity = new aws.ecs.ClusterCapacityProviders(
      `${name}-capacity`,
      {
        clusterName: cluster.name,
        capacityProviders: ['FARGATE', 'FARGATE_SPOT'],
        defaultCapacityProviderStrategies: [{ capacityProvider, weight: 1 }],
      },
      parent,
    );

    // =========================================================================
    // Task definition
    // =========================================================================
    const taskDefinition = new aws.ecs.TaskDefinition(
      `${name}-task`,
      {
        family: resourceName(cfg, 'task'),
        requiresCompatibilities: ['FARGATE'],
        networkMode: 'awsvpc',
        cpu: String(cfg.cpu),
        memory: String(cfg.memory),
        // X86_64: la imagen se construye de forma nativa en los runners de Bitbucket.
        runtimePlatform: { operatingSystemFamily: 'LINUX', cpuArchitecture: 'X86_64' },
        executionRoleArn: args.executionRoleArn,
        taskRoleArn: args.taskRoleArn,
        containerDefinitions: pulumi
          .all([this.imageUri, args.logGroupName, region])
          .apply(([imageUri, logGroupName, reg]) =>
            JSON.stringify(containerDefinitions(cfg, { imageUri, logGroupName, region: reg })),
          ),
        tags: tags('task'),
      },
      parent,
    );

    // =========================================================================
    // Servicio ECS
    // =========================================================================
    const service = new aws.ecs.Service(
      `${name}-service`,
      {
        name: resourceName(cfg, 'service'),
        cluster: cluster.arn,
        taskDefinition: taskDefinition.arn,
        desiredCount: cfg.desiredCount,
        // [EXTRA] FARGATE_SPOT en staging (más barato), FARGATE on-demand en prod.
        capacityProviderStrategies: [{ capacityProvider, weight: 1 }],
        platformVersion: 'LATEST',

        // Requisito del challenge: tareas en subredes privadas y SIN IP pública.
        networkConfiguration: {
          subnets: args.privateSubnetIds,
          securityGroups: [args.ecsSecurityGroupId],
          assignPublicIp: false,
        },

        loadBalancers: [
          {
            targetGroupArn: targetGroup.arn,
            containerName: CONTAINER_NAME,
            containerPort: cfg.containerPort,
          },
        ],
        healthCheckGracePeriodSeconds: 30,

        // [EXTRA] Despliegue sin downtime y con rollback automático: las tareas nuevas
        // arrancan junto a las actuales y, si no quedan sanas, ECS vuelve a la versión
        // anterior por sí solo.
        deploymentMinimumHealthyPercent: 100,
        deploymentMaximumPercent: 200,
        deploymentCircuitBreaker: { enable: true, rollback: true },
        availabilityZoneRebalancing: 'ENABLED',

        // [EXTRA] `pulumi up` termina en éxito solo cuando el servicio está estable: si el
        // despliegue falla, el pipeline también falla.
        waitForSteadyState: true,

        // ECS Exec deshabilitado: la imagen distroless no tiene shell.
        enableExecuteCommand: false,
        enableEcsManagedTags: true,
        propagateTags: 'SERVICE',
        tags: tags('service'),
      },
      { ...parent, dependsOn: [listener, clusterCapacity] },
    );

    this.albDnsName = alb.dnsName;
    this.albUrl = pulumi.interpolate`http://${alb.dnsName}`;
    this.clusterName = cluster.name;
    this.serviceName = service.name;
    this.taskDefinitionArn = taskDefinition.arn;
    this.targetGroupArn = targetGroup.arn;

    this.registerOutputs({
      albUrl: this.albUrl,
      clusterName: this.clusterName,
      serviceName: this.serviceName,
      taskDefinitionArn: this.taskDefinitionArn,
    });
  }
}
