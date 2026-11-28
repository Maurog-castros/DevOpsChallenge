import { buildApp } from './app.js';
import { ConfigError, loadConfig } from './config.js';

/** Tiempo máximo para drenar conexiones antes de forzar la salida. */
const SHUTDOWN_TIMEOUT_MS = 10_000;

async function main(): Promise<void> {
  const config = loadConfig();
  const app = await buildApp(config);

  // [EXTRA] Apagado ordenado (graceful shutdown).
  // ECS envía SIGTERM al detener una tarea (despliegues, escalado) y espera `stopTimeout`
  // (30 s por defecto) antes de enviar SIGKILL. En ese intervalo dejamos de aceptar
  // conexiones nuevas, terminamos las peticiones en curso y salimos con código 0,
  // evitando cortar peticiones de usuarios durante un despliegue.
  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, 'Señal recibida, cerrando servidor de forma ordenada');

    // Salvaguarda: si el cierre se cuelga, forzamos la salida antes del SIGKILL.
    const forceExit = setTimeout(() => {
      app.log.error('Tiempo de apagado agotado, forzando salida');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    forceExit.unref();

    app
      .close()
      .then(() => {
        app.log.info('Servidor cerrado correctamente');
        process.exit(0);
      })
      .catch((err: unknown) => {
        app.log.error({ err }, 'Error durante el apagado');
        process.exit(1);
      });
  };

  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);

  await app.listen({ host: config.HOST, port: config.PORT });
}

main().catch((err: unknown) => {
  // Si la configuración es inválida aún no existe logger: se emite una línea JSON
  // por stderr para que igualmente sea legible por CloudWatch.
  const message = err instanceof ConfigError ? err.message : String(err);
  process.stderr.write(
    `${JSON.stringify({ level: 'fatal', time: new Date().toISOString(), message })}\n`,
  );
  process.exit(1);
});
