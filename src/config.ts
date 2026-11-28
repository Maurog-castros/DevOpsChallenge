import { z } from 'zod';

/**
 * Configuración de la aplicación (principio 12-factor: la configuración vive en el entorno).
 *
 * [EXTRA] Validación con zod: si alguna variable es inválida, el proceso falla al arrancar
 * con un mensaje claro, en lugar de comportarse de forma inesperada en tiempo de ejecución.
 * En ECS esto se traduce en que una tarea mal configurada nunca llega a recibir tráfico.
 */
const configSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'staging', 'production']).default('development'),
  // 0.0.0.0 es obligatorio dentro de contenedores para aceptar tráfico externo al proceso.
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  // Nombre lógico del servicio: aparece en cada línea de log.
  SERVICE_NAME: z.string().min(1).default('hello-api'),
  // Versión desplegada (tag de la imagen, inyectado por CI): permite saber qué despliegue generó cada log.
  APP_VERSION: z.string().min(1).default('local'),
});

export type AppConfig = Readonly<z.infer<typeof configSchema>>;

export class ConfigError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Configuración inválida:\n  - ${issues.join('\n  - ')}`);
    this.name = 'ConfigError';
  }
}

/**
 * Carga y valida la configuración. Recibe el entorno como parámetro para poder
 * testearla sin modificar `process.env`.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const result = configSchema.safeParse(env);
  if (!result.success) {
    throw new ConfigError(
      result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
    );
  }
  // Inmutable: nadie puede alterar la configuración una vez cargada.
  return Object.freeze(result.data);
}
