# Despliegue y operación

Guía para desplegar hello-api en AWS. Las secciones 1 a 3 se ejecutan **una sola vez**; la
sección 4 es el flujo habitual de cada despliegue.

- [Visión general](#visión-general)
- [0. Requisitos](#0-requisitos)
- [1. Bootstrap de AWS (una vez)](#1-bootstrap-de-aws-una-vez)
- [2. Configurar Bitbucket (una vez)](#2-configurar-bitbucket-una-vez)
- [3. Integración continua](#3-integración-continua)
- [4. Desplegar](#4-desplegar)
- [5. Verificar](#5-verificar)
- [6. Rollback](#6-rollback)
- [7. Operación](#7-operación)
- [8. Solución de problemas](#8-solución-de-problemas)

---

## Visión general

```
                   ┌─────────────── una vez (administrador) ────────────────┐
                   │  pulumi up  hello-api-bootstrap/shared                  │
                   │    → proveedor OIDC de Bitbucket                        │
                   │    → ECR "hello-api" (compartido)                       │
                   │    → por entorno: permissions boundary + BitbucketDeployRole-<env>
                   └─────────────────────────────────────────────────────────┘

 push / PR ──▶ CI (sin AWS): API · Infra (mocks) · Docker + smoke

 Run pipeline "deploy" ──▶ CI ──▶ Deploy a staging ──[clic manual]──▶ Deploy a producción
                                   │ OIDC → BitbucketDeployRole-staging   │ OIDC → BitbucketDeployRole-prod
                                   │ build + push ECR (tag = SHA)         │ misma imagen (no se reconstruye)
                                   │ pulumi up hello-api/staging          │ pulumi up hello-api/prod
                                   │ smoke test contra el ALB             │ smoke test contra el ALB
```

**¿Por qué un stack bootstrap separado?** El pipeline no puede crear el rol con el que se
autentica, ni el repositorio ECR al que sube la imagen antes de ejecutar `pulumi up`. Esos
recursos se crean una vez, con permisos de administrador, y a partir de ahí el pipeline opera
con permisos mínimos.

| Stack                                 | Qué contiene                               | Quién lo aplica      |
| ------------------------------------- | ------------------------------------------ | -------------------- |
| `hello-api-bootstrap/shared`          | OIDC, ECR, boundaries, roles de despliegue | Administrador, 1 vez |
| `hello-api/staging`, `hello-api/prod` | VPC, SGs, roles de tarea, ALB, ECS, logs   | Pipeline de deploy   |

---

## 0. Requisitos

| Necesitas            | Detalle                                                                                                         |
| -------------------- | --------------------------------------------------------------------------------------------------------------- |
| Cuenta de AWS        | Credenciales de administrador **solo** para el bootstrap                                                        |
| Pulumi Cloud         | Organización (aquí `maurog-castros-gmail-com-org`) y un access token                                            |
| Bitbucket            | Repositorio con **verificación en dos pasos** activa en la cuenta (Bitbucket la exige para habilitar Pipelines) |
| Herramientas locales | Node.js 24, Pulumi CLI ≥ 3.278, AWS CLI v2                                                                      |

---

## 1. Bootstrap de AWS (una vez)

### 1.1 Obtener los UUID de Bitbucket

En **Repository settings → Pipelines → OpenID Connect**:

- _Workspace UUID_ y _Repository UUID_ → ya están en
  [`infra/bootstrap/Pulumi.shared.yaml`](../infra/bootstrap/Pulumi.shared.yaml).

En **Repository settings → Pipelines → Deployments** (existen tras habilitar Pipelines):

- UUID de los environments **Staging** y **Production**. También se pueden leer con la API:

  ```bash
  curl -s -u "<usuario>:<app-password>" \
    "https://api.bitbucket.org/2.0/repositories/maurocastro/devopschallenge/environments" \
    | jq '.values[] | {name, uuid}'
  ```

Agrégalos al stack (los stacks de la app se llaman `staging` y `prod`):

```yaml
# infra/bootstrap/Pulumi.shared.yaml
config:
  hello-api-bootstrap:deployEnvironments:
    staging: '{uuid-del-environment-Staging}'
    prod: '{uuid-del-environment-Production}'
```

Si falta este dato, el programa se detiene con un mensaje que indica dónde obtenerlo.

### 1.2 Aplicar el bootstrap

```bash
# Credenciales de administrador (perfil o SSO): solo para este paso.
export AWS_PROFILE=admin
pulumi login

cd infra
npm ci
npm run build                      # Pulumi ejecuta el JavaScript compilado (bin/)
pulumi preview --cwd bootstrap --stack maurog-castros-gmail-com-org/shared
pulumi up      --cwd bootstrap --stack maurog-castros-gmail-com-org/shared
```

### 1.3 Anotar los outputs

```bash
pulumi stack output --cwd bootstrap --stack maurog-castros-gmail-com-org/shared
```

| Output                   | Uso                                                        |
| ------------------------ | ---------------------------------------------------------- |
| `deployRoleArns.staging` | Variable `AWS_ROLE_ARN` del deployment **Staging**         |
| `deployRoleArns.prod`    | Variable `AWS_ROLE_ARN` del deployment **Production**      |
| `ecrRepositoryUrl`       | Lo leen automáticamente el pipeline y los stacks de la app |

A partir de aquí **no se necesitan más credenciales de administrador**.

---

## 2. Configurar Bitbucket (una vez)

### 2.1 Habilitar Pipelines

**Repository settings → Pipelines → Settings → Enable Pipelines.** Requiere que la cuenta
tenga verificación en dos pasos y que exista `bitbucket-pipelines.yml` en el repositorio.

### 2.2 Token de Pulumi Cloud

En Pulumi Cloud: **Settings → Access tokens → Create token** (token de organización o de
equipo con acceso a los stacks de hello-api).

### 2.3 Variables

**Repository settings → Pipelines → Repository variables:**

| Variable              | Valor                          | Secured |
| --------------------- | ------------------------------ | :-----: |
| `PULUMI_ACCESS_TOKEN` | token del paso 2.2             |   ✅    |
| `PULUMI_ORG`          | `maurog-castros-gmail-com-org` |         |
| `AWS_REGION`          | `us-east-1`                    |         |

**Repository settings → Pipelines → Deployments → (environment) → Variables:**

| Environment | Variable       | Valor                           |
| ----------- | -------------- | ------------------------------- |
| Staging     | `AWS_ROLE_ARN` | output `deployRoleArns.staging` |
| Production  | `AWS_ROLE_ARN` | output `deployRoleArns.prod`    |

> No se configura ninguna access key de AWS: las credenciales se obtienen en cada paso de
> deploy mediante OIDC y caducan en 1 hora.

---

## 3. Integración continua

Automática, sin credenciales de AWS:

| Disparador            | Qué valida                                                                                             |
| --------------------- | ------------------------------------------------------------------------------------------------------ |
| Push a cualquier rama | API (typecheck, lint, formato, tests) · Infra (tests con mocks) · Docker (build + healthcheck + smoke) |

- **Pull requests:** el PR muestra el resultado del CI del último commit de su rama.
- **`main`:** el CI vuelve a ejecutarse tras cada merge.
- No se usa el disparador `pull-requests` de Bitbucket: junto con el de push lanzaría 6 pasos
  simultáneos y el plan gratuito admite 5 por cuenta (ver [NOTES.md](NOTES.md#otras-decisiones-técnicas)).

Los resultados de los tests aparecen en la pestaña **Tests** de cada ejecución (JUnit).

---

## 4. Desplegar

1. **Pipelines → Run pipeline**, rama `main`, pipeline **custom: deploy**.
2. Se ejecuta el CI completo. Si falla, no se despliega nada.
3. **Deploy a staging** (automático tras el CI):
   - Asume `BitbucketDeployRole-staging` vía OIDC.
   - Construye la imagen y la publica en ECR con tag = SHA del commit (si ya existe, la
     reutiliza: los tags son inmutables).
   - `pulumi up` del stack `staging` y espera a que el servicio ECS quede estable.
   - Smoke test contra la URL pública del ALB.
4. Valida staging (URL en el log del paso o en `pulumi stack output albUrl`).
5. **Deploy a producción**: botón **Deploy** del paso (aprobación manual).
   - Solo se permite desde `main`.
   - Despliega **la misma imagen** validada en staging (no se reconstruye).

> Despliegues sin downtime: ECS arranca las tareas nuevas junto a las actuales
> (`minimumHealthyPercent: 100`, `maximumPercent: 200`) y solo retira las antiguas cuando las
> nuevas pasan el health check del ALB.

### Desplegar desde local (excepcional)

Útil cuando el pipeline no puede ejecutarse (por ejemplo, sin minutos de build). Antes de
lanzar el pipeline también conviene un `pulumi preview` local: detecta errores de validación
de AWS sin crear recursos ni consumir minutos.

Con credenciales que puedan asumir el rol del entorno:

```bash
cd infra && npm ci && npm run build
pulumi config set imageTag <sha-existente-en-ecr> --stack maurog-castros-gmail-com-org/staging
pulumi up --stack maurog-castros-gmail-com-org/staging
```

---

## 5. Verificar

```bash
cd infra
pulumi stack output --stack maurog-castros-gmail-com-org/staging
```

| Output                          | Ejemplo / uso                                      |
| ------------------------------- | -------------------------------------------------- |
| `albUrl`                        | `http://hello-api-staging-alb-….elb.amazonaws.com` |
| `healthCheckUrl`                | `…/health`                                         |
| `imageUri`                      | imagen desplegada (`…/hello-api:<sha>`)            |
| `clusterName`, `ecsServiceName` | para comandos `aws ecs`                            |
| `logGroupName`                  | `/ecs/hello-api-staging`                           |
| `capacityProvider`              | `FARGATE_SPOT` (staging) · `FARGATE` (prod)        |

```bash
URL=$(pulumi stack output albUrl --stack maurog-castros-gmail-com-org/staging)
curl -i "$URL/health"
node ../scripts/smoke-test.mjs "$URL"
aws logs tail /ecs/hello-api-staging --follow --format short
aws ecs describe-services --cluster hello-api-staging-cluster \
  --services hello-api-staging-service --query 'services[0].deployments'
```

---

## 6. Rollback

### Automático

El servicio tiene **deployment circuit breaker con rollback**: si las tareas nuevas no quedan
sanas (no arrancan o no pasan el health check), ECS vuelve solo a la versión anterior y
`pulumi up` falla, por lo que el pipeline queda en rojo.

### Manual (volver a una versión anterior)

Las imágenes son inmutables y se conservan las últimas 30, así que basta con volver a desplegar
un commit anterior:

- **Desde Bitbucket:** _Run pipeline → custom: deploy_ sobre el commit anterior (la imagen ya
  existe en ECR y se reutiliza).
- **Desde local:** `pulumi config set imageTag <sha-anterior>` + `pulumi up` en el stack.

---

## 7. Operación

| Tarea                     | Cómo                                                                                                      |
| ------------------------- | --------------------------------------------------------------------------------------------------------- |
| Escalar                   | Cambiar `hello-api:desiredCount` en `Pulumi.<env>.yaml` y desplegar                                       |
| Cambiar CPU / memoria     | `cpu` / `memory` (solo combinaciones válidas de Fargate: se validan)                                      |
| Cambiar retención de logs | `logRetentionDays` (solo valores admitidos por CloudWatch)                                                |
| Ver logs                  | `aws logs tail /ecs/hello-api-<env> --follow`                                                             |
| Reiniciar tareas          | `aws ecs update-service --cluster … --service … --force-new-deployment`                                   |
| Agregar un entorno        | Nuevo `Pulumi.<env>.yaml`, nuevo environment en Bitbucket y su UUID en `deployEnvironments` del bootstrap |
| Destruir staging          | `pulumi destroy --stack …/staging`                                                                        |
| Destruir prod             | Primero `albDeletionProtection: false` + `pulumi up` (protección deliberada)                              |

Todos los cambios de infraestructura pasan por Git y por el pipeline: no se modifican recursos a
mano en la consola (Pulumi revertiría el cambio y, en `appTaskRole`, las políticas agregadas
manualmente se eliminan automáticamente).

---

## 8. Solución de problemas

| Síntoma                                                                     | Causa probable / solución                                                                                                                                                                                                                                           |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Se necesita la verificación en dos pasos para habilitar Pipelines"         | Activar 2FA en la cuenta de Atlassian (requisito de Bitbucket)                                                                                                                                                                                                      |
| `Enable Pipelines` deshabilitado                                            | Falta `bitbucket-pipelines.yml` válido en el repositorio                                                                                                                                                                                                            |
| 2FA activado pero Pipelines lo sigue pidiendo                               | Bitbucket envía un correo para terminar la activación: confirmar el enlace del correo                                                                                                                                                                               |
| Pasos en `FAILED` con 0 s: `Account concurrency limit of 5 exceeded`        | Límite de 5 pasos simultáneos del plan gratuito (otras ejecuciones en curso). No es un fallo del código: volver a ejecutar cuando terminen                                                                                                                          |
| Paso `HALTED` con motivo `allowance_exceeded`                               | Minutos de build del mes agotados: comprar minutos (_Workspace settings → Plan details_) o esperar el mes siguiente. Mientras tanto, desplegar desde local (sección 4). El paso retenido solo se reanuda con _Resume_ manual                                        |
| `AccessDenied … is not authorized to perform: <acción>` durante `pulumi up` | Al rol de despliegue le falta esa acción exacta: agregarla en `infra/src/bootstrap/policies.ts` (en la sentencia que corresponda: lectura o escritura acotada) y aplicar el bootstrap. Nunca ampliar a `servicio:*`                                                 |
| `Run pipeline` responde `400 Bad request` en una rama                       | La rama no contiene `bitbucket-pipelines.yml` (se creó antes de agregarlo): integrar `main` en la rama                                                                                                                                                              |
| `No hay token OIDC: el paso debe declarar 'oidc: true'`                     | El paso de deploy perdió `oidc: true` en el YAML                                                                                                                                                                                                                    |
| `Not authorized to perform sts:AssumeRoleWithWebIdentity`                   | Comparar los claims que imprime el paso de deploy (`aud`, `sub`) con la relación de confianza del rol: `AWS_ROLE_ARN` de otro entorno, UUID del environment distinto en `deployEnvironments` o formato de `sub` incorrecto (debe ser `{repo}:{environment}:{step}`) |
| `Producción solo se despliega desde main`                                   | Guarda deliberada: ejecutar el pipeline sobre `main`                                                                                                                                                                                                                |
| `La imagen <sha> no existe en ECR`                                          | Desplegar ese commit primero a staging (prod no reconstruye)                                                                                                                                                                                                        |
| `deployEnvironments: es obligatorio…`                                       | Completar los UUID en `Pulumi.shared.yaml` (sección 1.1)                                                                                                                                                                                                            |
| `Stack 'staging' is missing configuration value 'imageTag'`                 | Normal en local: el pipeline lo define con el SHA                                                                                                                                                                                                                   |
| `AccessDenied … iam:CreateRole`                                             | El rol creado no lleva el permissions boundary (protección deliberada)                                                                                                                                                                                              |
| `pulumi up` espera mucho y falla en el servicio ECS                         | Las tareas no quedan sanas: revisar `aws logs tail` y el health check; el circuit breaker ya revirtió                                                                                                                                                               |
| Smoke test falla justo después del primer deploy                            | Propagación DNS del ALB nuevo (el script espera hasta 5 min)                                                                                                                                                                                                        |
| `CannotPullContainerError` en las tareas                                    | Imagen inexistente o sin salida a ECR (NAT / endpoint S3 / SG 443)                                                                                                                                                                                                  |
