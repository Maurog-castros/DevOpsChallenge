import { appLogGroupName } from '../compute.js';
import type { NamingConfig } from '../config.js';
import { policyDocument, type PolicyDocument, type PolicyStatement } from '../iam.js';

/**
 * Políticas IAM del stack bootstrap, como funciones puras (testeables sin Pulumi).
 *
 * Modelo de seguridad del despliegue:
 *
 *   Bitbucket (paso de deploy del entorno X)
 *     └─ token OIDC (aud = workspace, sub = {repo}:{environment-X}:{step})
 *          └─ sts:AssumeRoleWithWebIdentity → BitbucketDeployRole-X  (credenciales de 1 h)
 *               └─ solo puede crear/modificar recursos "hello-api-X-*" en la región,
 *                  y todo rol que cree queda limitado por el permissions boundary de X.
 */

export interface DeployPolicyInput {
  naming: NamingConfig;
  accountId: string;
  region: string;
  ecrRepositoryArn: string;
  boundaryPolicyArn: string;
  deployPolicyArn: string;
}

/** Prefijo de todos los recursos de un entorno: <servicio>-<entorno>. */
export const environmentPrefix = (naming: NamingConfig) =>
  `${naming.serviceName}-${naming.environment}`;

const arn = (service: string, region: string, account: string, resource: string) =>
  `arn:aws:${service}:${region}:${account}:${resource}`;

/** ARNs de los log groups de un entorno (aplicación y VPC Flow Logs). */
function logGroupArns(naming: NamingConfig, region: string, account: string): string[] {
  const groups = [appLogGroupName(naming), `/vpc/${environmentPrefix(naming)}-*`];
  return groups.flatMap((group) => {
    const base = arn('logs', region, account, `log-group:${group}`);
    return [base, `${base}:*`];
  });
}

/**
 * Política de confianza del rol de despliegue: SOLO tokens OIDC de Bitbucket emitidos
 * para este workspace (aud) y para pasos de este repositorio que se ejecutan en el
 * deployment environment indicado (sub). Ni otros repos, ni otros entornos, ni PRs.
 *
 * Formato del `sub` verificado con un token real de Bitbucket Pipelines:
 *   paso con deployment:  {repositoryUuid}:{environmentUuid}:{stepUuid}
 *   paso sin deployment:  {repositoryUuid}:{stepUuid}
 */
