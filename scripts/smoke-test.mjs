#!/usr/bin/env node
/**
 * Smoke test contra una instancia real de la API (contenedor local o en CI).
 *
 * Uso:
 *   node scripts/smoke-test.mjs [BASE_URL]
 *   BASE_URL=http://localhost:3000 node scripts/smoke-test.mjs
 *
 * Variables opcionales:
 *   BASE_URL         URL base de la API             (por defecto: http://localhost:3000)
 *   SMOKE_TIMEOUT_MS Espera máxima a que esté lista (por defecto: 30000)
 *
 * Sin dependencias externas (fetch nativo de Node): funciona igual en Windows,
 * Linux y en Bitbucket Pipelines. Código de salida: 0 = todo OK, 1 = algún fallo.
 */

const BASE_URL = (process.argv[2] ?? process.env.BASE_URL ?? 'http://localhost:3000').replace(
  /\/$/,
  '',
);
const READY_TIMEOUT_MS = Number(process.env.SMOKE_TIMEOUT_MS ?? 30_000);
const REQUEST_TIMEOUT_MS = 5_000;

/** Petición HTTP con timeout; devuelve status, headers y cuerpo JSON (si lo hay). */
async function request(path) {
  const response = await fetch(`${BASE_URL}${path}`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: response.status, headers: response.headers, body };
}

/** Espera a que /health responda 200 (el contenedor puede estar arrancando). */
async function waitUntilReady() {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  let lastError = 'sin respuesta';
  while (Date.now() < deadline) {
    try {
      const { status } = await request('/health');
      if (status === 200) return;
      lastError = `HTTP ${status}`;
    } catch (error) {
      lastError = error.cause?.code ?? error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error(`La API no estuvo lista en ${READY_TIMEOUT_MS} ms (último error: ${lastError})`);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const checks = [
  {
    name: 'GET /health responde 200 con status "ok"',
    run: async () => {
      const { status, body } = await request('/health');
      assert(status === 200, `se esperaba 200, se obtuvo ${status}`);
      assert(body?.status === 'ok', `status inesperado: ${JSON.stringify(body)}`);
      assert(Number.isInteger(body.uptime), 'falta uptime numérico');
    },
  },
  {
    name: 'GET /hello responde {"message":"Hello World"}',
    run: async () => {
      const { status, body } = await request('/hello');
      assert(status === 200, `se esperaba 200, se obtuvo ${status}`);
      assert(
        JSON.stringify(body) === JSON.stringify({ message: 'Hello World' }),
        `cuerpo inesperado: ${JSON.stringify(body)}`,
      );
    },
  },
  {
    name: 'Ruta inexistente responde 404 en JSON',
    run: async () => {
      const { status, body } = await request('/ruta-que-no-existe');
      assert(status === 404, `se esperaba 404, se obtuvo ${status}`);
      assert(body?.error === 'Not Found', `cuerpo inesperado: ${JSON.stringify(body)}`);
    },
  },
  {
    name: 'Las respuestas incluyen x-request-id',
    run: async () => {
      const { headers } = await request('/hello');
      assert(headers.get('x-request-id'), 'falta el header x-request-id');
    },
  },
];

async function main() {
  console.log(`Smoke test contra ${BASE_URL}`);
  await waitUntilReady();

  let failures = 0;
  for (const check of checks) {
    try {
      await check.run();
      console.log(`  ✔ ${check.name}`);
    } catch (error) {
      failures += 1;
      console.error(`  ✘ ${check.name}\n      → ${error.message}`);
    }
  }

  const passed = checks.length - failures;
  console.log(`\n${passed}/${checks.length} verificaciones OK`);
  // Se usa exitCode en lugar de process.exit(): deja que fetch cierre sus conexiones
  // keep-alive antes de terminar (process.exit con sockets cerrándose provoca un
  // fallo de libuv en Windows).
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((error) => {
  console.error(`✘ Smoke test abortado: ${error.message}`);
  process.exitCode = 1;
});
