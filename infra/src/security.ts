import * as aws from '@pulumi/aws';
import * as pulumi from '@pulumi/pulumi';

import { commonTags, resourceName, type InfraConfig } from './config.js';
import { permissionsBoundaryArn, policyDocument, serviceTrustPolicy } from './iam.js';

/**
 * Seguridad de la aplicación: security groups y roles IAM de las tareas ECS.
 *
 * Flujo de red permitido (todo lo demás queda bloqueado):
 *
 *   Internet ──80/tcp──▶ SG ALB ──containerPort──▶ SG ECS ──443/tcp──▶ AWS (ECR, Logs, S3)
 */

/** Puerto público del ALB (HTTP; HTTPS queda documentado como mejora pendiente). */
export const ALB_LISTENER_PORT = 80;

/** Único puerto de salida de las tareas: APIs de AWS (ECR, CloudWatch Logs, S3). */
export const ECS_EGRESS_PORT = 443;

const ANYWHERE_IPV4 = '0.0.0.0/0';

export interface SecurityArgs {
  config: InfraConfig;
  vpcId: pulumi.Input<string>;
  /** Repositorio ECR desde el que la tarea descarga su imagen. */
  ecrRepositoryArn: pulumi.Input<string>;
  /** Log group de la aplicación en CloudWatch. */
  logGroupArn: pulumi.Input<string>;
}

export class Security extends pulumi.ComponentResource {
  public readonly albSecurityGroupId: pulumi.Output<string>;
  public readonly ecsSecurityGroupId: pulumi.Output<string>;
  public readonly executionRoleArn: pulumi.Output<string>;
  public readonly executionRoleName: pulumi.Output<string>;
  public readonly taskRoleArn: pulumi.Output<string>;
  public readonly taskRoleName: pulumi.Output<string>;

