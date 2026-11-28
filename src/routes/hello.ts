import type { FastifyPluginCallback } from 'fastify';

export interface HelloResponse {
  message: string;
}

/**
 * GET /hello — devuelve un mensaje JSON simple.
 *
 * [EXTRA] El schema de respuesta permite a Fastify serializar más rápido y garantiza
 * que nunca se filtren propiedades no declaradas (`additionalProperties: false`).
 */
export const helloRoutes: FastifyPluginCallback = (app, _opts, done) => {
  app.get<{ Reply: HelloResponse }>(
    '/hello',
    {
      schema: {
        response: {
          200: {
            type: 'object',
            required: ['message'],
            additionalProperties: false,
            properties: { message: { type: 'string' } },
          },
        },
      },
    },
    () => ({ message: 'Hello World' }),
  );
  done();
};
