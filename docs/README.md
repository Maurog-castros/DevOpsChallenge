# hello-api — API cloud-native en AWS

API mínima en **TypeScript / Node.js 24** (`GET /health`, `GET /hello`), contenerizada con
**Docker** (imagen distroless no-root), desplegada en **AWS ECS Fargate** detrás de un
**Application Load Balancer** mediante **Pulumi**, y automatizada con **Bitbucket Pipelines**
(CI sin credenciales y despliegue manual con **OIDC**).

| Documento                      | Para qué sirve                                                     |
| ------------------------------ | ------------------------------------------------------------------ |
| **README.md** (este)           | Qué es, arquitectura, uso local, calidad y logging en producción   |
| [DEPLOYMENT.md](DEPLOYMENT.md) | Bootstrap de AWS, configuración de Bitbucket, despliegue, rollback |
| [NOTES.md](NOTES.md)           | Red, IAM, configuración, riesgos, mejoras pendientes y extras      |

---

## Arquitectura

```
                         ┌──────────────────────────── VPC 10.x.0.0/16 (2 AZs) ────────────────────────────┐
                         │                                                                                  │
 Internet ──HTTP:80──▶   │  Subredes públicas          Subredes privadas (sin ruta al Internet Gateway)     │
                         │  ┌─────────────────┐        ┌───────────────────────────────┐                    │
                         │  │ ALB (SG: 80 ←   │──3000─▶│ ECS Fargate (SG: 3000 solo     │──443──▶ NAT ──▶ AWS│
                         │  │   0.0.0.0/0)    │        │ desde SG del ALB, sin IP       │   (ECR, Logs)      │
                         │  └─────────────────┘        │ pública, no-root, read-only)   │──▶ Endpoint S3     │
                         │                             └───────────────┬───────────────┘   (capas ECR)      │
                         └─────────────────────────────────────────────┼────────────────────────────────────┘
                                                                       │ stdout (JSON)
                                                                       ▼
                                                     CloudWatch Logs /ecs/hello-api-<env> (retención)

 Bitbucket Pipelines ──OIDC──▶ BitbucketDeployRole-<env> ──▶ ECR (push) + pulumi up (estado en Pulumi Cloud)
```

| Capa            | Tecnología                                                                 |
| --------------- | -------------------------------------------------------------------------- |
| API             | Node.js 24, TypeScript 6 (ESM, estricto), Fastify 5, zod 4, pino 10        |
| Tests           | Vitest 5 (+ cobertura v8 con umbral del 90 %), `app.inject()` sin red      |
| Calidad         | ESLint 10 (typescript-eslint strict + type-checked), Prettier 3            |
| Contenedor      | Docker multi-stage, runtime `distroless/nodejs24` no-root, digests fijados |
| Infraestructura | Pulumi (TypeScript) + `@pulumi/aws` 7, estado en Pulumi Cloud              |
| AWS             | VPC, ECS Fargate, ECR, ALB, CloudWatch Logs, IAM (OIDC)                    |
| CI/CD           | Bitbucket Pipelines (CI en paralelo, deploy manual con deployments)        |

## Estructura del repositorio

```
.
├── src/                    API (Fastify)
│   ├── app.ts              factory de la app: request ID, 404 y manejo de errores
│   ├── config.ts           configuración 12-factor validada con zod (fail fast)
│   ├── logger.ts           logs JSON estructurados (pino) con redacción
│   ├── server.ts           arranque y apagado ordenado (SIGTERM/SIGINT)
│   ├── healthcheck.ts      healthcheck del contenedor (sin curl: imagen distroless)
│   └── routes/             GET /health y GET /hello
├── test/                   tests unitarios de la API (38, cobertura 100 %)
├── scripts/
│   ├── smoke-test.mjs      smoke test contra una instancia real (local, CI o AWS)
│   └── ci/deploy.sh        despliegue desde Bitbucket (OIDC → ECR → pulumi up)
├── infra/                  Pulumi
│   ├── src/                red, seguridad, cómputo (stacks staging / prod)
│   ├── src/bootstrap/      OIDC de Bitbucket, roles de despliegue, ECR (stack shared)
│   ├── bootstrap/          proyecto Pulumi del stack bootstrap
│   └── test/               tests con mocks (202), incluidos los controles de seguridad
├── Dockerfile              build multi-stage → runtime distroless no-root
├── docker-compose.yml      entorno local endurecido como en ECS
├── bitbucket-pipelines.yml CI y despliegue
└── docs/                   esta documentación
```

