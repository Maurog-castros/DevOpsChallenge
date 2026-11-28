import { describe, expect, it } from 'vitest';

import {
  deployPolicy,
  deployTrustPolicy,
  ecrLifecyclePolicy,
  environmentPrefix,
  permissionsBoundaryPolicy,
} from '../../src/bootstrap/policies.js';
import type { PolicyStatement } from '../../src/iam.js';
import { PROD_ENV_UUID, REPO_UUID, STAGING_ENV_UUID } from './config.test.js';

const ACCOUNT = '123456789012';
const REGION = 'us-east-1';
const REPO_ARN = `arn:aws:ecr:${REGION}:${ACCOUNT}:repository/hello-api`;
const OIDC_URL =
  'https://api.bitbucket.org/2.0/workspaces/maurocastro/pipelines-config/identity/oidc';
const OIDC_HOST = OIDC_URL.replace('https://', '');
const AUDIENCE = 'ari:cloud:bitbucket::workspace/e9fa3e72-a368-4ee5-8044-bdab394a1b07';

const naming = (environment: string) => ({ serviceName: 'hello-api', environment });
const boundaryArn = (env: string) =>
  `arn:aws:iam::${ACCOUNT}:policy/hello-api-${env}-permissions-boundary`;

const policyFor = (env: string) =>
  deployPolicy({
    naming: naming(env),
    accountId: ACCOUNT,
    region: REGION,
    ecrRepositoryArn: REPO_ARN,
    boundaryPolicyArn: boundaryArn(env),
    deployPolicyArn: `arn:aws:iam::${ACCOUNT}:policy/hello-api-${env}-deploy`,
  });

const asArray = (value: string | string[] | undefined) =>
  value === undefined ? [] : Array.isArray(value) ? value : [value];

const bySid = (statements: PolicyStatement[], sid: string) => {
  const statement = statements.find((s) => s.Sid === sid);
  if (!statement) throw new Error(`No existe la sentencia ${sid}`);
  return statement;
};

const trustFor = (environmentUuid: string) =>
  deployTrustPolicy({
    oidcProviderArn: `arn:aws:iam::${ACCOUNT}:oidc-provider/${OIDC_HOST}`,
    oidcUrl: OIDC_URL,
    audience: AUDIENCE,
    repositoryUuid: REPO_UUID,
    environmentUuid,
  });

describe('deployTrustPolicy', () => {
  it('solo acepta tokens OIDC de Bitbucket para el workspace (aud) y el entorno (sub)', () => {
    expect(trustFor(STAGING_ENV_UUID).Statement).toEqual([
      {
        Sid: 'BitbucketPipelinesDeployment',
        Effect: 'Allow',
        Principal: { Federated: `arn:aws:iam::${ACCOUNT}:oidc-provider/${OIDC_HOST}` },
        Action: 'sts:AssumeRoleWithWebIdentity',
        Condition: {
          StringEquals: { [`${OIDC_HOST}:aud`]: AUDIENCE },
          StringLike: { [`${OIDC_HOST}:sub`]: `${REPO_UUID}:${STAGING_ENV_UUID}:*` },
        },
      },
    ]);
  });

  it('staging y prod tienen condiciones sub distintas (un entorno no asume el otro)', () => {
    const sub = (uuid: string) =>
      trustFor(uuid).Statement[0]?.Condition?.StringLike?.[`${OIDC_HOST}:sub`];
    expect(sub(STAGING_ENV_UUID)).not.toBe(sub(PROD_ENV_UUID));
    // Un paso sin deployment environment (PR, rama) tiene sub = {repo}:{step}: no coincide.
    expect(sub(PROD_ENV_UUID)).not.toBe(`${REPO_UUID}:*`);
  });

  describe('evaluación de la condición sub con la semántica de StringLike de IAM', () => {
    /** StringLike de IAM: `*` = cualquier secuencia, `?` = un carácter; resto literal. */
    const stringLike = (pattern: string, value: string) =>
      new RegExp(
        `^${pattern
          .split('')
          .map((c) => (c === '*' ? '.*' : c === '?' ? '.' : c.replace(/[.+^${}()|[\]\\]/g, '\\$&')))
          .join('')}$`,
      ).test(value);
    const patternFor = (uuid: string) =>
      trustFor(uuid).Statement[0]?.Condition?.StringLike?.[`${OIDC_HOST}:sub`] as string;
    const STEP = '{163356e7-1502-44d6-a497-37dff5f65e60}';

    // `sub` real emitido por Bitbucket Pipelines en un paso `deployment: staging`.
    const realStagingSub = `${REPO_UUID}:${STAGING_ENV_UUID}:${STEP}`;

    it('acepta el sub real de un paso de deploy a staging', () => {
      expect(stringLike(patternFor(STAGING_ENV_UUID), realStagingSub)).toBe(true);
    });

    it('el rol de prod rechaza el token de un paso de staging', () => {
      expect(stringLike(patternFor(PROD_ENV_UUID), realStagingSub)).toBe(false);
    });

    it('rechaza pasos sin deployment environment (CI de ramas y PRs)', () => {
      expect(stringLike(patternFor(STAGING_ENV_UUID), `${REPO_UUID}:${STEP}`)).toBe(false);
    });

    it('rechaza otro repositorio con el mismo environment', () => {
      const otherRepo = '{00000000-0000-4000-8000-000000000000}';
      expect(
        stringLike(patternFor(STAGING_ENV_UUID), `${otherRepo}:${STAGING_ENV_UUID}:${STEP}`),
      ).toBe(false);
    });

    it('rechaza el formato sin separador (error detectado en el primer deploy)', () => {
      expect(
        stringLike(patternFor(STAGING_ENV_UUID), `${REPO_UUID}${STAGING_ENV_UUID}:${STEP}`),
      ).toBe(false);
    });
  });
});

