import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp } from './helpers.js';

describe('GET /hello', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('responde 200 con exactamente {"message":"Hello World"}', async () => {
    const res = await app.inject({ method: 'GET', url: '/hello' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toStrictEqual({ message: 'Hello World' });
  });

  it('responde con Content-Type JSON', async () => {
    const res = await app.inject({ method: 'GET', url: '/hello' });
    expect(res.headers['content-type']).toMatch(/^application\/json/);
  });
});
