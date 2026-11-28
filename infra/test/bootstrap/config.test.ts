import * as pulumi from '@pulumi/pulumi';
import { afterEach, describe, expect, it } from 'vitest';

import {
  bitbucketOidcAudience,
  bitbucketOidcUrl,
  BootstrapConfigError,
  loadBootstrapConfig,
  parseBootstrapConfig,
} from '../../src/bootstrap/config.js';
import { setupMocks } from '../mocks.js';

export const WORKSPACE_UUID = '{e9fa3e72-a368-4ee5-8044-bdab394a1b07}';
export const REPO_UUID = '{c5191209-1daa-4aba-bb43-e8e588354d03}';
export const STAGING_ENV_UUID = '{11111111-1111-4111-8111-111111111111}';
export const PROD_ENV_UUID = '{22222222-2222-4222-8222-222222222222}';

export const VALID_BOOTSTRAP = {
  bitbucketWorkspace: 'maurocastro',
  bitbucketWorkspaceUuid: WORKSPACE_UUID,
  bitbucketRepositoryUuid: REPO_UUID,
  deployEnvironments: { staging: STAGING_ENV_UUID, prod: PROD_ENV_UUID },
};

function issuesOf(raw: Record<string, unknown>): string[] {
  try {
    parseBootstrapConfig(raw);
  } catch (error) {
    if (error instanceof BootstrapConfigError) return error.issues;
    throw error;
  }
  throw new Error('se esperaba BootstrapConfigError');
}

describe('parseBootstrapConfig', () => {
  it('acepta la configuración mínima y aplica valores por defecto', () => {
    expect(parseBootstrapConfig(VALID_BOOTSTRAP)).toEqual({
      ...VALID_BOOTSTRAP,
      serviceName: 'hello-api',
      ecrMaxImages: 30,
    });
  });

  it('devuelve un objeto inmutable', () => {
    expect(Object.isFrozen(parseBootstrapConfig(VALID_BOOTSTRAP))).toBe(true);
  });

  it('explica dónde obtener los deployment environments si faltan', () => {
    const withoutEnvironments: Record<string, unknown> = { ...VALID_BOOTSTRAP };
    delete withoutEnvironments.deployEnvironments;
    expect(issuesOf(withoutEnvironments)[0]).toMatch(
      /^deployEnvironments: es obligatorio.*Pipelines → Deployments/,
    );
  });

  it('exige al menos un entorno', () => {
    expect(issuesOf({ ...VALID_BOOTSTRAP, deployEnvironments: {} })).toEqual([
      'deployEnvironments: debe definir al menos un entorno',
    ]);
  });

  it.each([
    ['e9fa3e72-a368-4ee5-8044-bdab394a1b07', 'sin llaves'],
    ['{E9FA3E72-A368-4EE5-8044-BDAB394A1B07}', 'en mayúsculas'],
    ['{no-es-uuid}', 'mal formado'],
  ])('rechaza el UUID %s (%s)', (uuid) => {
    expect(issuesOf({ ...VALID_BOOTSTRAP, bitbucketRepositoryUuid: uuid })[0]).toMatch(
      /^bitbucketRepositoryUuid: debe ser un UUID de Bitbucket/,
    );
  });

  it('rechaza nombres de entorno y UUIDs de environment inválidos', () => {
    const issues = issuesOf({
      ...VALID_BOOTSTRAP,
      deployEnvironments: { Staging: STAGING_ENV_UUID, prod: 'x' },
    });
    expect(issues).toHaveLength(2);
  });

  it('exige el workspace y su UUID', () => {
    const issues = issuesOf({ deployEnvironments: VALID_BOOTSTRAP.deployEnvironments });
    expect(issues).toEqual(
      expect.arrayContaining([
        'bitbucketWorkspace: es obligatorio (slug del workspace de Bitbucket)',
        'bitbucketWorkspaceUuid: es obligatorio',
        'bitbucketRepositoryUuid: es obligatorio',
      ]),
    );
    expect(new BootstrapConfigError(issues).message).toContain('stack bootstrap inválida');
  });

  it('rechaza ecrMaxImages fuera de rango', () => {
    expect(issuesOf({ ...VALID_BOOTSTRAP, ecrMaxImages: '0' })[0]).toMatch(/^ecrMaxImages:/);
  });
});

describe('datos OIDC de Bitbucket', () => {
  it('construye la URL del proveedor de identidad del workspace', () => {
    expect(bitbucketOidcUrl('maurocastro')).toBe(
      'https://api.bitbucket.org/2.0/workspaces/maurocastro/pipelines-config/identity/oidc',
    );
  });

  it('construye la audiencia sin las llaves del UUID', () => {
    expect(bitbucketOidcAudience(WORKSPACE_UUID)).toBe(
      'ari:cloud:bitbucket::workspace/e9fa3e72-a368-4ee5-8044-bdab394a1b07',
    );
  });
});

describe('loadBootstrapConfig', () => {
  afterEach(() => {
    pulumi.runtime.setAllConfig({});
  });

  it('lee la configuración del stack, incluido el mapa de entornos', async () => {
    await setupMocks('shared');
    pulumi.runtime.setAllConfig({
      'hello-api:bitbucketWorkspace': 'maurocastro',
      'hello-api:bitbucketWorkspaceUuid': WORKSPACE_UUID,
      'hello-api:bitbucketRepositoryUuid': REPO_UUID,
      'hello-api:deployEnvironments': JSON.stringify({ staging: STAGING_ENV_UUID }),
      'hello-api:ecrMaxImages': '10',
    });
    expect(loadBootstrapConfig()).toMatchObject({
      bitbucketWorkspace: 'maurocastro',
      deployEnvironments: { staging: STAGING_ENV_UUID },
      ecrMaxImages: 10,
    });
  });
});