describe('deployPolicy', () => {
  const statements = policyFor('staging').Statement;
  const allows = statements.filter((s) => s.Effect === 'Allow');

  it('ninguna acción permitida es un comodín total ("*", "servicio:*")', () => {
    for (const statement of allows) {
      for (const action of asArray(statement.Action)) {
        expect(action).not.toBe('*');
        expect(action, statement.Sid).not.toMatch(/:\*$/);
        // Solo se admiten comodines de solo lectura (Describe*, List*).
        if (action.includes('*')) expect(action).toMatch(/:(Describe|List)\*$/);
      }
    }
  });

  it('Resource "*" solo donde AWS no admite permisos por recurso, y acotado a la región', () => {
    const withWildcard = allows.filter((s) => asArray(s.Resource).includes('*'));
    expect(withWildcard.map((s) => s.Sid).sort()).toEqual([
      'EcrAuthToken',
      'ManageEcsTaskDefinitions',
      'ManageNetwork',
      'ReadOnlyDiscovery',
    ]);
    for (const statement of withWildcard) {
      if (statement.Sid === 'EcrAuthToken') continue; // solo emite un token de login
      expect(statement.Condition).toEqual({
        StringEquals: { 'aws:RequestedRegion': REGION },
      });
    }
  });

  it('no permite lanzar instancias EC2 ni adjuntar políticas gestionadas', () => {
    const allowed = allows.flatMap((s) => asArray(s.Action));
    expect(allowed).not.toContain('ec2:RunInstances');
    expect(allowed).not.toContain('iam:AttachRolePolicy');
    expect(JSON.stringify(statements)).not.toMatch(/AdministratorAccess/);
  });

  it('incluye las lecturas que AWS invoca internamente al crear el ALB', () => {
    // CreateLoadBalancer valida los security groups con ec2:GetSecurityGroupsForVpc,
    // que no está cubierta por ec2:Describe* (detectado en el primer despliegue real).
    expect(bySid(statements, 'ReadOnlyDiscovery').Action).toContain('ec2:GetSecurityGroupsForVpc');
  });

  it('solo publica imágenes en el repositorio ECR de la aplicación', () => {
    expect(bySid(statements, 'EcrPushAppImage').Resource).toBe(REPO_ARN);
  });

  it('IAM: solo gestiona roles con el prefijo del entorno', () => {
    for (const sid of [
      'ManageEnvironmentRoles',
      'CreateRolesOnlyWithBoundary',
      'PassRolesOnlyToEcsAndFlowLogs',
    ]) {
      expect(bySid(statements, sid).Resource).toBe(
        `arn:aws:iam::${ACCOUNT}:role/hello-api-staging-*`,
      );
    }
  });

  it('[EXTRA] crear un rol exige el permissions boundary del entorno', () => {
    expect(bySid(statements, 'CreateRolesOnlyWithBoundary')).toMatchObject({
      Action: ['iam:CreateRole', 'iam:PutRolePermissionsBoundary'],
      Condition: { StringEquals: { 'iam:PermissionsBoundary': boundaryArn('staging') } },
    });
  });

  it('solo puede pasar roles a ECS y a VPC Flow Logs', () => {
    expect(bySid(statements, 'PassRolesOnlyToEcsAndFlowLogs').Condition).toEqual({
      StringEquals: {
        'iam:PassedToService': ['ecs-tasks.amazonaws.com', 'vpc-flow-logs.amazonaws.com'],
      },
    });
  });

  it('[EXTRA] incluye las denegaciones explícitas contra escalada de privilegios', () => {
    const denies = statements.filter((s) => s.Effect === 'Deny');
    expect(denies.map((s) => s.Sid)).toEqual([
      'DenyBoundaryRemoval',
      'DenyPolicyTampering',
      'DenyLongLivedIdentities',
      'DenyManagedPolicyAttachment',
      'DenyOtherRegions',
    ]);
    expect(bySid(statements, 'DenyPolicyTampering').Resource).toEqual([
      boundaryArn('staging'),
      `arn:aws:iam::${ACCOUNT}:policy/hello-api-staging-deploy`,
    ]);
    expect(bySid(statements, 'DenyOtherRegions')).toMatchObject({
      NotAction: ['iam:*', 'sts:*'],
      Condition: { StringNotEquals: { 'aws:RequestedRegion': REGION } },
    });
  });

  it('la política de staging no referencia ningún recurso de prod', () => {
    expect(JSON.stringify(policyFor('staging'))).not.toContain('hello-api-prod');
    expect(JSON.stringify(policyFor('prod'))).not.toContain('hello-api-staging');
  });

  it('cabe en el límite de 6144 caracteres de una política gestionada de IAM', () => {
    expect(JSON.stringify(policyFor('staging')).length).toBeLessThan(6144);
  });
});

