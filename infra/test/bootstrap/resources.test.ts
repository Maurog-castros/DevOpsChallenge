import { describe, expect, it } from 'vitest';

import { parseBootstrapConfig } from '../../src/bootstrap/config.js';
import { Bootstrap, deployRoleName } from '../../src/bootstrap/resources.js';
import type { PolicyDocument } from '../../src/iam.js';
import { byType, MOCK_ACCOUNT_ID, promiseOf, settle, setupMocks } from '../mocks.js';
import { PROD_ENV_UUID, REPO_UUID, STAGING_ENV_UUID, VALID_BOOTSTRAP } from './config.test.js';

const OIDC_HOST = 'api.bitbucket.org/2.0/workspaces/maurocastro/pipelines-config/identity/oidc';

async function buildBootstrap() {
  const resources = await setupMocks('shared');
  const bootstrap = new Bootstrap('boot', parseBootstrapConfig(VALID_BOOTSTRAP));
  await promiseOf(bootstrap.environments.prod?.deployRoleArn ?? bootstrap.ecrRepositoryArn);
  await settle(resources);
  return { bootstrap, resources };
}

const parse = (value: unknown) => JSON.parse(value as string) as PolicyDocument;

describe('Bootstrap', () => {
  it('registra el proveedor OIDC de Bitbucket con la audiencia del workspace', async () => {
    const { resources } = await buildBootstrap();
    const [provider] = byType(resources, 'aws:iam/openIdConnectProvider:OpenIdConnectProvider');
    expect(provider?.inputs).toMatchObject({
      url: `https://${OIDC_HOST}`,
      clientIdLists: ['ari:cloud:bitbucket::workspace/e9fa3e72-a368-4ee5-8044-bdab394a1b07'],
    });
    expect(provider?.inputs.thumbprintLists).toBeUndefined();
  });

  it('crea el ECR con tags inmutables, escaneo al subir y cifrado', async () => {
    const { resources } = await buildBootstrap();
    const [repo] = byType(resources, 'aws:ecr/repository:Repository');
    expect(repo?.inputs).toMatchObject({
      name: 'hello-api',
      imageTagMutability: 'IMMUTABLE',
      imageScanningConfiguration: { scanOnPush: true },
      encryptionConfigurations: [{ encryptionType: 'AES256' }],
      forceDelete: false,
    });
    const [lifecycle] = byType(resources, 'aws:ecr/lifecyclePolicy:LifecyclePolicy');
    expect(lifecycle?.inputs.repository).toBe('hello-api');
  });

  it('crea un rol de despliegue por entorno', async () => {
    const { bootstrap, resources } = await buildBootstrap();
    const names = byType(resources, 'aws:iam/role:Role').map((r) => r.inputs.name);
    expect(names).toEqual([deployRoleName('staging'), deployRoleName('prod')]);
    expect(Object.keys(bootstrap.environments)).toEqual(['staging', 'prod']);
    expect(deployRoleName('prod')).toBe('BitbucketDeployRole-prod');
  });

  it('cada rol solo lo asume el deployment environment de Bitbucket de su entorno', async () => {
    const { resources } = await buildBootstrap();
    const subs = byType(resources, 'aws:iam/role:Role').map(
      (role) =>
        parse(role.inputs.assumeRolePolicy).Statement[0]?.Condition?.StringLike?.[
          `${OIDC_HOST}:sub`
        ],
    );
    expect(subs).toEqual([`${REPO_UUID}:${STAGING_ENV_UUID}:*`, `${REPO_UUID}:${PROD_ENV_UUID}:*`]);
  });

  it('crea el permissions boundary y la política de despliegue de cada entorno', async () => {
    const { resources } = await buildBootstrap();
    const policies = byType(resources, 'aws:iam/policy:Policy').map((p) => p.inputs.name);
    expect(policies).toEqual(
      expect.arrayContaining([
        'hello-api-staging-permissions-boundary',
        'hello-api-staging-deploy',
        'hello-api-prod-permissions-boundary',
        'hello-api-prod-deploy',
      ]),
    );
  });

  it('la política de despliegue exige el boundary de SU entorno al crear roles', async () => {
    const { resources } = await buildBootstrap();
    const deploy = byType(resources, 'aws:iam/policy:Policy').find(
      (p) => p.inputs.name === 'hello-api-prod-deploy',
    );
    const create = parse(deploy?.inputs.policy).Statement.find(
      (s) => s.Sid === 'CreateRolesOnlyWithBoundary',
    );
    expect(create?.Condition).toEqual({
      StringEquals: {
        'iam:PermissionsBoundary': `arn:aws:iam::${MOCK_ACCOUNT_ID}:policy/hello-api-prod-permissions-boundary`,
      },
    });
  });

  it('adjunta a cada rol únicamente su política de despliegue', async () => {
    const { resources } = await buildBootstrap();
    const attachments = byType(resources, 'aws:iam/rolePolicyAttachment:RolePolicyAttachment');
    expect(attachments.map((a) => [a.inputs.role, a.inputs.policyArn])).toEqual([
      ['BitbucketDeployRole-staging', expect.stringMatching(/staging-deploy-policy$/) as string],
      ['BitbucketDeployRole-prod', expect.stringMatching(/prod-deploy-policy$/) as string],
    ]);
    expect(JSON.stringify(resources)).not.toMatch(/AdministratorAccess/);
  });

  it('expone el repositorio ECR para los stacks de la aplicación', async () => {
    const { bootstrap } = await buildBootstrap();
    expect(await promiseOf(bootstrap.ecrRepositoryName)).toBe('hello-api');
    expect(await promiseOf(bootstrap.ecrRepositoryArn)).toMatch(/boot-ecr$/);
  });
});