export function deployTrustPolicy(input: {
  oidcProviderArn: string;
  oidcUrl: string;
  audience: string;
  repositoryUuid: string;
  environmentUuid: string;
}): PolicyDocument {
  const host = input.oidcUrl.replace(/^https:\/\//, '');
  return policyDocument({
    Sid: 'BitbucketPipelinesDeployment',
    Effect: 'Allow',
    Principal: { Federated: input.oidcProviderArn },
    Action: 'sts:AssumeRoleWithWebIdentity',
    Condition: {
      StringEquals: { [`${host}:aud`]: input.audience },
      StringLike: { [`${host}:sub`]: `${input.repositoryUuid}:${input.environmentUuid}:*` },
    },
  });
}

/**
 * Permissions boundary del entorno: el TECHO de permisos de cualquier rol que cree el
 * pipeline. Contiene exactamente lo que necesitan los roles de la aplicación (descargar
 * la imagen y escribir logs). Aunque un rol tuviera una política "*:*", sus permisos
 * efectivos serían la intersección con esto.
 */
export function permissionsBoundaryPolicy(input: {
  naming: NamingConfig;
  accountId: string;
  region: string;
  ecrRepositoryArn: string;
}): PolicyDocument {
  return policyDocument(
    {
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
      Resource: input.ecrRepositoryArn,
    },
    {
      Sid: 'WriteEnvironmentLogs',
      Effect: 'Allow',
      Action: [
        'logs:CreateLogStream',
        'logs:PutLogEvents',
        'logs:DescribeLogGroups',
        'logs:DescribeLogStreams',
      ],
      Resource: logGroupArns(input.naming, input.region, input.accountId),
    },
  );
}

/** Política de permisos del rol de despliegue de un entorno. */
export function deployPolicy(input: DeployPolicyInput): PolicyDocument {
  const { naming, accountId: account, region } = input;
  const prefix = environmentPrefix(naming); // hello-api-staging
  const inRegion = { StringEquals: { 'aws:RequestedRegion': region } };
  const rolesArn = `arn:aws:iam::${account}:role/${prefix}-*`;

  const statements: PolicyStatement[] = [
    // --- Lectura (necesaria para que Pulumi calcule el diff y haga refresh) --------
    {
      Sid: 'ReadOnlyDiscovery',
      Effect: 'Allow',
      Action: [
        'ec2:Describe*',
        // Lectura que CreateLoadBalancer invoca internamente para validar los security
        // groups (detectado en el primer despliegue real; no está cubierta por Describe*).
        'ec2:GetSecurityGroupsForVpc',
        'elasticloadbalancing:Describe*',
        'ecs:Describe*',
        'ecs:List*',
        'logs:DescribeLogGroups',
        'logs:ListTagsForResource',
        'logs:ListTagsLogGroup',
      ],
      Resource: '*',
      Condition: inRegion,
    },

    // --- ECR: publicar la imagen (solo en el repositorio de la app) ------------------
    {
      Sid: 'EcrAuthToken',
      Effect: 'Allow',
      Action: 'ecr:GetAuthorizationToken',
      Resource: '*',
    },
    {
      Sid: 'EcrPushAppImage',
      Effect: 'Allow',
      Action: [
        'ecr:BatchCheckLayerAvailability',
        'ecr:InitiateLayerUpload',
        'ecr:UploadLayerPart',
        'ecr:CompleteLayerUpload',
        'ecr:PutImage',
        'ecr:BatchGetImage',
        'ecr:DescribeImages',
        'ecr:DescribeRepositories',
      ],
      Resource: input.ecrRepositoryArn,
    },

    // --- Red (VPC). La API de EC2 casi no admite permisos por recurso en la creación,
    //     así que se acota por acción explícita y región (nunca ec2:* ni RunInstances).
    {
      Sid: 'ManageNetwork',
      Effect: 'Allow',
      Action: [
        'ec2:CreateVpc',
        'ec2:DeleteVpc',
        'ec2:ModifyVpcAttribute',
        'ec2:CreateSubnet',
        'ec2:DeleteSubnet',
        'ec2:ModifySubnetAttribute',
        'ec2:CreateInternetGateway',
        'ec2:DeleteInternetGateway',
        'ec2:AttachInternetGateway',
        'ec2:DetachInternetGateway',
        'ec2:CreateRouteTable',
        'ec2:DeleteRouteTable',
        'ec2:CreateRoute',
        'ec2:DeleteRoute',
        'ec2:ReplaceRoute',
        'ec2:AssociateRouteTable',
        'ec2:DisassociateRouteTable',
        'ec2:AllocateAddress',
        'ec2:ReleaseAddress',
        'ec2:DisassociateAddress',
        'ec2:CreateNatGateway',
        'ec2:DeleteNatGateway',
        'ec2:CreateSecurityGroup',
        'ec2:DeleteSecurityGroup',
        'ec2:AuthorizeSecurityGroupIngress',
        'ec2:AuthorizeSecurityGroupEgress',
        'ec2:RevokeSecurityGroupIngress',
        'ec2:RevokeSecurityGroupEgress',
        'ec2:ModifySecurityGroupRules',
        'ec2:UpdateSecurityGroupRuleDescriptionsIngress',
        'ec2:UpdateSecurityGroupRuleDescriptionsEgress',
        'ec2:CreateVpcEndpoint',
        'ec2:DeleteVpcEndpoints',
        'ec2:ModifyVpcEndpoint',
        'ec2:CreateFlowLogs',
        'ec2:DeleteFlowLogs',
        'ec2:CreateTags',
        'ec2:DeleteTags',
      ],
      Resource: '*',
      Condition: inRegion,
    },

    // --- Load balancer: ALB y listeners por prefijo de nombre; los target groups usan
    //     nombre autogenerado (para poder reemplazarlos), por eso se acotan por cuenta.
    {
      Sid: 'ManageLoadBalancer',
      Effect: 'Allow',
      Action: [
        'elasticloadbalancing:CreateLoadBalancer',
        'elasticloadbalancing:DeleteLoadBalancer',
        'elasticloadbalancing:ModifyLoadBalancerAttributes',
        'elasticloadbalancing:SetSecurityGroups',
        'elasticloadbalancing:SetSubnets',
        'elasticloadbalancing:CreateListener',
        'elasticloadbalancing:DeleteListener',
        'elasticloadbalancing:ModifyListener',
        'elasticloadbalancing:CreateTargetGroup',
        'elasticloadbalancing:DeleteTargetGroup',
        'elasticloadbalancing:ModifyTargetGroup',
        'elasticloadbalancing:ModifyTargetGroupAttributes',
        'elasticloadbalancing:AddTags',
        'elasticloadbalancing:RemoveTags',
      ],
      Resource: [
        arn('elasticloadbalancing', region, account, `loadbalancer/app/${prefix}-*`),
        arn('elasticloadbalancing', region, account, `listener/app/${prefix}-*`),
        arn('elasticloadbalancing', region, account, 'targetgroup/*'),
      ],
    },

    // --- ECS: cluster y servicio por prefijo de nombre --------------------------------
    {
      Sid: 'ManageEcsClusterAndService',
      Effect: 'Allow',
      Action: [
        'ecs:CreateCluster',
        'ecs:DeleteCluster',
        'ecs:UpdateCluster',
        'ecs:UpdateClusterSettings',
        'ecs:PutClusterCapacityProviders',
        'ecs:CreateService',
        'ecs:UpdateService',
        'ecs:DeleteService',
        'ecs:TagResource',
        'ecs:UntagResource',
      ],
      Resource: [
        arn('ecs', region, account, `cluster/${prefix}-*`),
        arn('ecs', region, account, `service/${prefix}-*/*`),
        arn('ecs', region, account, `task-definition/${prefix}-*:*`),
      ],
    },
    {
      // RegisterTaskDefinition no admite permisos por recurso: AWS exige "*".
      Sid: 'ManageEcsTaskDefinitions',
      Effect: 'Allow',
      Action: ['ecs:RegisterTaskDefinition', 'ecs:DeregisterTaskDefinition'],
      Resource: '*',
      Condition: inRegion,
    },

    // --- CloudWatch Logs: solo los log groups del entorno ------------------------------
    {
      Sid: 'ManageEnvironmentLogGroups',
      Effect: 'Allow',
      Action: [
        'logs:CreateLogGroup',
        'logs:DeleteLogGroup',
        'logs:PutRetentionPolicy',
        'logs:DeleteRetentionPolicy',
        'logs:TagResource',
        'logs:UntagResource',
        'logs:TagLogGroup',
        'logs:UntagLogGroup',
      ],
      Resource: logGroupArns(naming, region, account),
    },

    // --- IAM: solo roles del entorno ----------------------------------------------------
    {
      Sid: 'ManageEnvironmentRoles',
      Effect: 'Allow',
      Action: [
        'iam:GetRole',
        'iam:GetRolePolicy',
        'iam:ListRolePolicies',
        'iam:ListAttachedRolePolicies',
        'iam:ListInstanceProfilesForRole',
        'iam:UpdateRole',
        'iam:UpdateRoleDescription',
        'iam:UpdateAssumeRolePolicy',
        'iam:TagRole',
        'iam:UntagRole',
        'iam:PutRolePolicy',
        'iam:DeleteRolePolicy',
        'iam:DetachRolePolicy',
        'iam:DeleteRole',
      ],
      Resource: rolesArn,
    },
    {
      // [EXTRA] Crear un rol (o cambiar su boundary) EXIGE el boundary del entorno: si
      // la solicitud no lo incluye, AWS la rechaza. Esto evita la escalada de
      // privilegios "crear un rol con más permisos que yo y asumirlo".
      Sid: 'CreateRolesOnlyWithBoundary',
      Effect: 'Allow',
      Action: ['iam:CreateRole', 'iam:PutRolePermissionsBoundary'],
      Resource: rolesArn,
      Condition: { StringEquals: { 'iam:PermissionsBoundary': input.boundaryPolicyArn } },
    },
    {
      Sid: 'PassRolesOnlyToEcsAndFlowLogs',
      Effect: 'Allow',
      Action: 'iam:PassRole',
      Resource: rolesArn,
      Condition: {
        StringEquals: {
          'iam:PassedToService': ['ecs-tasks.amazonaws.com', 'vpc-flow-logs.amazonaws.com'],
        },
      },
    },
    {
      // Roles vinculados a servicio que ECS y ELB crean la primera vez en la cuenta.
      Sid: 'CreateServiceLinkedRoles',
      Effect: 'Allow',
      Action: 'iam:CreateServiceLinkedRole',
      Resource: `arn:aws:iam::${account}:role/aws-service-role/*`,
      Condition: {
        StringEquals: {
          'iam:AWSServiceName': ['ecs.amazonaws.com', 'elasticloadbalancing.amazonaws.com'],
        },
      },
    },

    // --- [EXTRA] Denegaciones explícitas (prevalecen sobre cualquier Allow) ----------
    {
      Sid: 'DenyBoundaryRemoval',
      Effect: 'Deny',
      Action: 'iam:DeleteRolePermissionsBoundary',
      Resource: '*',
    },
    {
      Sid: 'DenyPolicyTampering',
      Effect: 'Deny',
      Action: [
        'iam:CreatePolicyVersion',
        'iam:DeletePolicy',
        'iam:DeletePolicyVersion',
        'iam:SetDefaultPolicyVersion',
      ],
      Resource: [input.boundaryPolicyArn, input.deployPolicyArn],
    },
    {
      Sid: 'DenyLongLivedIdentities',
      Effect: 'Deny',
      Action: [
        'iam:CreateUser',
        'iam:CreateAccessKey',
        'iam:CreateLoginProfile',
        'iam:AttachUserPolicy',
        'iam:PutUserPolicy',
        'iam:CreateGroup',
      ],
      Resource: '*',
    },
    {
      // La app no usa políticas gestionadas: adjuntar una (p. ej. AdministratorAccess)
      // nunca es legítimo desde el pipeline.
      Sid: 'DenyManagedPolicyAttachment',
      Effect: 'Deny',
      Action: 'iam:AttachRolePolicy',
      Resource: '*',
    },
    {
      // Nada fuera de la región del entorno (IAM y STS son globales).
      Sid: 'DenyOtherRegions',
      Effect: 'Deny',
      NotAction: ['iam:*', 'sts:*'],
      Resource: '*',
      Condition: { StringNotEquals: { 'aws:RequestedRegion': region } },
    },
  ];

  return policyDocument(...statements);
}

/**
 * [EXTRA] Ciclo de vida de ECR: borra imágenes sin tag (capas huérfanas de builds
 * fallidos) al día siguiente y conserva solo las últimas N imágenes con tag.
 */
export function ecrLifecyclePolicy(maxImages: number): string {
  return JSON.stringify({
    rules: [
      {
        rulePriority: 1,
        description: 'Eliminar imagenes sin tag despues de 1 dia',
        selection: {
          tagStatus: 'untagged',
          countType: 'sinceImagePushed',
          countUnit: 'days',
          countNumber: 1,
        },
        action: { type: 'expire' },
      },
      {
        rulePriority: 2,
        description: `Conservar solo las ultimas ${maxImages} imagenes`,
        selection: { tagStatus: 'any', countType: 'imageCountMoreThan', countNumber: maxImages },
        action: { type: 'expire' },
      },
    ],
  });
}