describe('permissionsBoundaryPolicy', () => {
  const boundary = permissionsBoundaryPolicy({
    naming: naming('staging'),
    accountId: ACCOUNT,
    region: REGION,
    ecrRepositoryArn: REPO_ARN,
  });

  it('solo permite descargar la imagen de la app y escribir logs del entorno', () => {
    const actions = boundary.Statement.flatMap((s) => asArray(s.Action));
    for (const action of actions) expect(action).toMatch(/^(ecr|logs):[A-Za-z]+$/);
    expect(boundary.Statement.every((s) => s.Effect === 'Allow')).toBe(true);
  });

  it('los logs se limitan a los log groups del entorno (app y Flow Logs)', () => {
    const logs = boundary.Statement.find((s) => s.Sid === 'WriteEnvironmentLogs');
    expect(logs?.Resource).toEqual([
      `arn:aws:logs:${REGION}:${ACCOUNT}:log-group:/ecs/hello-api-staging`,
      `arn:aws:logs:${REGION}:${ACCOUNT}:log-group:/ecs/hello-api-staging:*`,
      `arn:aws:logs:${REGION}:${ACCOUNT}:log-group:/vpc/hello-api-staging-*`,
      `arn:aws:logs:${REGION}:${ACCOUNT}:log-group:/vpc/hello-api-staging-*:*`,
    ]);
  });
});

describe('ecrLifecyclePolicy', () => {
  it('expira imágenes sin tag tras 1 día y conserva las últimas N', () => {
    const { rules } = JSON.parse(ecrLifecyclePolicy(30)) as {
      rules: { rulePriority: number; selection: Record<string, unknown> }[];
    };
    expect(rules.map((r) => [r.rulePriority, r.selection])).toEqual([
      [
        1,
        { tagStatus: 'untagged', countType: 'sinceImagePushed', countUnit: 'days', countNumber: 1 },
      ],
      [2, { tagStatus: 'any', countType: 'imageCountMoreThan', countNumber: 30 }],
    ]);
  });
});

describe('environmentPrefix', () => {
  it('es <servicio>-<entorno>', () => {
    expect(environmentPrefix(naming('prod'))).toBe('hello-api-prod');
  });
});
