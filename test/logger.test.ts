import { pino, type LoggerOptions } from 'pino';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { buildLoggerOptions } from '../src/logger.js';

/** Construye un logger real con las opciones de producción y captura lo que escribe. */
function captureLogs(env: NodeJS.ProcessEnv): { logger: pino.Logger; lines: string[] } {
  const options = buildLoggerOptions(loadConfig(env));
  if (typeof options !== 'object') throw new Error('se esperaba un objeto de opciones');

  const lines: string[] = [];
  const logger = pino(options as LoggerOptions, { write: (chunk: string) => lines.push(chunk) });
  return { logger, lines };
}

describe('buildLoggerOptions', () => {
  it('desactiva los logs en tests', () => {
    expect(buildLoggerOptions(loadConfig({ NODE_ENV: 'test' }))).toBe(false);
  });

  it('usa pino-pretty solo en desarrollo', () => {
    expect(buildLoggerOptions(loadConfig({ NODE_ENV: 'development' }))).toHaveProperty(
      'transport.target',
      'pino-pretty',
    );
    for (const env of ['staging', 'production']) {
      expect(buildLoggerOptions(loadConfig({ NODE_ENV: env }))).not.toHaveProperty('transport');
    }
  });

  it('respeta LOG_LEVEL', () => {
    expect(
      buildLoggerOptions(loadConfig({ NODE_ENV: 'production', LOG_LEVEL: 'warn' })),
    ).toHaveProperty('level', 'warn');
  });
});

describe('formato de los logs en producción', () => {
  it('escribe una línea JSON con nivel en texto, hora ISO y campos base', () => {
    const { logger, lines } = captureLogs({ NODE_ENV: 'production', APP_VERSION: '1.2.3' });
    logger.info('evento de prueba');

    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0] ?? '') as Record<string, unknown>;
    expect(entry).toMatchObject({
      level: 'info',
      message: 'evento de prueba',
      service: 'hello-api',
      env: 'production',
      version: '1.2.3',
    });
    expect(new Date(String(entry.time)).toISOString()).toBe(entry.time);
  });

  it('oculta headers sensibles y conserva los demás', () => {
    const { logger, lines } = captureLogs({ NODE_ENV: 'production' });
    logger.info(
      {
        req: {
          headers: {
            authorization: 'Bearer token-secreto',
            cookie: 'session=cookie-secreta',
            'x-api-key': 'clave-secreta',
            accept: 'application/json',
          },
        },
        res: { headers: { 'set-cookie': 'session=nueva-secreta' } },
      },
      'petición con secretos',
    );

    const output = lines[0] ?? '';
    for (const secret of ['token-secreto', 'cookie-secreta', 'clave-secreta', 'nueva-secreta']) {
      expect(output).not.toContain(secret);
    }
    const entry = JSON.parse(output) as {
      req: { headers: Record<string, string> };
      res: { headers: Record<string, string> };
    };
    expect(entry.req.headers.authorization).toBe('[REDACTED]');
    expect(entry.req.headers.cookie).toBe('[REDACTED]');
    expect(entry.req.headers['x-api-key']).toBe('[REDACTED]');
    expect(entry.res.headers['set-cookie']).toBe('[REDACTED]');
    expect(entry.req.headers.accept).toBe('application/json');
  });
});
