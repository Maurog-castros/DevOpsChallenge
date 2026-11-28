import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REQUEST_ID_HEADER, type ErrorResponse } from '../src/app.js';
import { buildTestApp } from './helpers.js';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Crea un error con un código HTTP asociado, como los que lanza Fastify o un plugin. */
function httpError(message: string, statusCode: number): Error {
  return Object.assign(new Error(message), { statusCode });
}

describe('manejo de rutas inexistentes (404)', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('responde 404 en JSON con requestId', async () => {
    const res = await app.inject({ method: 'GET', url: '/no-existe' });
    const body = res.json<ErrorResponse>();

    expect(res.statusCode).toBe(404);
    expect(body.error).toBe('Not Found');
    expect(body.message).toContain('/no-existe');
    expect(body.requestId).toBe(res.headers[REQUEST_ID_HEADER]);
  });
});

describe('manejo centralizado de errores', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    // Rutas que existen solo en los tests para provocar cada tipo de error.
    app = await buildTestApp((instance) => {
      instance.get('/boom', () => {
        throw new Error('detalle interno: conexión a db-prod.internal:5432');
      });
      instance.get('/too-large', () => {
        throw httpError('El cuerpo excede el límite', 413);
      });
      instance.get('/nonstandard-4xx', () => {
        throw httpError('código sin nombre estándar', 499);
      });
      instance.get('/invalid-status', () => {
        throw httpError('código fuera de rango', 700);
      });
    });
  });

  afterAll(async () => {
    await app.close();
  });

  it('en 5xx responde un mensaje genérico sin filtrar detalles internos', async () => {
    const res = await app.inject({ method: 'GET', url: '/boom' });

    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain('db-prod.internal');
    expect(res.json<ErrorResponse>()).toMatchObject({
      error: 'Internal Server Error',
      message: 'Ocurrió un error inesperado',
    });
  });

  it('en 4xx muestra el mensaje y el nombre estándar del código HTTP', async () => {
    const res = await app.inject({ method: 'GET', url: '/too-large' });

    expect(res.statusCode).toBe(413);
    expect(res.json<ErrorResponse>()).toMatchObject({
      error: 'Payload Too Large',
      message: 'El cuerpo excede el límite',
    });
  });

  it('usa "Error" como nombre si el código 4xx no tiene nombre estándar', async () => {
    const res = await app.inject({ method: 'GET', url: '/nonstandard-4xx' });

    expect(res.statusCode).toBe(499);
    expect(res.json<ErrorResponse>()).toMatchObject({
      error: 'Error',
      message: 'código sin nombre estándar',
    });
  });

  it('trata códigos HTTP fuera de rango como 500', async () => {
    const res = await app.inject({ method: 'GET', url: '/invalid-status' });

    expect(res.statusCode).toBe(500);
    expect(res.json<ErrorResponse>().error).toBe('Internal Server Error');
  });

  it('responde 400 ante un JSON mal formado', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/hello',
      headers: { 'content-type': 'application/json' },
      payload: '{mal formado',
    });

    expect(res.statusCode).toBe(400);
    expect(res.json<ErrorResponse>().error).toBe('Bad Request');
  });

  it('incluye el requestId en el cuerpo de la respuesta de error', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/boom',
      headers: { [REQUEST_ID_HEADER]: 'trace-500' },
    });

    expect(res.json<ErrorResponse>().requestId).toBe('trace-500');
  });
});

describe('request ID', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('genera un UUID v4 si la petición no trae x-request-id', async () => {
    const res = await app.inject({ method: 'GET', url: '/hello' });
    expect(res.headers[REQUEST_ID_HEADER]).toMatch(UUID_V4);
  });

  it('genera un ID distinto para cada petición', async () => {
    const [a, b] = await Promise.all([
      app.inject({ method: 'GET', url: '/hello' }),
      app.inject({ method: 'GET', url: '/hello' }),
    ]);
    expect(a.headers[REQUEST_ID_HEADER]).not.toBe(b.headers[REQUEST_ID_HEADER]);
  });

  it('propaga un x-request-id válido', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/hello',
      headers: { [REQUEST_ID_HEADER]: 'abc-123_XYZ.9' },
    });
    expect(res.headers[REQUEST_ID_HEADER]).toBe('abc-123_XYZ.9');
  });

  it.each([
    ['con caracteres no permitidos', '<script>alert(1)</script>'],
    ['con espacios', 'id con espacios'],
    ['de más de 128 caracteres', 'a'.repeat(129)],
    ['vacío', ''],
  ])('reemplaza por un UUID un x-request-id %s', async (_caso, malicious) => {
    const res = await app.inject({
      method: 'GET',
      url: '/hello',
      headers: { [REQUEST_ID_HEADER]: malicious },
    });
    expect(res.headers[REQUEST_ID_HEADER]).toMatch(UUID_V4);
  });

  it('acepta un x-request-id de exactamente 128 caracteres', async () => {
    const id = 'a'.repeat(128);
    const res = await app.inject({
      method: 'GET',
      url: '/hello',
      headers: { [REQUEST_ID_HEADER]: id },
    });
    expect(res.headers[REQUEST_ID_HEADER]).toBe(id);
  });
});
