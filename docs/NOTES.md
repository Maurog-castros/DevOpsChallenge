# Notas técnicas

Decisiones de diseño, su justificación (y la alternativa descartada), riesgos conocidos,
mejoras pendientes y la lista de extras implementados.

- [Modelo de red](#modelo-de-red)
- [Decisiones de IAM](#decisiones-de-iam)
- [Manejo de configuración](#manejo-de-configuración)
- [Otras decisiones técnicas](#otras-decisiones-técnicas)
- [Riesgos conocidos](#riesgos-conocidos)
- [Lecciones del primer despliegue real](#lecciones-del-primer-despliegue-real)
- [Mejoras pendientes](#mejoras-pendientes)
- [Extras implementados](#extras-implementados)

---

## Modelo de red

```
VPC 10.10.0.0/16 (staging) · 10.20.0.0/16 (prod) — DNS support + hostnames
│
├── us-east-1a
│   ├── Pública  10.x.0.0/20   ALB · NAT Gateway A        ruta 0.0.0.0/0 → Internet Gateway
│   └── Privada  10.x.32.0/20  tareas ECS                 ruta 0.0.0.0/0 → NAT A
├── us-east-1b
│   ├── Pública  10.x.16.0/20  ALB · (NAT B solo en prod) ruta 0.0.0.0/0 → Internet Gateway
│   └── Privada  10.x.48.0/20  tareas ECS                 ruta 0.0.0.0/0 → NAT B (prod) / NAT A (staging)
│
├── Endpoint gateway S3 (tablas privadas) — solo s3:GetObject sobre el bucket de capas de ECR
├── VPC Flow Logs (ALL) → CloudWatch /vpc/hello-api-<env>-flow-logs
└── Security group por defecto sin reglas
```

| Decisión                                               | Por qué                                                                                                                                        | Alternativa descartada                                                                         |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 2 AZs, subredes públicas y privadas                    | El ALB exige 2 AZs; las tareas no deben ser alcanzables desde internet                                                                         | Tareas en subredes públicas con IP pública (más barato, pero expuestas)                        |
| Subredes `/20` calculadas por función pura             | Cambiar `vpcCidr` recalcula todo sin solapamientos; queda la mitad del rango libre para otra AZ o bases de datos                               | CIDRs escritos a mano por stack (propenso a errores)                                           |
| `mapPublicIpOnLaunch: false` en **todas** las subredes | Nada recibe IP pública por accidente; el ALB gestiona sus IPs                                                                                  | Valor por defecto en subredes públicas                                                         |
| NAT único en staging, uno por AZ en prod               | Staging prioriza costo (~32 USD/mes por NAT); en prod la caída de una AZ no deja sin salida a la otra                                          | NAT por AZ siempre / solo VPC endpoints (sin NAT la app no podría llamar a servicios externos) |
| Una tabla de rutas privada por AZ                      | Permite que cada AZ use su propio NAT en prod                                                                                                  | Una tabla privada compartida                                                                   |
| Endpoint **gateway** de S3                             | Gratis; las capas de ECR se descargan sin pasar por el NAT (ahorro y sin salir a internet). Su política solo permite el bucket de capas de ECR | Endpoints **interface** de ECR/Logs (~7 USD/mes c/u por AZ): mejora pendiente                  |
| VPC Flow Logs `ALL`                                    | Auditoría y forense de conexiones aceptadas y rechazadas                                                                                       | Sin flow logs / solo `REJECT`                                                                  |
| SG por defecto sin reglas                              | CIS AWS Benchmark 5.4: asignarlo por error no abre nada                                                                                        | Dejarlo como lo crea AWS                                                                       |
| Network ACLs por defecto                               | El control de tráfico se hace con security groups (stateful, por recurso)                                                                      | NACLs restrictivas: duplican reglas y son difíciles de mantener                                |

### Matriz de security groups

| Origen → Destino            | Puerto                 | Permitido | Motivo                                                                |
| --------------------------- | ---------------------- | :-------: | --------------------------------------------------------------------- |
| Internet → ALB              | 80/tcp                 |    ✅     | Único punto de entrada público                                        |
| ALB → ECS                   | `containerPort` (3000) |    ✅     | Tráfico y health checks (regla por **referencia al SG**, no por CIDR) |
| Internet → ECS              | cualquiera             |    ❌     | Sin regla; además las tareas no tienen IP pública                     |
| ECS → AWS (ECR, Logs, S3)   | 443/tcp                |    ✅     | Única salida de las tareas                                            |
| ECS → cualquier otro puerto | —                      |    ❌     | Una app comprometida no puede abrir SSH, bases externas, etc.         |
| Cualquiera → puerto 22      | 22                     |    ❌     | No existe SSH: imagen distroless sin shell                            |

Las reglas son recursos independientes (`SecurityGroupIngressRule` / `EgressRule`) con
descripción, sin reglas en línea, y Pulumi elimina la regla de salida "allow all" que AWS crea
por defecto. Los tests con mocks verifican sobre **el programa completo** que no exista ingress
a ECS desde `0.0.0.0/0`, que ninguna regla incluya el puerto 22 (ni por rango ni con protocolo
`-1`) y que las tareas no tengan IP pública.

---

## Decisiones de IAM

### Roles

| Rol                                    | Lo asume                                                                      | Permisos                                                                                   | Notas                                                                                                               |
| -------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `BitbucketDeployRole-<env>`            | Token OIDC de Bitbucket: `aud` = workspace y `sub` = `{repo}:{environment}:*` | Crear/modificar solo recursos `hello-api-<env>-*` en la región                             | Uno por entorno: staging no puede obtener credenciales de prod                                                      |
| `hello-api-<env>-ecsTaskExecutionRole` | `ecs-tasks.amazonaws.com` desde esta cuenta                                   | Descargar la imagen **solo** del repositorio de la app y escribir **solo** en su log group | Reemplaza `AmazonECSTaskExecutionRolePolicy` (que permite cualquier repositorio y log group)                        |
| `hello-api-<env>-appTaskRole`          | `ecs-tasks.amazonaws.com` desde esta cuenta                                   | **Ninguno**                                                                                | La API no usa servicios de AWS; exclusividad forzada: políticas agregadas a mano se eliminan en el siguiente deploy |
| `hello-api-<env>-flow-logs`            | `vpc-flow-logs.amazonaws.com` desde esta cuenta                               | Escribir en su propio log group                                                            |                                                                                                                     |

### Principios aplicados

1. **Sin credenciales de larga duración.** El pipeline obtiene credenciales de 1 hora vía OIDC;
   no hay access keys en Bitbucket. _Alternativa descartada:_ usuario IAM con access keys en
   variables secured (rotación manual, riesgo de filtración).
2. **Aislamiento por entorno en la relación de confianza.** La condición `sub` incluye el UUID
   del deployment environment: un PR, una rama o el paso de staging no pueden asumir el rol de
   prod.
3. **Protección "confused deputy"** en los roles de servicio (`aws:SourceAccount` y
   `aws:SourceArn`): ningún otro cliente de AWS puede hacer que ECS o Flow Logs asuman estos
   roles.
4. **Permissions boundary obligatorio.** El rol de despliegue puede crear roles (los necesita
   la app), lo que normalmente permite escalar privilegios: crear un rol con más permisos y
   usarlo. Para evitarlo:
   - `iam:CreateRole` solo se permite si la petición incluye el boundary del entorno
     (`iam:PermissionsBoundary`); sin él, AWS la rechaza.
   - El boundary contiene exactamente lo que necesitan los roles de la app (descargar la imagen
     y escribir logs del entorno): los permisos efectivos de cualquier rol creado nunca lo
     superan, aunque su política diga `*:*`.
   - `iam:PassRole` solo hacia `ecs-tasks` y `vpc-flow-logs`.
5. **Denegaciones explícitas** (prevalecen sobre cualquier Allow): quitar el boundary de un
   rol, modificar o borrar las políticas de boundary y de despliegue, crear usuarios o access
   keys, adjuntar políticas gestionadas (p. ej. `AdministratorAccess`) y operar fuera de la
   región.
6. **Nunca `AdministratorAccess` ni `*:*`.** Verificado por tests.

### Dónde aparece `Resource: "*"` y por qué

| Sentencia                           | Motivo                                                          | Mitigación                                                                   |
| ----------------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `ecr:GetAuthorizationToken`         | La API no admite permisos por recurso                           | Solo emite un token de login; el push/pull sigue acotado al repositorio      |
| Lectura (`Describe*`, `List*`)      | Pulumi necesita leer el estado real para calcular el diff       | Solo lectura y limitada a la región                                          |
| Red (EC2: VPC, subredes, SGs, NAT…) | La creación de recursos EC2 casi no admite permisos por recurso | Acciones explícitas (nunca `ec2:*` ni `RunInstances`) y limitada a la región |
| `ecs:RegisterTaskDefinition`        | No admite permisos por recurso                                  | Limitada a la región; `PassRole` sigue acotado a roles del entorno           |

La política de despliegue se verifica con tests: sin comodines de servicio (`ec2:*`), sin
referencias cruzadas entre staging y prod y dentro del límite de 6 144 caracteres de IAM.

---

## Manejo de configuración

### Aplicación (12-factor)

- Toda la configuración llega por **variables de entorno** y se valida al arrancar con **zod**
  (`src/config.ts`): si una variable es inválida, el proceso no inicia y el error indica cuál
  (fail fast). El objeto resultante es inmutable.
- En local: `.env` opcional (ignorado por Git; solo se versiona `.env.example` documentado).
- En AWS: `environment` de la task definition, definido por Pulumi (`NODE_ENV`, `PORT`,
  `LOG_LEVEL`, `SERVICE_NAME`, `APP_VERSION` = SHA del commit).
- **Secretos:** hoy no hay ninguno. Si se necesitaran, el patrón es:
  1. Guardar el secreto en AWS Secrets Manager (o SSM Parameter Store `SecureString`).
  2. Referenciarlo en `secrets` de la task definition (nunca en `environment`).
  3. Dar `secretsmanager:GetSecretValue` sobre ese ARN al `ecsTaskExecutionRole` **y** al
     permissions boundary del entorno.
- Nada sensible en la imagen: `.dockerignore` excluye `.env*`, `.git`, tests y configuración.

### Infraestructura

- Configuración por stack en `Pulumi.<stack>.yaml` (versionada, sin secretos), con esquema
  declarado en `Pulumi.yaml` y validación de reglas de negocio con zod al inicio del programa:
  combinaciones CPU/memoria de Fargate, retenciones válidas de CloudWatch, CIDR, nombres que
  respetan los límites de AWS, booleanos estrictos (`"true"`/`"false"`).
- La región usa la clave estándar `aws:region`.
- `imageTag` **no** se versiona: el pipeline lo define en cada despliegue con el SHA del commit
  (`pulumi config set` en la copia de trabajo del runner). `latest` está prohibido.

| Clave                   | staging      | prod                                                    |
| ----------------------- | ------------ | ------------------------------------------------------- |
| `cpu` / `memory`        | 256 / 512    | 512 / 1024                                              |
| `desiredCount`          | 1            | 2                                                       |
| `logRetentionDays`      | 14           | 90                                                      |
| `vpcCidr`               | 10.10.0.0/16 | 10.20.0.0/16 (sin solapamiento: permite peering futuro) |
| `natGateways`           | `single`     | `perAz`                                                 |
| `useFargateSpot`        | `true`       | `false`                                                 |
| `albDeletionProtection` | `false`      | `true`                                                  |

- **Estado** en Pulumi Cloud (cifrado, con historial y bloqueo de concurrencia).
  _Alternativa descartada:_ backend S3 + KMS (más control, pero hay que crear y operar el bucket).

---

## Otras decisiones técnicas

| Decisión                                              | Por qué                                                                                                                                                                 | Alternativa descartada                                                                                           |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Fastify                                               | Alto rendimiento, esquemas de respuesta, logger pino integrado, `inject()` para tests sin red                                                                           | Express (sin esquemas ni logger estructurado nativo)                                                             |
| Imagen distroless no-root                             | Sin shell, sin gestor de paquetes, sin curl: superficie de ataque mínima; 55 MB comprimida                                                                              | `node:alpine` (incluye shell y apk)                                                                              |
| Digests fijados (imágenes base y CI)                  | Builds reproducibles e inmunes a cambios silenciosos de tags                                                                                                            | Tags flotantes                                                                                                   |
| Pulumi ejecuta JavaScript compilado                   | ESM + TypeScript 6 sin depender del ts-node integrado; lo que se testea es lo que se despliega                                                                          | ts-node de Pulumi                                                                                                |
| Componentes Pulumi (`Network`, `Security`, `Compute`) | Árbol de recursos legible y módulos testeables por separado                                                                                                             | Un único archivo con todos los recursos                                                                          |
| ECR compartido entre entornos                         | _Build once, deploy many_: prod despliega exactamente la imagen validada en staging                                                                                     | Un repositorio y un build por entorno                                                                            |
| Tags inmutables (= SHA)                               | Trazabilidad commit ↔ imagen ↔ despliegue; imposible sobrescribir una versión                                                                                           | Tags mutables / `latest`                                                                                         |
| Circuit breaker + `waitForSteadyState`                | Rollback automático y pipeline en rojo si el despliegue falla                                                                                                           | Despliegue "fire and forget"                                                                                     |
| X86_64                                                | Los runners de Bitbucket son x86: build nativo y rápido                                                                                                                 | ARM64/Graviton (~20 % más barato, requiere build multi-arquitectura)                                             |
| CI solo en push (disparador `default`)                | Un pipeline por push (3 pasos) respeta el límite de 5 pasos simultáneos del plan gratuito; los PR muestran el CI de su último commit y `main` se valida tras cada merge | Push + `pull-requests` (validaba el resultado del merge, pero sumaba 6 pasos y una ejecución fallaba por límite) |

---

## Riesgos conocidos

| Riesgo                                                                      | Impacto                                                                                              | Mitigación actual / motivo para aceptarlo                                                                               |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| **HTTP sin TLS** en el ALB                                                  | Tráfico en claro entre cliente y ALB                                                                 | La API no maneja datos sensibles; HTTPS requiere dominio + ACM (mejora prioritaria)                                     |
| Sin WAF                                                                     | Sin protección ante bots, inyecciones o abuso de capa 7                                              | `dropInvalidHeaderFields`; superficie mínima (2 endpoints GET)                                                          |
| Sin autoscaling                                                             | Picos de tráfico pueden degradar el servicio                                                         | 2 tareas en prod en 2 AZs; escalado manual vía `desiredCount`                                                           |
| Sin alarmas                                                                 | Un fallo sostenido podría no detectarse a tiempo                                                     | Container Insights y logs estructurados disponibles; alarmas como mejora prioritaria                                    |
| NAT único en staging                                                        | Si cae su AZ, staging pierde salida a internet                                                       | Aceptado por costo; prod tiene un NAT por AZ                                                                            |
| FARGATE_SPOT en staging                                                     | AWS puede interrumpir tareas con 2 minutos de aviso                                                  | Aceptado en staging; prod usa FARGATE on-demand                                                                         |
| Token estático de Pulumi Cloud en Bitbucket                                 | Si se filtra, permite leer/modificar el estado                                                       | Variable _secured_; mejora: OIDC entre Bitbucket y Pulumi Cloud                                                         |
| Permisos EC2/ELB del rol de despliegue acotados por región y no por recurso | Dentro de la región podría modificar otros recursos de red de la cuenta                              | Acciones explícitas, denegaciones, boundary; cuenta dedicada como mejora                                                |
| Target groups con `Resource: …targetgroup/*`                                | El rol puede modificar target groups ajenos en la región                                             | Necesario por el nombre autogenerado (permite reemplazo sin downtime)                                                   |
| Bootstrap aplicado a mano por un administrador                              | Paso manual con privilegios elevados                                                                 | Ocurre una sola vez; todo lo demás lo hace el pipeline con permisos mínimos                                             |
| Logs en modo `non-blocking`                                                 | Si CloudWatch no responde y el buffer (25 MB) se llena, se pierden logs                              | Se prioriza disponibilidad de la API sobre completitud de logs                                                          |
| Sin ECS Exec                                                                | No se puede abrir una sesión dentro del contenedor                                                   | Deliberado (distroless sin shell); diagnóstico vía logs y métricas                                                      |
| Deployment permissions de Bitbucket no disponibles (plan gratuito)          | Cualquiera con acceso de escritura podría disparar el deploy                                         | Guarda en el script: prod solo desde `main`; aprobación manual del paso                                                 |
| Minutos de build y concurrencia del plan gratuito (5 pasos simultáneos)     | Ejecuciones en paralelo (p. ej. dos pushes seguidos) pueden fallar por límite sin ejecutar el código | Un solo disparador por push, `max-time` de 15 min por paso y caché de npm; reintentar al terminar las otras ejecuciones |
| Sin validación del resultado del merge antes de fusionar                    | Un PR verde podría romper `main` si `main` cambió entretanto                                         | El CI se ejecuta en `main` tras cada merge; integrar `main` en la rama antes de fusionar si está desactualizada         |
| Imágenes base con CVEs nuevos                                               | Vulnerabilidades descubiertas tras el build                                                          | Escaneo al subir a ECR; digests fijados (actualización deliberada)                                                      |

---

## Lecciones del primer despliegue real

Problemas que los tests con mocks **no podían detectar** (los mocks no validan reglas de AWS
ni el contenido real de los tokens) y que aparecieron al desplegar staging por primera vez.
Cada uno quedó corregido, con un test que impide la regresión.

| #   | Síntoma                                                                     | Causa                                                                                                                | Corrección                                                                                                                                                                                              |
| --- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `Not authorized to perform sts:AssumeRoleWithWebIdentity`                   | El `sub` real de Bitbucket es `{repo}:{environment}:{step}`; la confianza esperaba `{repo}{environment}:*` (sin `:`) | Patrón corregido. El script de deploy imprime los claims del token (nunca el token) para diagnosticar en segundos. Tests que evalúan la condición con la semántica de `StringLike` contra el `sub` real |
| 2   | `name '…-compute-tg-' plus 7 random chars is longer than maximum length 32` | El autonaming de Pulumi agrega 7 caracteres aleatorios y supera el límite de 32 de los target groups                 | Nombre determinista `<servicio>-<entorno>-tg<puerto>`, recortado si hiciera falta; un cambio de puerto genera otro nombre (reemplazo sin conflicto)                                                     |
| 3   | `not authorized to perform: ec2:GetSecurityGroupsForVpc` al crear el ALB    | `CreateLoadBalancer` invoca esa acción internamente y no está cubierta por `ec2:Describe*`                           | Agregada a la sentencia de **solo lectura** del rol de despliegue (sin ampliar escrituras)                                                                                                              |
| 4   | Paso de deploy `HALTED` (`allowance_exceeded`)                              | Minutos de build del plan gratuito agotados tras muchas ejecuciones en un día                                        | Despliegue completado desde local (procedimiento excepcional documentado); commits de solo infraestructura con `[skip ci]` cuando el pipeline de deploy ya ejecuta el CI                                |

**Conclusiones:**

- El **mínimo privilegio se ajusta con evidencia**: un permiso faltante produce un error que
  nombra la acción exacta; se agrega esa acción y nada más. La alternativa (`ec2:*`) habría
  funcionado al primer intento, pero viola el requisito de IAM granular.
- Antes de gastar una ejecución del pipeline, un **`pulumi preview` local contra AWS real**
  detecta errores de validación del provider (como el nombre del target group) sin crear nada.
- Los **datos de terceros se verifican con un caso real** (aquí, el formato del `sub` de
  Bitbucket) antes de codificarlos en políticas de seguridad.

## Mejoras pendientes

### Prioridad alta (antes de tráfico real)

1. **HTTPS**: certificado ACM + listener 443 + redirección 80 → 443 (requiere dominio en
   Route 53).
2. **Alarmas** en CloudWatch → SNS: 5xx del ALB, latencia p95, tareas sanas < deseadas,
   CPU/memoria, eventos de rollback del circuit breaker.
3. **Autoscaling** del servicio (target tracking por CPU o por peticiones por target).
4. **WAF** en el ALB con reglas gestionadas de AWS (Core rule set, IP reputation, rate limiting).

### Prioridad media

5. **OIDC entre Bitbucket y Pulumi Cloud** para eliminar el token estático.
6. **Escaneo mejorado** con Amazon Inspector (continuo, incluye dependencias npm) o Trivy en el CI
   con umbral de severidad.
7. **Renovate/Dependabot** para dependencias npm y digests de imágenes base.
8. **Access logs del ALB** a S3 (con retención y cifrado).
9. **Endpoints interface** de ECR (api, dkr) y CloudWatch Logs: tráfico de AWS sin NAT.
10. **Cuenta de AWS por entorno** (AWS Organizations): aislamiento total entre staging y prod.
11. **Deployment permissions** de Bitbucket (plan Premium) para restringir quién despliega a prod.
12. **Hooks pre-commit** (lint + formato + typecheck) con husky / lint-staged.

### Prioridad baja / optimización

13. **Graviton (ARM64)**: ~20 % menos costo con build multi-arquitectura.
14. **KMS propio** para ECR y CloudWatch Logs (auditoría de uso de llaves).
15. **Tracing distribuido** (OpenTelemetry → X-Ray) y métricas de aplicación (EMF).
16. **Despliegues blue/green o canary** (CodeDeploy) para validar con tráfico real parcial.

---

## Extras implementados

Todo lo que va más allá de lo exigido por el challenge, marcado `[EXTRA]` en código y commits.

### Fase 1 — API

- Configuración validada con zod (fail fast) e inmutable.
- Manejo centralizado de errores: 5xx sin filtrar detalles internos, códigos HTTP estándar.
- Request ID (`x-request-id`) validado, propagado y presente en logs y errores.
- Logs JSON con campos base (`service`, `env`, `version`), redacción de headers sensibles y
  `/health` silenciado.
- Apagado ordenado (SIGTERM/SIGINT) con tiempo máximo.
- Cobertura mínima del 90 % (real: 100 %), reportes JUnit en CI.
- ESLint estricto con información de tipos, Prettier, `.editorconfig`, `.gitattributes`.

### Fase 2 — Docker

- Runtime distroless sin shell; imágenes base fijadas por digest.
- `npm ci --ignore-scripts` (mitiga ataques de supply chain).
- Healthcheck en Node puro; etiquetas OCI (versión, commit, fecha).
- Compose endurecido como ECS: solo lectura, sin capacidades, `no-new-privileges`, límites de
  recursos, `stop_grace_period`, rotación de logs.
- Smoke test sin dependencias reutilizado en local, CI y post-deploy.

### Fase 3 — Infraestructura

- Stack bootstrap separado (OIDC, ECR compartido, roles por entorno).
- Permissions boundary obligatorio y denegaciones explícitas contra escalada de privilegios.
- Configuración de stacks validada con zod (Fargate, CloudWatch, CIDR, nombres, booleanos).
- VPC Flow Logs, endpoint S3 restringido a ECR, SG por defecto bloqueado.
- Salida de las tareas solo por HTTPS; exclusividad de políticas en `appTaskRole`.
- Contenedor no-root, solo lectura y sin capacidades en ECS; logs no bloqueantes.
- Circuit breaker con rollback, despliegue sin downtime, `waitForSteadyState`.
- FARGATE_SPOT en staging, protección contra borrado del ALB en prod, Container Insights.
- ECR con tags inmutables, escaneo al subir y ciclo de vida.
- Tags comunes (`Project`, `Environment`, `ManagedBy`) para costos y auditoría.
- Test del programa completo con los 5 controles de seguridad (202 tests en total).

### Fase 4 — CI/CD

- Pasos de CI en paralelo con `fail-fast`, ajustados al límite de concurrencia del plan.
- Smoke test contra el contenedor endurecido tras verificar `healthy` y usuario no-root.
- _Build once, deploy many_ con tags inmutables; prod sin reconstrucción.
- Guarda de rama para producción; smoke test posterior al deploy contra el ALB.
- Script de despliegue versionado con herramientas en versiones fijas; imagen de CI por digest;
  `max-time` y caché de npm.
