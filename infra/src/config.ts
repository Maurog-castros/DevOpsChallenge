import * as pulumi from '@pulumi/pulumi';
import { z } from 'zod';

/**
 * Configuración de la infraestructura por stack (staging / prod).
 *
 * Mismo enfoque que la API: toda la configuración se valida al inicio del programa y,
 * si algo es inválido, `pulumi preview` / `pulumi up` fallan antes de crear o modificar
 * un solo recurso (fail fast), con un mensaje que indica exactamente qué corregir.
 *
 * La región se configura con la clave estándar del provider (`aws:region`), no con una
 * clave propia: así la usan automáticamente el provider y cualquier herramienta de Pulumi.
 */

/** Combinaciones de CPU (unidades) y memoria (MiB) admitidas por AWS Fargate. */
export const FARGATE_CPU_MEMORY: Readonly<Record<number, readonly number[]>> = {
  256: [512, 1024, 2048],
  512: [1024, 2048, 3072, 4096],
  1024: [2048, 3072, 4096, 5120, 6144, 7168, 8192],
  2048: Array.from({ length: 13 }, (_, i) => 4096 + i * 1024), // 4 GiB – 16 GiB
  4096: Array.from({ length: 23 }, (_, i) => 8192 + i * 1024), // 8 GiB – 30 GiB
};

/** Valores de retención (días) que acepta CloudWatch Logs. */
export const LOG_RETENTION_DAYS = [
  1, 3, 5, 7, 14, 30, 60, 90, 120, 150, 180, 365, 400, 545, 731, 1096, 1827, 2192, 2557, 2922, 3288,
  3653,
] as const;

const intFromString = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

// Pulumi entrega los booleanos como "true"/"false". z.coerce.boolean() no sirve: convierte
// cualquier string no vacío (incluido "false") en true.
const booleanFromString = z
  .enum(['true', 'false'], { error: 'debe ser "true" o "false"' })
  .transform((value) => value === 'true');

const configSchema = z
  .object({
    // Nombre del stack: se usa como "entorno" en nombres y tags de los recursos.
    environment: z
      .string()
      .regex(/^[a-z][a-z0-9]{1,9}$/, 'debe ser minúsculas/números, de 2 a 10 caracteres'),

    // Máximo 16 caracteres: los nombres de ALB y target groups tienen un límite de 32
    // y se construyen como `<serviceName>-<environment>-<sufijo>`.
    serviceName: z
      .string()
      .regex(
        /^[a-z][a-z0-9-]{1,14}[a-z0-9]$/,
        'debe tener de 3 a 16 caracteres: minúsculas, números y guiones',
      ),

    // Tag de la imagen en ECR. El repositorio usa tags inmutables, así que "latest" no
    // tiene sentido: cada despliegue referencia una imagen concreta (el commit).
    imageTag: z
      .string({ error: 'es obligatorio (el pipeline lo define con el SHA del commit)' })
      .regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/, 'no es un tag de Docker válido')
      .refine((tag) => tag !== 'latest', 'no se permite "latest": usa un tag inmutable'),

    // [EXTRA] Parámetros operativos configurables por entorno.
    containerPort: intFromString(1024, 65535).default(3000),
    cpu: z.coerce
      .number()
      .refine((cpu) => cpu in FARGATE_CPU_MEMORY, 'debe ser 256, 512, 1024, 2048 o 4096')
      .default(256),
    memory: intFromString(512, 30720).default(512),
    desiredCount: intFromString(1, 10).default(1),
    logRetentionDays: z.coerce
      .number()
      .refine(
        (days) => (LOG_RETENTION_DAYS as readonly number[]).includes(days),
        `debe ser uno de: ${LOG_RETENTION_DAYS.join(', ')}`,
      )
      .default(14),
    vpcCidr: z
      .string()
      .regex(
        /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(1[6-9]|2[0-4])$/,
        'debe ser un CIDR IPv4 entre /16 y /24',
      )
      .default('10.0.0.0/16'),
    // "single": un NAT compartido (más barato, staging). "perAz": uno por zona de
    // disponibilidad (alta disponibilidad, prod).
    natGateways: z.enum(['single', 'perAz']).default('single'),

    // [EXTRA] Tareas en FARGATE_SPOT (hasta ~70% más barato, interrumpibles con 2 min de
    // aviso). Pensado para staging; prod usa FARGATE on-demand.
    useFargateSpot: booleanFromString.default(false),
    // [EXTRA] Impide borrar el ALB (por `pulumi destroy` o un cambio accidental). Prod.
    albDeletionProtection: booleanFromString.default(false),

    // Stack bootstrap del que se leen los recursos compartidos (ECR). Formato
    // <organización>/<proyecto>/<stack>; por defecto, <org actual>/hello-api-bootstrap/shared.
    bootstrapStack: z
      .string()
      .regex(/^[\w.-]+\/[\w.-]+\/[\w.-]+$/, 'debe tener el formato <org>/<proyecto>/<stack>')
      .optional(),
  })
  .superRefine((cfg, ctx) => {
    const allowed = FARGATE_CPU_MEMORY[cfg.cpu];
    if (allowed && !allowed.includes(cfg.memory)) {
      ctx.addIssue({
        code: 'custom',
        path: ['memory'],
        message: `con cpu=${cfg.cpu} Fargate admite memory en: ${allowed.join(', ')}`,
      });
    }
  });

