# DevOps Challenge — Cloud-Native Infrastructure & API Deployment

API en **TypeScript / Node.js 24** contenerizada con **Docker** (distroless, no-root),
desplegada en **AWS ECS Fargate** detrás de un **ALB** con **Pulumi**, y automatizada con
**Bitbucket Pipelines** (CI sin credenciales y despliegue manual con **OIDC**).

```
Internet ──80──▶ ALB (subredes públicas) ──3000──▶ ECS Fargate (subredes privadas, sin IP pública)
                                                     │ logs JSON → CloudWatch (con retención)
Bitbucket Pipelines ──OIDC──▶ BitbucketDeployRole-<env> ──▶ ECR + pulumi up
```

## Inicio rápido

```bash
npm ci && npm run dev                 # API en http://localhost:3000 (/health, /hello)
docker compose up --build -d          # o en contenedor, endurecido como en ECS
npm run smoke                         # smoke test contra la API
npm run validate                      # typecheck + lint + formato + tests (lo mismo que el CI)
```

## Documentación

| Documento                                | Contenido                                                       |
| ---------------------------------------- | --------------------------------------------------------------- |
| [docs/README.md](docs/README.md)         | Arquitectura, uso local, calidad y **logging en producción**    |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Bootstrap de AWS, configuración de Bitbucket, deploy y rollback |
| [docs/NOTES.md](docs/NOTES.md)           | Red, IAM, configuración, riesgos, mejoras pendientes y extras   |

## Estructura

| Ruta                                  | Qué contiene                                            |
| ------------------------------------- | ------------------------------------------------------- |
| `src/`, `test/`                       | API (Fastify) y sus tests (38, cobertura 100 %)         |
| `Dockerfile`, `docker-compose.yml`    | Imagen de producción y entorno local                    |
| `infra/`                              | Pulumi: red, seguridad, cómputo y bootstrap (202 tests) |
| `bitbucket-pipelines.yml`, `scripts/` | CI/CD, smoke test y script de despliegue                |
| `docs/`                               | Documentación                                           |
