import type { FastifyPluginCallback } from 'fastify';

export interface HealthResponse {
  status: 'ok';
  uptime: number;
  timestamp: string;
}

/**
 * GET /health — endpoint de liveness.
 *
 * Lo consumen el HEALTHCHECK de Docker, el Target Group del ALB y ECS.
 * Es intencionalmente independiente de servicios externos (sin consultas a BD ni red):
 * si dependiera de un servicio lento, el orquestador terminaría tareas que están sanas.
 *
 * [EXTRA] Devuelve `uptime` y `timestamp` para facilitar el diagnóstico, y
 * `Cache-Control: no-store` para que ningún proxy cachee el estado.
 */
export const healthRoutes: FastifyPluginCallback = (app, _opts, done) => {
  app.get<{ Reply: HealthResponse }>(
    '/health',
    {
      // [EXTRA] Silencia los logs de cada petición a /health (solo se registran warnings
      // y errores). El ALB consulta este endpoint cada ~30 s por tarea: registrarlo todo
      // genera ruido y costo de ingesta en CloudWatch sin aportar información.
      logLevel: 'warn',
      schema: {
        response: {
          200: {
            type: 'object',
            required: ['status', 'uptime', 'timestamp'],
            additionalProperties: false,
            properties: {
              status: { type: 'string', enum: ['ok'] },
              uptime: { type: 'integer', description: 'Segundos desde el arranque del proceso' },
              timestamp: { type: 'string', description: 'Fecha y hora actual en ISO 8601' },
            },
          },
        },
      },
    },
    (_request, reply) => {
      void reply.header('cache-control', 'no-store');
      return {
        status: 'ok',
        uptime: Math.floor(process.uptime()),
        timestamp: new Date().toISOString(),
      };
    },
  );
  done();
};
