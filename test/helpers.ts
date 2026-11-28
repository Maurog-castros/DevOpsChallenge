import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

/**
 * Crea una instancia de la app lista para `inject()`, con NODE_ENV=test (sin logs).
 * `extend` permite registrar rutas adicionales solo para pruebas antes de `ready()`.
 */
export async function buildTestApp(
  extend?: (app: FastifyInstance) => void,
): Promise<FastifyInstance> {
  const app = await buildApp(loadConfig({ NODE_ENV: 'test' }));
  extend?.(app);
  await app.ready();
  return app;
}
