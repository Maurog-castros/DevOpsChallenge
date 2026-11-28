import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HealthResponse } from '../src/routes/health.js';
import { buildTestApp } from './helpers.js';

describe('GET /health', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('responde 200 con status "ok"', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.json<HealthResponse>().status).toBe('ok');
  });

  it('incluye uptime entero y timestamp ISO 8601 válido', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    const body = res.json<HealthResponse>();

    expect(Number.isInteger(body.uptime)).toBe(true);
    expect(body.uptime).toBeGreaterThanOrEqual(0);
    expect(new Date(body.timestamp).toISOString()).toBe(body.timestamp);
  });

  it('no devuelve campos adicionales', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(Object.keys(res.json<HealthResponse>()).sort()).toEqual([
      'status',
      'timestamp',
      'uptime',
    ]);
  });

  it('indica que la respuesta no debe cachearse', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('responde 404 a métodos no soportados', async () => {
    const res = await app.inject({ method: 'POST', url: '/health' });
    expect(res.statusCode).toBe(404);
  });
});