---

## Uso local

### Requisitos

- **Node.js 24** (`.nvmrc`; con nvm: `nvm use`)
- **Docker** con Compose v2 (para el contenedor)
- Opcional: **Pulumi CLI** (solo para `pulumi preview` de la infraestructura)

### Ejecutar la API en modo desarrollo

```bash
npm ci
cp .env.example .env        # opcional: valores por defecto razonables
npm run dev                 # recarga automática y logs legibles (pino-pretty)
```

```bash
curl -i http://localhost:3000/health
# HTTP/1.1 200 OK
# x-request-id: 3f1c…
# {"status":"ok","uptime":12,"timestamp":"2026-11-28T10:00:00.000Z"}

curl http://localhost:3000/hello
# {"message":"Hello World"}
```

### Ejecutar con Docker (igual que en producción)

```bash
docker compose up --build -d    # construye la imagen y levanta el contenedor
docker compose ps               # estado "healthy" en unos segundos
npm run smoke                   # 4 verificaciones contra el contenedor
docker compose down
```

El contenedor corre con las mismas restricciones que en ECS: sistema de archivos de solo
lectura, sin capacidades de Linux, `no-new-privileges`, 0.25 vCPU / 512 MB y 30 s para el
apagado ordenado.

### Endpoints

| Método | Ruta      | Respuesta                                                          |
| ------ | --------- | ------------------------------------------------------------------ |
| GET    | `/health` | `200 {"status":"ok","uptime":<s>,"timestamp":"<ISO>"}` (sin caché) |
| GET    | `/hello`  | `200 {"message":"Hello World"}`                                    |
| \*     | otra      | `404 {"error":"Not Found","message":"…","requestId":"…"}`          |

