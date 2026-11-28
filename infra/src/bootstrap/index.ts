/**
 * Programa Pulumi del stack bootstrap (`hello-api-bootstrap/shared`).
 *
 * Lo aplica un administrador una sola vez, antes del primer despliegue:
 *   cd infra && npm run build
 *   pulumi up --cwd bootstrap --stack shared
 */
import * as pulumi from '@pulumi/pulumi';

import { loadBootstrapConfig } from './config.js';
import { Bootstrap } from './resources.js';

const config = loadBootstrapConfig();
const bootstrap = new Bootstrap(`${config.serviceName}-bootstrap`, config);

// Leídos por los stacks de la aplicación (StackReference).
export const ecrRepositoryUrl = bootstrap.ecrRepositoryUrl;
export const ecrRepositoryArn = bootstrap.ecrRepositoryArn;
export const ecrRepositoryName = bootstrap.ecrRepositoryName;

// Para configurar Bitbucket Pipelines (variable AWS_ROLE_ARN de cada deployment).
export const oidcProviderArn = bootstrap.oidcProviderArn;
export const deployRoleArns = pulumi.all(
  Object.fromEntries(
    Object.entries(bootstrap.environments).map(([env, access]) => [env, access.deployRoleArn]),
  ),
);
export const permissionsBoundaryArns = pulumi.all(
  Object.fromEntries(
    Object.entries(bootstrap.environments).map(([env, access]) => [env, access.boundaryPolicyArn]),
  ),
);
