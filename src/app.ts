import Fastify, { LogController, type FastifyError, type FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { STATUS_CODES, type IncomingMessage } from 'node:http';
import type { AppConfig } from './config.js';
import { buildLoggerOptions } from './logger.js';
import { healthRoutes } from './routes/health.js';
import { helloRoutes } from './routes/hello.js';

export const REQUEST_ID_HEADER = 'x-request-id';

/**
 * Formato aceptado para un request ID entrante. Limitar largo y caracteres evita que un
 * cliente inyecte valores arbitrarios (o enormes) en cada línea de log.
 */
const VALID_REQUEST_ID = /^[A-Za-z0-9._-]{1,128}$/;

/**
 * [EXTRA] Request ID para correlacionar logs: reutiliza el `x-request-id` entrante si es
 * válido; en caso contrario genera un UUID v4.
 */
export function resolveRequestId(req: IncomingMessage): string {
  const incoming = req.headers[REQUEST_ID_HEADER];
  return typeof incoming === 'string' && VALID_REQUEST_ID.test(incoming) ? incoming : randomUUID();
}

export interface ErrorResponse {
  error: string;
  message: string;
  requestId: string;
}

/**
 * [EXTRA] Fábrica de la aplicación.
 *
 * Construye la instancia de Fastify y registra rutas y handlers, pero NO abre ningún
 * puerto ni registra señales del sistema. Así los tests pueden ejercitarla en memoria
 * con `app.inject()`, sin red ni puertos ocupados (patrón recomendado por Fastify).
 */
export async function buildApp(config: AppConfig): Promise<FastifyInstance> {
  const app = Fastify({
    logger: buildLoggerOptions(config),
    // El header se lee y valida en resolveRequestId (no se confía ciegamente en él).
    requestIdHeader: false,
    genReqId: resolveRequestId,
    // Nombre del campo en cada línea de log: { "requestId": "..." }.
    logController: new LogController({ requestIdLogLabel: 'requestId' }),
  });

  // [EXTRA] Devuelve el request ID al cliente desde el inicio de la petición, de modo que
  // también esté presente en respuestas de error. Quien reporte un fallo puede entregarlo
  // para encontrar sus logs en CloudWatch.
  app.addHook('onRequest', (request, reply, done) => {
    void reply.header(REQUEST_ID_HEADER, request.id);
    done();
  });

  // [EXTRA] Rutas inexistentes responden en JSON, consistente con el resto de la API.
  app.setNotFoundHandler((request, reply) => {
    void reply.code(404).send({
      error: 'Not Found',
      message: `Ruta ${request.method} ${request.url} no encontrada`,
      requestId: request.id,
    } satisfies ErrorResponse);
  });

  // [EXTRA] Manejo centralizado de errores.
  // - 4xx: el mensaje se muestra al cliente (es un error de su petición).
  // - 5xx: se registra el detalle en el log, pero al cliente se le responde un mensaje
  //   genérico para no exponer información interna (rutas, stack traces, etc.).
  app.setErrorHandler((error: FastifyError, request, reply) => {
    const statusCode =
      error.statusCode !== undefined && error.statusCode >= 400 && error.statusCode < 600
        ? error.statusCode
        : 500;
    const isServerError = statusCode >= 500;

    if (isServerError) {
      request.log.error({ err: error }, 'Error no controlado');
    }

    void reply.code(statusCode).send({
      // Nombre estándar del código HTTP (p. ej. 400 → "Bad Request", 413 → "Payload Too Large").
      error: STATUS_CODES[statusCode] ?? 'Error',
      message: isServerError ? 'Ocurrió un error inesperado' : error.message,
      requestId: request.id,
    } satisfies ErrorResponse);
  });

  await app.register(healthRoutes);
  await app.register(helloRoutes);

  return app;
}