  constructor(name: string, args: SecurityArgs, opts?: pulumi.ComponentResourceOptions) {
    super('hello-api:security:Security', name, {}, opts);

    const cfg = args.config;
    const parent = { parent: this };
    const tags = (suffix: string) => ({ ...commonTags(cfg), Name: resourceName(cfg, suffix) });

    // =========================================================================
    // Security groups
    //
    // Se crean sin reglas en línea y cada regla es un recurso independiente: es la
    // forma recomendada por AWS/Pulumi, permite que dos SG se referencien entre sí sin
    // dependencias circulares y cada regla lleva su propia descripción.
    // Pulumi elimina la regla de salida "allow all" que AWS crea por defecto, así que
    // un SG sin reglas explícitas no permite ningún tráfico.
    // =========================================================================
    const albSg = new aws.ec2.SecurityGroup(
      `${name}-alb-sg`,
      {
        name: resourceName(cfg, 'alb-sg'),
        description: 'ALB publico: HTTP desde internet, salida solo hacia las tareas ECS',
        vpcId: args.vpcId,
        revokeRulesOnDelete: true,
        tags: tags('alb-sg'),
      },
      parent,
    );

    const ecsSg = new aws.ec2.SecurityGroup(
      `${name}-ecs-sg`,
      {
        name: resourceName(cfg, 'ecs-sg'),
        description: 'Tareas ECS: entrada solo desde el ALB, salida HTTPS hacia AWS',
        vpcId: args.vpcId,
        revokeRulesOnDelete: true,
        tags: tags('ecs-sg'),
      },
      parent,
    );

    this.albSecurityGroupId = albSg.id;
    this.ecsSecurityGroupId = ecsSg.id;

    // ALB: entrada HTTP desde internet (es el único recurso público).
    new aws.vpc.SecurityGroupIngressRule(
      `${name}-alb-in-http`,
      {
        securityGroupId: albSg.id,
        description: 'HTTP desde internet',
        ipProtocol: 'tcp',
        fromPort: ALB_LISTENER_PORT,
        toPort: ALB_LISTENER_PORT,
        cidrIpv4: ANYWHERE_IPV4,
        tags: tags('alb-in-http'),
      },
      parent,
    );

    // ALB: salida solo hacia las tareas ECS, en el puerto de la aplicación.
    new aws.vpc.SecurityGroupEgressRule(
      `${name}-alb-out-ecs`,
      {
        securityGroupId: albSg.id,
        description: 'Trafico y health checks hacia las tareas ECS',
        ipProtocol: 'tcp',
        fromPort: cfg.containerPort,
        toPort: cfg.containerPort,
        referencedSecurityGroupId: ecsSg.id,
        tags: tags('alb-out-ecs'),
      },
      parent,
    );

    // ECS: entrada SOLO desde el SG del ALB y SOLO en el puerto de la aplicación.
    // Nunca desde un rango CIDR: aunque alguien agregue una IP pública a la tarea, no
    // sería alcanzable desde internet.
    new aws.vpc.SecurityGroupIngressRule(
      `${name}-ecs-in-alb`,
      {
        securityGroupId: ecsSg.id,
        description: 'Trafico desde el ALB al puerto de la aplicacion',
        ipProtocol: 'tcp',
        fromPort: cfg.containerPort,
        toPort: cfg.containerPort,
        referencedSecurityGroupId: albSg.id,
        tags: tags('ecs-in-alb'),
      },
      parent,
    );

    // [EXTRA] ECS: salida solo HTTPS (ECR, CloudWatch Logs y S3 vía endpoint). Si la app
    // fuera comprometida, no podría abrir conexiones a otros puertos (SSH, bases de
    // datos externas, IRC, etc.). La resolución DNS usa el resolver de la VPC, que no
    // está sujeto a security groups.
    new aws.vpc.SecurityGroupEgressRule(
      `${name}-ecs-out-https`,
      {
        securityGroupId: ecsSg.id,
        description: 'HTTPS hacia las APIs de AWS (ECR, CloudWatch Logs, S3)',
        ipProtocol: 'tcp',
        fromPort: ECS_EGRESS_PORT,
        toPort: ECS_EGRESS_PORT,
        cidrIpv4: ANYWHERE_IPV4,
        tags: tags('ecs-out-https'),
      },
      parent,
    );

    // =========================================================================
    // Roles IAM de la tarea
    //
    // Los nombres llevan el prefijo <servicio>-<entorno>: IAM es global en la cuenta y
    // staging y prod no pueden compartir un rol llamado "ecsTaskExecutionRole".
    // Ambos roles llevan el permissions boundary del entorno (creado por bootstrap).
    // =========================================================================
    const identity = aws.getCallerIdentityOutput({}, parent);
    const region = aws.getRegionOutput({}, parent).region;
    const boundaryArn = permissionsBoundaryArn(cfg, identity.accountId);

    const ecsTrustPolicy = pulumi
      .all([identity.accountId, region])
      .apply(([account, reg]) =>
        JSON.stringify(
          serviceTrustPolicy('ecs-tasks.amazonaws.com', account, `arn:aws:ecs:${reg}:${account}:*`),
        ),
      );

    // ecsTaskExecutionRole: lo usa el agente de ECS (no la aplicación) para descargar la
    // imagen y enviar los logs. Solo puede hacer eso, y solo sobre los recursos de la app.
    const executionRole = new aws.iam.Role(
      `${name}-execution-role`,
      {
        name: resourceName(cfg, 'ecsTaskExecutionRole'),
        description: 'Agente ECS: descarga la imagen desde ECR y escribe logs en CloudWatch',
        assumeRolePolicy: ecsTrustPolicy,
        permissionsBoundary: boundaryArn,
        maxSessionDuration: 3600,
        tags: tags('ecsTaskExecutionRole'),
      },
      parent,
    );

    // Política propia en lugar de la gestionada AmazonECSTaskExecutionRolePolicy, que
    // permite descargar imágenes de CUALQUIER repositorio y escribir en CUALQUIER log group.
    new aws.iam.RolePolicy(
      `${name}-execution-policy`,
      {
        name: 'pull-image-and-write-logs',
        role: executionRole.id,
        policy: pulumi.all([args.ecrRepositoryArn, args.logGroupArn]).apply(([repoArn, logArn]) =>
          JSON.stringify(
            policyDocument(
              {
                // GetAuthorizationToken no admite permisos por recurso: AWS exige "*".
                Sid: 'EcrAuthToken',
                Effect: 'Allow',
                Action: 'ecr:GetAuthorizationToken',
                Resource: '*',
              },
              {
                Sid: 'PullAppImage',
                Effect: 'Allow',
                Action: [
                  'ecr:BatchCheckLayerAvailability',
                  'ecr:GetDownloadUrlForLayer',
                  'ecr:BatchGetImage',
                ],
                Resource: repoArn,
              },
              {
                Sid: 'WriteAppLogs',
                Effect: 'Allow',
                Action: ['logs:CreateLogStream', 'logs:PutLogEvents'],
                Resource: [logArn, `${logArn}:*`],
              },
            ),
          ),
        ),
      },
      parent,
    );

    // appTaskRole: identidad de la APLICACIÓN dentro del contenedor. La API no llama a
    // ningún servicio de AWS, así que no tiene ningún permiso (mínimo privilegio).
    const taskRole = new aws.iam.Role(
      `${name}-task-role`,
      {
        name: resourceName(cfg, 'appTaskRole'),
        description: 'Identidad de la aplicacion: sin permisos (la API no usa servicios AWS)',
        assumeRolePolicy: ecsTrustPolicy,
        permissionsBoundary: boundaryArn,
        maxSessionDuration: 3600,
        tags: tags('appTaskRole'),
      },
      parent,
    );

    // [EXTRA] Garantiza que appTaskRole siga SIN políticas: si alguien adjunta una
    // política manualmente (consola, CLI), el siguiente `pulumi up` la elimina.
    new aws.iam.RolePoliciesExclusive(
      `${name}-task-role-no-inline`,
      { roleName: taskRole.name, policyNames: [] },
      parent,
    );
    new aws.iam.RolePolicyAttachmentsExclusive(
      `${name}-task-role-no-managed`,
      { roleName: taskRole.name, policyArns: [] },
      parent,
    );

    this.executionRoleArn = executionRole.arn;
    this.executionRoleName = executionRole.name;
    this.taskRoleArn = taskRole.arn;
    this.taskRoleName = taskRole.name;

    this.registerOutputs({
      albSecurityGroupId: this.albSecurityGroupId,
      ecsSecurityGroupId: this.ecsSecurityGroupId,
      executionRoleArn: this.executionRoleArn,
      taskRoleArn: this.taskRoleArn,
    });
  }
}