Todas las respuestas incluyen el header `x-request-id` (ver [Correlación](#correlación-de-peticiones)).

### Scripts

| Script                  | Qué hace                                                           |
| ----------------------- | ------------------------------------------------------------------ |
| `npm run dev`           | Servidor con recarga automática (`tsx watch`) y `.env` si existe   |
| `npm run build`         | Compila `src/` a `dist/`                                           |
| `npm start`             | Ejecuta la versión compilada                                       |
| `npm test`              | Tests unitarios                                                    |
| `npm run test:coverage` | Tests con cobertura (falla si baja del 90 %)                       |
| `npm run typecheck`     | Verificación de tipos sin compilar                                 |
| `npm run lint`          | ESLint con reglas estrictas basadas en tipos                       |
| `npm run format:check`  | Verifica el formato (Prettier)                                     |
| `npm run validate`      | Todo lo anterior: lo mismo que ejecuta el CI                       |
| `npm run smoke`         | Smoke test contra `BASE_URL` (por defecto `http://localhost:3000`) |

Infraestructura: `cd infra && npm ci && npm run validate` (202 tests con mocks, sin AWS).

### Variables de entorno

Validadas al arrancar con zod: si alguna es inválida, la app no inicia e indica cuál falló.

| Variable       | Valores                                                            | Por defecto   |
| -------------- | ------------------------------------------------------------------ | ------------- |
| `NODE_ENV`     | `development` · `test` · `staging` · `production`                  | `development` |
| `HOST`         | interfaz de escucha (`0.0.0.0` en contenedores)                    | `0.0.0.0`     |
| `PORT`         | 1–65535                                                            | `3000`        |
| `LOG_LEVEL`    | `fatal` · `error` · `warn` · `info` · `debug` · `trace` · `silent` | `info`        |
| `SERVICE_NAME` | nombre lógico en cada línea de log                                 | `hello-api`   |
| `APP_VERSION`  | versión desplegada (en AWS: SHA del commit)                        | `local`       |

No hay secretos: la API no los necesita. Si en el futuro hicieran falta, irían en AWS Secrets
Manager referenciados desde la task definition (ver [NOTES.md](NOTES.md#manejo-de-configuración)).

---

## Calidad

| Verificación          | Herramienta                                                                       | Dónde corre        |
| --------------------- | --------------------------------------------------------------------------------- | ------------------ |
| Tipos                 | `tsc --noEmit` (strict, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`) | local y CI         |
| Lint                  | ESLint strict + type-checked                                                      | local y CI         |
| Formato               | Prettier                                                                          | local y CI         |
| Tests API             | Vitest: 38 tests, cobertura 100 %                                                 | local y CI         |
| Tests infraestructura | Vitest + mocks de Pulumi: 202 tests                                               | local y CI         |
| Imagen                | build + healthcheck + usuario no-root + smoke                                     | CI                 |
| Entorno desplegado    | smoke test contra la URL del ALB                                                  | pipeline de deploy |

---

## Logging en producción

### Recorrido de un log

```
Aplicación (pino)  ──JSON por línea──▶  stdout del contenedor
                                              │  driver awslogs (modo non-blocking, buffer 25 MB)
                                              ▼
                              CloudWatch Logs: /ecs/hello-api-<entorno>
                              stream: hello-api/api/<task-id>
                              retención: 14 días (staging) · 90 días (prod)
```

- **La app solo escribe en stdout** (12-factor): no gestiona archivos, rotación ni envío. El
  agente de ECS los entrega a CloudWatch. El mismo binario funciona igual en local, en Docker y
  en AWS.
- **Modo `non-blocking`**: si CloudWatch se ralentiza, la app sigue respondiendo; los logs se
  acumulan en un buffer en memoria (solo se perderían si el buffer de 25 MB se llenara).
- **Retención explícita** en el log group: sin ella, CloudWatch guarda los logs para siempre y
  el costo crece sin límite.

### Formato

Una línea JSON por evento, apta para búsqueda y métricas sin parsers adicionales:

```json
{
  "level": "info",
  "time": "2026-11-28T10:15:30.123Z",
  "service": "hello-api",
  "env": "production",
  "version": "9bdac22f…",
  "requestId": "3f1c2a8e-…",
  "res": { "statusCode": 200 },
  "responseTime": 1.8,
  "message": "request completed"
}
```

| Campo                       | Propósito                                                                 |
| --------------------------- | ------------------------------------------------------------------------- |
| `level`                     | Nivel como texto (`info`, `error`…), no como número                       |
| `time`                      | ISO 8601 en UTC                                                           |
| `service`, `env`, `version` | Presentes en todas las líneas: filtran por servicio, entorno y despliegue |
| `requestId`                 | Correlación de todas las líneas de una misma petición                     |
| `message`                   | Texto del evento (clave estándar en CloudWatch y otras plataformas)       |

Cada petición genera dos líneas con el mismo `requestId`: `incoming request` (con `req.method`
y `req.url`) y `request completed` (con `res.statusCode` y `responseTime` en ms).

En desarrollo (`NODE_ENV=development`) los logs se muestran legibles con `pino-pretty`; en
tests están desactivados.

### Correlación de peticiones

- Si el cliente (o un proxy) envía `x-request-id` válido (`[A-Za-z0-9._-]`, máximo 128
  caracteres), se reutiliza; si no, se genera un UUID v4. Los valores inválidos se descartan
  (evita inyección de contenido en los logs).
- El ID se devuelve en el header `x-request-id` y en el cuerpo de las respuestas de error, así
  un usuario puede reportarlo y soporte encuentra la traza exacta.

### Protección de datos sensibles

- **Redacción**: los headers `authorization`, `cookie`, `set-cookie` y `x-api-key` se
  reemplazan por `[REDACTED]` antes de escribirse.
- **Errores 5xx**: el detalle (stack, mensajes internos) va solo al log; el cliente recibe un
  mensaje genérico con el `requestId`.
- ESLint prohíbe `console.log` en el código de la app: todo pasa por el logger estructurado.

### Ruido controlado

`GET /health` registra solo con nivel `warn` o superior: el ALB y el healthcheck del contenedor
lo consultan cada pocos segundos y, de otro modo, dominarían el volumen (y el costo) de logs.

### Consultas útiles (CloudWatch Logs Insights)

```sql
-- Errores de las últimas horas
fields @timestamp, requestId, message, err.message
| filter level = "error"
| sort @timestamp desc

-- Toda la traza de una petición reportada por un usuario
fields @timestamp, level, message
| filter requestId = "3f1c2a8e-…"
| sort @timestamp asc

-- Latencia p95 y volumen por versión desplegada (compara antes y después de un deploy)
filter message = "request completed"
| stats pct(responseTime, 95) as p95_ms, count(*) as peticiones by version

-- Respuestas 5xx por versión
filter res.statusCode >= 500
| stats count(*) as errores by version
```

Desde la terminal: `aws logs tail /ecs/hello-api-staging --follow --format short`.
