import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.js';

describe('loadConfig', () => {
  it('aplica valores por defecto seguros cuando no hay variables', () => {
    expect(loadConfig({})).toStrictEqual({
      NODE_ENV: 'development',
      HOST: '0.0.0.0',
      PORT: 3000,
      LOG_LEVEL: 'info',
      SERVICE_NAME: 'hello-api',
      APP_VERSION: 'local',
    });
  });

  it('respeta los valores provistos por el entorno', () => {
    const config = loadConfig({
      NODE_ENV: 'production',
      PORT: '8080',
      LOG_LEVEL: 'warn',
      SERVICE_NAME: 'mi-api',
      APP_VERSION: '1.2.3',
    });

    expect(config).toMatchObject({
      NODE_ENV: 'production',
      PORT: 8080,
      LOG_LEVEL: 'warn',
      SERVICE_NAME: 'mi-api',
      APP_VERSION: '1.2.3',
    });
  });

  it('convierte PORT de texto a número', () => {
    expect(loadConfig({ PORT: '8080' }).PORT).toBe(8080);
  });

  it('devuelve un objeto inmutable', () => {
    expect(Object.isFrozen(loadConfig({}))).toBe(true);
  });

  it.each([
    ['PORT no numérico', { PORT: 'abc' }, 'PORT'],
    ['PORT fuera de rango', { PORT: '70000' }, 'PORT'],
    ['PORT decimal', { PORT: '3000.5' }, 'PORT'],
    ['NODE_ENV desconocido', { NODE_ENV: 'prod' }, 'NODE_ENV'],
    ['LOG_LEVEL desconocido', { LOG_LEVEL: 'verbose' }, 'LOG_LEVEL'],
    ['SERVICE_NAME vacío', { SERVICE_NAME: '' }, 'SERVICE_NAME'],
  ])('falla al arrancar con %s', (_caso, env, variable) => {
    expect(() => loadConfig(env)).toThrow(ConfigError);
    expect(() => loadConfig(env)).toThrow(variable);
  });

  it('informa todos los errores a la vez', () => {
    try {
      loadConfig({ PORT: 'abc', NODE_ENV: 'prod' });
      expect.fail('debió lanzar ConfigError');
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as ConfigError).issues).toHaveLength(2);
    }
  });
});
