/**
 * Healthcheck del contenedor (usado por el HEALTHCHECK del Dockerfile y por ECS).
 *
 * La imagen final es distroless: no incluye shell, curl ni wget. Por eso el chequeo
 * se hace con Node puro, sin dependencias, llamando a GET /health en localhost.
 *
 * Código de salida: 0 = sano, 1 = no sano (convención de Docker y ECS).
 */
import http from 'node:http';

const port = Number(process.env.PORT ?? 3000);
const TIMEOUT_MS = 2_000;

const request = http.get(
  { host: '127.0.0.1', port, path: '/health', timeout: TIMEOUT_MS },
  (response) => {
    response.resume(); // descarta el cuerpo: solo importa el código HTTP
    process.exit(response.statusCode === 200 ? 0 : 1);
  },
);

request.on('timeout', () => {
  request.destroy();
  process.exit(1);
});

request.on('error', () => {
  process.exit(1);
});
