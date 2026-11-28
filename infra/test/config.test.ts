import * as pulumi from '@pulumi/pulumi';
import { afterEach, describe, expect, it } from 'vitest';

import {
  commonTags,
  FARGATE_CPU_MEMORY,
  InfraConfigError,
  loadInfraConfig,
  parseInfraConfig,
  resourceName,
  type RawConfig,
} from '../src/config.js';

const VALID: RawConfig = {
  environment: 'staging',
  serviceName: 'hello-api',
  imageTag: 'abc1234',
};

/** Devuelve los mensajes de error de una configuración inválida. */
function issuesOf(raw: RawConfig): string[] {
  try {
    parseInfraConfig(raw);
  } catch (error) {
    if (error instanceof InfraConfigError) return error.issues;
    throw error;
  }
  throw new Error('se esperaba InfraConfigError');
}

describe('parseInfraConfig', () => {
  it('aplica valores por defecto seguros cuando solo se definen los obligatorios', () => {
    expect(parseInfraConfig(VALID)).toEqual({
      environment: 'staging',
      serviceName: 'hello-api',
      imageTag: 'abc1234',
      containerPort: 3000,
      cpu: 256,
      memory: 512,
      desiredCount: 1,
      logRetentionDays: 14,
      vpcCidr: '10.0.0.0/16',
      natGateways: 'single',
      useFargateSpot: false,
      albDeletionProtection: false,
    });
  });

  it.each([
    ['true', true],
    ['false', false],
  ])('interpreta el booleano "%s" correctamente', (value, expected) => {
    const cfg = parseInfraConfig({
      ...VALID,
      useFargateSpot: value,
      albDeletionProtection: value,
    });
    expect(cfg.useFargateSpot).toBe(expected);
    expect(cfg.albDeletionProtection).toBe(expected);
  });

  it.each(['yes', '1', 'TRUE', ''])('rechaza el booleano ambiguo %j', (value) => {
    expect(issuesOf({ ...VALID, useFargateSpot: value })).toEqual([
      'useFargateSpot: debe ser "true" o "false"',
    ]);
  });

  it('acepta un bootstrapStack con formato <org>/<proyecto>/<stack>', () => {
    expect(
      parseInfraConfig({ ...VALID, bootstrapStack: 'mi-org/hello-api-bootstrap/shared' })
        .bootstrapStack,
    ).toBe('mi-org/hello-api-bootstrap/shared');
  });

  it.each(['shared', 'org/shared', 'org/proj/stack/extra'])(
    'rechaza bootstrapStack %j',
    (bootstrapStack) => {
      expect(issuesOf({ ...VALID, bootstrapStack })[0]).toMatch(/^bootstrapStack:/);
    },
  );

  it('convierte los valores numéricos que Pulumi entrega como strings', () => {
    const cfg = parseInfraConfig({
      ...VALID,
      containerPort: '8080',
      cpu: '512',
      memory: '2048',
      desiredCount: '3',
      logRetentionDays: '90',
    });
    expect(cfg).toMatchObject({
      containerPort: 8080,
      cpu: 512,
      memory: 2048,
      desiredCount: 3,
      logRetentionDays: 90,
    });
  });

  it('devuelve un objeto inmutable', () => {
    expect(Object.isFrozen(parseInfraConfig(VALID))).toBe(true);
  });

  it('exige imageTag y explica de dónde viene', () => {
    expect(issuesOf({ environment: 'staging', serviceName: 'hello-api' })).toEqual([
      'imageTag: es obligatorio (el pipeline lo define con el SHA del commit)',
    ]);
  });

  it('rechaza el tag "latest" (el repositorio ECR usa tags inmutables)', () => {
    expect(issuesOf({ ...VALID, imageTag: 'latest' })[0]).toMatch(/no se permite "latest"/);
  });

  it.each(['-abc', 'con espacio', 'a'.repeat(129), 'tag/con/barras'])(
    'rechaza el tag de Docker inválido %j',
    (imageTag) => {
      expect(issuesOf({ ...VALID, imageTag })[0]).toMatch(/^imageTag:/);
    },
  );

  it.each(['Hello', 'ab', 'a'.repeat(17), 'hello_api', 'hello-', '1hello'])(
    'rechaza serviceName inválido %j',
    (serviceName) => {
      expect(issuesOf({ ...VALID, serviceName })[0]).toMatch(/^serviceName:/);
    },
  );

  it.each(['Staging', 'x', 'environment-too-long', 'pre-prod'])(
    'rechaza nombres de stack inválidos %j',
    (environment) => {
      expect(issuesOf({ ...VALID, environment })[0]).toMatch(/^environment:/);
    },
  );

  it.each(['80', '1023', '65536', '3000.5', 'abc'])('rechaza containerPort %j', (port) => {
    expect(issuesOf({ ...VALID, containerPort: port })[0]).toMatch(/^containerPort:/);
  });

  it('rechaza una CPU que Fargate no ofrece', () => {
    expect(issuesOf({ ...VALID, cpu: '300' })).toEqual([
      'cpu: debe ser 256, 512, 1024, 2048 o 4096',
    ]);
  });

  it('rechaza combinaciones CPU/memoria que Fargate no admite', () => {
    expect(issuesOf({ ...VALID, cpu: '256', memory: '4096' })).toEqual([
      'memory: con cpu=256 Fargate admite memory en: 512, 1024, 2048',
    ]);
  });

  it('acepta todas las combinaciones CPU/memoria oficiales de Fargate', () => {
    for (const [cpu, memories] of Object.entries(FARGATE_CPU_MEMORY)) {
      for (const memory of memories) {
        expect(() => parseInfraConfig({ ...VALID, cpu, memory: String(memory) })).not.toThrow();
      }
    }
  });

  it('rechaza retenciones que CloudWatch no admite', () => {
    expect(issuesOf({ ...VALID, logRetentionDays: '10' })[0]).toMatch(/^logRetentionDays:/);
  });

  it.each(['0', '11'])('rechaza desiredCount fuera de rango (%s)', (desiredCount) => {
    expect(issuesOf({ ...VALID, desiredCount })[0]).toMatch(/^desiredCount:/);
  });

  it.each(['10.0.0.0/8', '10.0.0.0/28', '10.0.0/16', 'no-es-cidr'])(
    'rechaza vpcCidr %j',
    (vpcCidr) => {
      expect(issuesOf({ ...VALID, vpcCidr })[0]).toMatch(/^vpcCidr:/);
    },
  );

  it('rechaza estrategias de NAT desconocidas', () => {
    expect(issuesOf({ ...VALID, natGateways: 'none' })[0]).toMatch(/^natGateways:/);
  });

  it('reporta todos los errores juntos, no solo el primero', () => {
    const issues = issuesOf({ environment: 'staging', serviceName: 'X', cpu: '300' });
    expect(issues).toHaveLength(3);
    expect(new InfraConfigError(issues).message).toContain('Configuración del stack inválida');
  });
});