export type InfraConfig = Readonly<z.infer<typeof configSchema>>;

/** Claves que se leen del stack (`pulumi config set <clave> <valor>`). */
export const CONFIG_KEYS = [
  'serviceName',
  'imageTag',
  'containerPort',
  'cpu',
  'memory',
  'desiredCount',
  'logRetentionDays',
  'vpcCidr',
  'natGateways',
  'useFargateSpot',
  'albDeletionProtection',
  'bootstrapStack',
] as const;

export type RawConfig = Partial<Record<(typeof CONFIG_KEYS)[number] | 'environment', string>>;

export class InfraConfigError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Configuración del stack inválida:\n  - ${issues.join('\n  - ')}`);
    this.name = 'InfraConfigError';
  }
}

/**
 * Valida la configuración cruda (strings, tal como la entrega Pulumi). Es una función
 * pura para poder testearla sin el motor de Pulumi.
 */
export function parseInfraConfig(raw: RawConfig): InfraConfig {
  const result = configSchema.safeParse(raw);
  if (!result.success) {
    throw new InfraConfigError(
      result.error.issues.map((issue) => `${issue.path.join('.') || '(raíz)'}: ${issue.message}`),
    );
  }
  return Object.freeze(result.data);
}

/** Lee la configuración del stack actual y la valida. */
export function loadInfraConfig(): InfraConfig {
  const config = new pulumi.Config();
  const raw: RawConfig = { environment: pulumi.getStack() };
  for (const key of CONFIG_KEYS) {
    const value = config.get(key);
    if (value !== undefined) raw[key] = value;
  }
  return parseInfraConfig(raw);
}

/** Datos mínimos para nombrar y etiquetar recursos (también los usa el stack bootstrap). */
export type NamingConfig = Pick<InfraConfig, 'serviceName' | 'environment'>;

/** Nombre estándar de recurso: `<serviceName>-<environment>-<sufijo>`. */
export function resourceName(cfg: NamingConfig, suffix: string): string {
  return `${cfg.serviceName}-${cfg.environment}-${suffix}`;
}

/**
 * [EXTRA] Tags comunes a todos los recursos: permiten filtrar costos por servicio y
 * entorno (Cost Explorer) y acotar permisos IAM por tag.
 */
export function commonTags(cfg: NamingConfig): Record<string, string> {
  return {
    Project: cfg.serviceName,
    Environment: cfg.environment,
    ManagedBy: 'pulumi',
  };
}
