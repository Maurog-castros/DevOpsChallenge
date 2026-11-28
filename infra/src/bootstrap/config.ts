import * as pulumi from '@pulumi/pulumi';
import { z } from 'zod';

/**
 * Configuración del stack bootstrap (`hello-api-bootstrap/shared`).
 *
 * Este stack lo aplica un administrador UNA vez (y cuando cambian los entornos). Crea lo
 * que el pipeline necesita antes de poder desplegar: el proveedor OIDC de Bitbucket, los
 * roles de despliegue por entorno, los permissions boundaries y el repositorio ECR.
 */

const BITBUCKET_UUID = /^\{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}$/;
const UUID_MESSAGE = 'debe ser un UUID de Bitbucket con llaves: {xxxxxxxx-xxxx-...}';

const bootstrapSchema = z.object({
  serviceName: z
    .string()
    .regex(/^[a-z][a-z0-9-]{1,14}[a-z0-9]$/, 'debe tener de 3 a 16 caracteres')
    .default('hello-api'),

  // Datos de Bitbucket: Repository settings → Pipelines → OpenID Connect.
  bitbucketWorkspace: z
    .string({ error: 'es obligatorio (slug del workspace de Bitbucket)' })
    .regex(/^[a-z0-9][a-z0-9_-]*$/, 'debe ser el slug del workspace'),
  bitbucketWorkspaceUuid: z.string({ error: 'es obligatorio' }).regex(BITBUCKET_UUID, UUID_MESSAGE),
  bitbucketRepositoryUuid: z
    .string({ error: 'es obligatorio' })
    .regex(BITBUCKET_UUID, UUID_MESSAGE),

  // Entorno de la infraestructura (nombre del stack de la app) → UUID del deployment
  // environment de Bitbucket (Repository settings → Pipelines → Deployments). Cada rol de
  // despliegue solo puede asumirse desde los pasos de SU deployment environment.
  deployEnvironments: z
    .record(
      z.string().regex(/^[a-z][a-z0-9]{1,9}$/, 'nombre de stack inválido'),
      z.string().regex(BITBUCKET_UUID, UUID_MESSAGE),
      {
        error:
          'es obligatorio: mapa <stack> → UUID del deployment environment de Bitbucket ' +
          '(Repository settings → Pipelines → Deployments)',
      },
    )
    .refine((envs) => Object.keys(envs).length > 0, 'debe definir al menos un entorno'),

  // [EXTRA] Imágenes con tag que se conservan en ECR (las más antiguas se eliminan).
  ecrMaxImages: z.coerce.number().int().min(1).max(1000).default(30),
});

export type BootstrapConfig = Readonly<z.infer<typeof bootstrapSchema>>;

export class BootstrapConfigError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Configuración del stack bootstrap inválida:\n  - ${issues.join('\n  - ')}`);
    this.name = 'BootstrapConfigError';
  }
}

export function parseBootstrapConfig(raw: Record<string, unknown>): BootstrapConfig {
  const result = bootstrapSchema.safeParse(raw);
  if (!result.success) {
    throw new BootstrapConfigError(
      result.error.issues.map((issue) => `${issue.path.join('.') || '(raíz)'}: ${issue.message}`),
    );
  }
  return Object.freeze(result.data);
}

export function loadBootstrapConfig(): BootstrapConfig {
  const config = new pulumi.Config();
  return parseBootstrapConfig({
    serviceName: config.get('serviceName'),
    bitbucketWorkspace: config.get('bitbucketWorkspace'),
    bitbucketWorkspaceUuid: config.get('bitbucketWorkspaceUuid'),
    bitbucketRepositoryUuid: config.get('bitbucketRepositoryUuid'),
    deployEnvironments: config.getObject('deployEnvironments'),
    ecrMaxImages: config.get('ecrMaxImages'),
  });
}

/** URL del proveedor de identidad OIDC de Bitbucket Pipelines para el workspace. */
export function bitbucketOidcUrl(workspace: string): string {
  return `https://api.bitbucket.org/2.0/workspaces/${workspace}/pipelines-config/identity/oidc`;
}

/** Audiencia (`aud`) de los tokens OIDC: el UUID del workspace sin llaves. */
export function bitbucketOidcAudience(workspaceUuid: string): string {
  return `ari:cloud:bitbucket::workspace/${workspaceUuid.replace(/[{}]/g, '')}`;
}