describe('helpers de nombres y tags', () => {
  const cfg = parseInfraConfig(VALID);

  it('construye nombres <servicio>-<entorno>-<sufijo>', () => {
    expect(resourceName(cfg, 'alb')).toBe('hello-api-staging-alb');
  });

  it('el nombre más largo posible cabe en el límite de 32 caracteres del ALB', () => {
    const longest = parseInfraConfig({
      ...VALID,
      serviceName: 'a'.repeat(16),
      environment: 'b'.repeat(10),
    });
    expect(resourceName(longest, 'alb').length).toBeLessThanOrEqual(32);
  });

  it('genera los tags comunes', () => {
    expect(commonTags(cfg)).toEqual({
      Project: 'hello-api',
      Environment: 'staging',
      ManagedBy: 'pulumi',
    });
  });
});

describe('loadInfraConfig', () => {
  afterEach(() => {
    pulumi.runtime.setAllConfig({});
  });

  it('lee la configuración del stack actual y usa su nombre como entorno', async () => {
    await pulumi.runtime.setMocks(
      {
        newResource: (args) => ({
          id: `${args.name}-id`,
          state: args.inputs as Record<string, unknown>,
        }),
        call: () => ({}),
      },
      'hello-api',
      'prod',
    );
    pulumi.runtime.setAllConfig({
      'hello-api:serviceName': 'hello-api',
      'hello-api:imageTag': 'deadbeef',
      'hello-api:desiredCount': '2',
      'hello-api:natGateways': 'perAz',
    });

    expect(loadInfraConfig()).toMatchObject({
      environment: 'prod',
      serviceName: 'hello-api',
      imageTag: 'deadbeef',
      desiredCount: 2,
      natGateways: 'perAz',
    });
  });
});
