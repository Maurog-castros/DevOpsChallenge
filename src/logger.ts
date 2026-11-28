import type { FastifyServerOptions } from 'fastify';
import type { AppConfig } from './config.js';

export type LoggerOptions = NonNullable<FastifyServerOptions['logger']>;

/**
 * Headers que nunca deben quedar en los logs.
 * Se ocultan en el origen: aunque un log se exporte o comparta, el secreto no viaja.
 */
const REDACTED_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'res.headers["set-cookie"]',
];

/**
 * Configuración del logger (pino, integrado en Fastify).
 *
 * - Una línea JSON por evento en stdout. En ECS el driver `awslogs` la envía a
 *   CloudWatch Logs sin agentes adicionales, y Logs Insights descubre los campos solo.
 * - Nivel como texto ("info") y hora en ISO 8601: legibles y fáciles de filtrar.
 * - [EXTRA] Campos base (service, env, version) en cada línea, para saber qué
 *   servicio y qué despliegue generó cada evento.
 * - [EXTRA] Ocultamiento de headers sensibles.
 * - [EXTRA] Formato legible (pino-pretty) solo en desarrollo; en contenedores siempre JSON.
 */
export function buildLoggerOptions(config: AppConfig): LoggerOptions {
  // En tests no se emiten logs para mantener la salida limpia.
  if (config.NODE_ENV === 'test') {
    return false;
  }

  return {
    level: config.LOG_LEVEL,
    base: {
      service: config.SERVICE_NAME,
      env: config.NODE_ENV,
      version: config.APP_VERSION,
    },
    messageKey: 'message',
    timestamp: () => `,"time":"${new Date().toISOString()}"`,
    formatters: {
      level: (label) => ({ level: label }),
    },
    redact: { paths: REDACTED_PATHS, censor: '[REDACTED]' },
    ...(config.NODE_ENV === 'development'
      ? {
          transport: {
            target: 'pino-pretty',
            options: {
              translateTime: 'SYS:HH:MM:ss',
              messageKey: 'message',
              colorize: true,
              // En local los campos base son siempre iguales: se omiten para reducir ruido.
              ignore: 'service,env,version',
            },
          },
        }
      : {}),
  };
}
