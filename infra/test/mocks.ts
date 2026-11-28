import * as pulumi from '@pulumi/pulumi';

import { parseInfraConfig, type InfraConfig, type RawConfig } from '../src/config.js';

/**
 * Mocks del motor de Pulumi para tests unitarios.
 *
 * Ningún recurso se crea en AWS y no se necesitan credenciales: cada recurso declarado
 * se registra en `resources` con sus inputs ya resueltos, y los tests verifican sobre
 * esa lista las propiedades de seguridad (rutas, IPs públicas, reglas de red, etc.).
 */

export const MOCK_ACCOUNT_ID = '123456789012';
export const MOCK_REGION = 'us-east-1';
export const MOCK_ORGANIZATION = 'test-org';
export const MOCK_AZS = ['us-east-1a', 'us-east-1b', 'us-east-1c'];

/** Outputs simulados del stack bootstrap (repositorio ECR compartido). */
export const BOOTSTRAP_OUTPUTS = {
  ecrRepositoryUrl: `${MOCK_ACCOUNT_ID}.dkr.ecr.${MOCK_REGION}.amazonaws.com/hello-api`,
  ecrRepositoryArn: `arn:aws:ecr:${MOCK_REGION}:${MOCK_ACCOUNT_ID}:repository/hello-api`,
};

export interface MockResource {
  type: string;
  name: string;
  inputs: Record<string, unknown>;
}

export async function setupMocks(stack = 'staging'): Promise<MockResource[]> {
  const resources: MockResource[] = [];

  await pulumi.runtime.setMocks(
    {
      newResource: (args) => {
        const inputs = args.inputs as Record<string, unknown>;
        resources.push({ type: args.type, name: args.name, inputs });
        // StackReference al stack bootstrap: devuelve sus outputs simulados.
        if (args.type === 'pulumi:pulumi:StackReference') {
          return { id: args.name, state: { outputs: BOOTSTRAP_OUTPUTS } };
        }
        return {
          id: `${args.name}-id`,
          state: { ...inputs, arn: `arn:aws:mock:${MOCK_REGION}:${MOCK_ACCOUNT_ID}:${args.name}` },
        };
      },
      call: (args) => {
        switch (args.token) {
          case 'aws:index/getAvailabilityZones:getAvailabilityZones':
            return { names: MOCK_AZS, zoneIds: MOCK_AZS.map((_, i) => `use1-az${i + 1}`) };
          case 'aws:index/getRegion:getRegion':
            return { region: MOCK_REGION, name: MOCK_REGION, id: MOCK_REGION };
          case 'aws:index/getCallerIdentity:getCallerIdentity':
            return {
              accountId: MOCK_ACCOUNT_ID,
              arn: `arn:aws:iam::${MOCK_ACCOUNT_ID}:user/test`,
              userId: 'AIDTEST',
            };
          default:
            return args.inputs as Record<string, unknown>;
        }
      },
    },
    'hello-api',
    stack,
    false,
    MOCK_ORGANIZATION,
  );

  return resources;
}

/** Configuración válida de prueba, con overrides opcionales. */
export function testConfig(overrides: RawConfig = {}): InfraConfig {
  return parseInfraConfig({
    environment: 'staging',
    serviceName: 'hello-api',
    imageTag: 'abc1234',
    ...overrides,
  });
}

/** Convierte un Output de Pulumi en una promesa (para usar con await en los tests). */
export function promiseOf<T>(output: pulumi.Output<T>): Promise<T> {
  return new Promise((resolve) => output.apply(resolve));
}

/**
 * Espera a que el programa termine de declarar recursos: los recursos que dependen de
 * Outputs se registran de forma asíncrona, así que se espera hasta que la lista deje de
 * crecer durante varios ciclos del event loop.
 */
export async function settle(resources: MockResource[]): Promise<void> {
  let stableTicks = 0;
  let lastCount = -1;
  while (stableTicks < 10) {
    await new Promise((resolve) => setImmediate(resolve));
    if (resources.length === lastCount) {
      stableTicks += 1;
    } else {
      stableTicks = 0;
      lastCount = resources.length;
    }
  }
}

export function byType(resources: MockResource[], type: string): MockResource[] {
  return resources.filter((r) => r.type === type);
}
