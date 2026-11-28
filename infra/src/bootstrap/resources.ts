import * as aws from '@pulumi/aws';
import * as pulumi from '@pulumi/pulumi';

import { commonTags, type NamingConfig } from '../config.js';
import { permissionsBoundaryArn, permissionsBoundaryName } from '../iam.js';
import { bitbucketOidcAudience, bitbucketOidcUrl, type BootstrapConfig } from './config.js';
import {
  deployPolicy,
  deployTrustPolicy,
  ecrLifecyclePolicy,
  environmentPrefix,
  permissionsBoundaryPolicy,
} from './policies.js';

/** Nombre del rol de despliegue de un entorno. */
export function deployRoleName(environment: string): string {
  return `BitbucketDeployRole-${environment}`;
}

export interface EnvironmentAccess {
  deployRoleArn: pulumi.Output<string>;
  boundaryPolicyArn: pulumi.Output<string>;
}

/**
 * Recursos compartidos que el pipeline necesita ANTES de poder desplegar:
 * proveedor OIDC, repositorio ECR y, por cada entorno, su boundary y su rol de despliegue.
 */
export class Bootstrap extends pulumi.ComponentResource {
  public readonly oidcProviderArn: pulumi.Output<string>;
  public readonly ecrRepositoryArn: pulumi.Output<string>;
  public readonly ecrRepositoryUrl: pulumi.Output<string>;
  public readonly ecrRepositoryName: pulumi.Output<string>;
  public readonly environments: Record<string, EnvironmentAccess>;

  constructor(name: string, cfg: BootstrapConfig, opts?: pulumi.ComponentResourceOptions) {
    super('hello-api:bootstrap:Bootstrap', name, {}, opts);

    const parent = { parent: this };
    const sharedTags = { Project: cfg.serviceName, Environment: 'shared', ManagedBy: 'pulumi' };
    const identity = aws.getCallerIdentityOutput({}, parent);
    const region = aws.getRegionOutput({}, parent).region;

    // =========================================================================
    // Proveedor OIDC de Bitbucket Pipelines: el pipeline obtiene credenciales
    // temporales de AWS sin guardar access keys de larga duración en Bitbucket.
    // =========================================================================
    const oidcUrl = bitbucketOidcUrl(cfg.bitbucketWorkspace);
    const audience = bitbucketOidcAudience(cfg.bitbucketWorkspaceUuid);
    const oidcProvider = new aws.iam.OpenIdConnectProvider(
      `${name}-bitbucket-oidc`,
      {
        url: oidcUrl,
        clientIdLists: [audience],
        // Sin thumbprint: AWS valida el certificado de Bitbucket contra su biblioteca
        // de CAs raíz de confianza (no hay que actualizarlo cuando rota el certificado).
        tags: { ...sharedTags, Name: `${cfg.serviceName}-bitbucket-oidc` },
      },
      parent,
    );
    this.oidcProviderArn = oidcProvider.arn;

    // =========================================================================
    // Repositorio ECR compartido: la misma imagen (mismo SHA) se prueba en staging y
    // se promueve a prod ("build once, deploy many").
    // =========================================================================
    const repository = new aws.ecr.Repository(
      `${name}-ecr`,
      {
        name: cfg.serviceName,
        // Un tag publicado nunca puede sobrescribirse: el SHA identifica la imagen.
        imageTagMutability: 'IMMUTABLE',
        // Escaneo básico de vulnerabilidades (CVEs del SO base) en cada push.
        imageScanningConfiguration: { scanOnPush: true },
        encryptionConfigurations: [{ encryptionType: 'AES256' }],
        // Protege contra un borrado accidental con imágenes dentro.
        forceDelete: false,
        tags: { ...sharedTags, Name: cfg.serviceName },
      },
      parent,
    );

    new aws.ecr.LifecyclePolicy(
      `${name}-ecr-lifecycle`,
      { repository: repository.name, policy: ecrLifecyclePolicy(cfg.ecrMaxImages) },
      parent,
    );

    this.ecrRepositoryArn = repository.arn;
    this.ecrRepositoryUrl = repository.repositoryUrl;
    this.ecrRepositoryName = repository.name;

    // =========================================================================
    // Por entorno: permissions boundary + rol de despliegue con su política.
    // =========================================================================
    this.environments = {};
    for (const [environment, environmentUuid] of Object.entries(cfg.deployEnvironments)) {
      const naming: NamingConfig = { serviceName: cfg.serviceName, environment };
      const tags = { ...commonTags(naming), Name: environmentPrefix(naming) };
      const boundaryArn = permissionsBoundaryArn(naming, identity.accountId);
      const deployPolicyName = `${environmentPrefix(naming)}-deploy`;
      const deployPolicyArn = pulumi.interpolate`arn:aws:iam::${identity.accountId}:policy/${deployPolicyName}`;

      const boundary = new aws.iam.Policy(
        `${name}-${environment}-boundary`,
        {
          name: permissionsBoundaryName(naming),
          description: `Techo de permisos de los roles de ${environmentPrefix(naming)}`,
          policy: pulumi
            .all([identity.accountId, region, repository.arn])
            .apply(([accountId, reg, ecrRepositoryArn]) =>
              JSON.stringify(
                permissionsBoundaryPolicy({ naming, accountId, region: reg, ecrRepositoryArn }),
              ),
            ),
          tags,
        },
        parent,
      );

      const policy = new aws.iam.Policy(
        `${name}-${environment}-deploy-policy`,
        {
          name: deployPolicyName,
          description: `Permisos de despliegue de ${environmentPrefix(naming)} desde Bitbucket`,
          policy: pulumi
            .all([identity.accountId, region, repository.arn, boundaryArn, deployPolicyArn])
            .apply(([accountId, reg, ecrRepositoryArn, boundaryPolicyArn, ownArn]) =>
              JSON.stringify(
                deployPolicy({
                  naming,
                  accountId,
                  region: reg,
                  ecrRepositoryArn,
                  boundaryPolicyArn,
                  deployPolicyArn: ownArn,
                }),
              ),
            ),
          tags,
        },
        { ...parent, dependsOn: [boundary] },
      );

      const role = new aws.iam.Role(
        `${name}-${environment}-deploy-role`,
        {
          name: deployRoleName(environment),
          description: `Despliegue de ${environmentPrefix(naming)} desde Bitbucket Pipelines (OIDC)`,
          assumeRolePolicy: oidcProvider.arn.apply((oidcProviderArn) =>
            JSON.stringify(
              deployTrustPolicy({
                oidcProviderArn,
                oidcUrl,
                audience,
                repositoryUuid: cfg.bitbucketRepositoryUuid,
                environmentUuid,
              }),
            ),
          ),
          // Credenciales de 1 hora: suficiente para build + pulumi up.
          maxSessionDuration: 3600,
          tags: { ...tags, Name: deployRoleName(environment) },
        },
        parent,
      );

      new aws.iam.RolePolicyAttachment(
        `${name}-${environment}-deploy-attachment`,
        { role: role.name, policyArn: policy.arn },
        parent,
      );

      this.environments[environment] = {
        deployRoleArn: role.arn,
        boundaryPolicyArn: boundary.arn,
      };
    }

    this.registerOutputs({
      oidcProviderArn: this.oidcProviderArn,
      ecrRepositoryUrl: this.ecrRepositoryUrl,
    });
  }
}
