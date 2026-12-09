/* =============================================================================
 * Contenido de la demo. Todo sale de los commits y PRs reales del repositorio:
 * https://bitbucket.org/maurocastro/devopschallenge
 * ========================================================================== */

const REPO = 'https://bitbucket.org/maurocastro/devopschallenge';

const HASHES = {
  '5a4419d': '5a4419d4aa4a11266d62db6525ab19fcc3e5f4d0',
  '6b96c7d': '6b96c7d14fd28ff41fb7fdbf0bc0a0886bf41558',
  '533d45a': '533d45a9e3874969fd2a90a5253e3fce90b7e1ae',
  a147249: 'a147249656c9aadd323e97baf1d9ee773fb6c75d',
  '471412c': '471412c72f466c4b3dae303fe5f7260f6324330d',
  '96d5d47': '96d5d47fca8273dc5f1518e7d477e98610f35b6c',
  ec50b02: 'ec50b027e4973cb48f7bb6faaef8812350a268b3',
  '0087390': '0087390cdab17bbca56434b92908e95dedff4554',
  '4f49ddb': '4f49ddb38dd2d35abb0f5287379e4619f17bdf11',
  '00df7c9': '00df7c94dfd808f6337655f4edf023b81880b4b9',
  d7c08c2: 'd7c08c2a21d7f28e2c21f548af59b3caaaea57df',
  '0aea585': '0aea585c1df970fe6f97609a2c9d3acffafac51a',
  '9bdac22': '9bdac223cd367fe0c60ff2fc86426884125bcf35',
  '5efd6e1': '5efd6e1949ad7851edb022772da8566155ae2500',
  cbecbe2: 'cbecbe291949b8da06fb1871b4c3e1f1eb9d3d3f',
  d19114c: 'd19114caa6bf93598e9e04c1d8bfde875c7c87b6',
  cb3bdfb: 'cb3bdfb168df835f52e02ca4b527016c9593329f',
  '997da06': '997da069f1065b3eafd6858170f2ccceeca9592e',
  b09dbf2: 'b09dbf272da90b892f590630514798bde636fa2f',
  '611da1c': '611da1cec936d2c19c671a18dcf2a9ab64a0df55',
  e6d051e: 'e6d051e9e3727f1187abc1bb2b26ee3c6654f1eb',
  f8ca11b: 'f8ca11b49e18da968679c4c742ab428f1461d9c1',
  '4dec2cd': '4dec2cd05c96afe9e0e82f7fbfbb1075862419fe',
  '69b3536': '69b35362febce16575c56805a6ea6cfc54228260',
  '7d85cbb': '7d85cbb645a9574b427ed1c52bbd5bc21873a639',
  '3b7c7e2': '3b7c7e2bcf4b225a3616befc2e3f84cabad31741',
};

const commitUrl = (short) => `${REPO}/commits/${HASHES[short] ?? short}`;
const prUrl = (n) => `${REPO}/pull-requests/${n}`;
const fileUrl = (path) => `${REPO}/src/main/${path}`;

const STATS = [
  { value: 39, label: 'commits en main' },
  { value: 8, label: 'pull requests' },
  { value: 240, label: 'tests automatizados' },
  { value: 57, label: 'recursos AWS (IaC)' },
  { value: 0, label: 'access keys en CI', accent: true },
];

const LINKS = [
  { label: 'Repositorio', href: REPO, icon: '⌂' },
  { label: 'Pull requests', href: `${REPO}/pull-requests/?state=MERGED`, icon: '⇄' },
  { label: 'Pipelines', href: `${REPO}/pipelines`, icon: '▶' },
  { label: 'Commits', href: `${REPO}/commits/branch/main`, icon: '◉' },
  { label: 'Documentación', href: fileUrl('docs/README.md'), icon: '❏' },
];

/* --------------------------------------------------------------------------
 * Temario del desafío: requisito exigido + lo agregado + archivos reales
 * ------------------------------------------------------------------------ */
const PHASES = [
  {
    id: 'api',
    num: '01',
    title: 'API TypeScript',
    tagline: 'Node 24 · Fastify · Vitest',
    pr: 1,
    required: [
      'GET /health → 200 y GET /hello → {"message":"Hello World"}',
      'Tests unitarios y scripts build / start / test / dev',
      '.env.example y logging, con explicación del logging en producción',
    ],
    extras: [
      'Configuración validada con zod: falla al arrancar si es inválida',
      'Logs JSON con requestId, redacción de headers sensibles',
      'Apagado ordenado ante SIGTERM (despliegues sin cortes)',
      '38 tests, cobertura 100 % con umbral mínimo del 90 %',
    ],
    files: [
      ['src/app.ts', 'src/app.ts'],
      ['src/config.ts', 'src/config.ts'],
      ['src/logger.ts', 'src/logger.ts'],
      ['test/', 'test'],
    ],
  },
  {
    id: 'docker',
    num: '02',
    title: 'Contenedor',
    tagline: 'Multi-stage · distroless · no-root',
    pr: 2,
    required: [
      'Dockerfile multi-stage, usuario no-root y sin secretos',
      'Puerto explícito y HEALTHCHECK',
      'docker-compose.yml para levantar la API',
    ],
    extras: [
      'Runtime distroless: sin shell ni gestor de paquetes (55 MB)',
      'Imágenes base fijadas por digest y npm ci --ignore-scripts',
      'Compose endurecido igual que ECS: read-only, cap_drop ALL',
      'Smoke test reutilizado en local, CI y post-deploy',
    ],
    files: [
      ['Dockerfile', 'Dockerfile'],
      ['docker-compose.yml', 'docker-compose.yml'],
      ['scripts/smoke-test.mjs', 'scripts/smoke-test.mjs'],
    ],
  },
  {
    id: 'infra',
    num: '03',
    title: 'Infraestructura AWS',
    tagline: 'Pulumi TS · VPC · ECS Fargate · ALB',
    pr: 3,
    required: [
      'VPC con subredes públicas (ALB) y privadas (ECS)',
      'ECS Fargate, ECR, ALB público y CloudWatch con retención',
      'IAM granular: BitbucketDeployRole, ecsTaskExecutionRole, appTaskRole',
      'Tests con mocks: sin 0.0.0.0/0 a ECS, sin puerto 22, sin IP pública',
    ],
    extras: [
      'Stack bootstrap: OIDC + ECR compartido + rol por entorno',
      'Permissions boundary obligatorio y denegaciones explícitas',
      'Flow Logs, endpoint S3 restringido, SG por defecto bloqueado',
      'Circuit breaker con rollback y despliegue sin downtime',
      '202 tests, incluido el programa completo con los 5 controles',
    ],
    files: [
      ['infra/src/network.ts', 'infra/src/network.ts'],
      ['infra/src/security.ts', 'infra/src/security.ts'],
      ['infra/src/compute.ts', 'infra/src/compute.ts'],
      ['infra/src/bootstrap/', 'infra/src/bootstrap'],
      ['infra/test/program.test.ts', 'infra/test/program.test.ts'],
    ],
  },
  {
    id: 'cicd',
    num: '04',
    title: 'Bitbucket Pipelines',
    tagline: 'CI sin credenciales · deploy OIDC',
    pr: 4,
    required: [
      'CI en cada PR/push sin credenciales de AWS',
      'Tests, lint, typecheck, build de Docker, smoke y tests de Pulumi',
      'Deploy manual con OIDC, push a ECR y pulumi up',
      'Deployments / Environments de Bitbucket',
    ],
    extras: [
      'Pasos en paralelo y smoke test contra el contenedor endurecido',
      'Build once, deploy many: prod usa la misma imagen que staging',
      'Prod solo desde main y con aprobación manual',
      'Smoke test post-deploy contra la URL pública del ALB',
    ],
    files: [
      ['bitbucket-pipelines.yml', 'bitbucket-pipelines.yml'],
      ['scripts/ci/deploy.sh', 'scripts/ci/deploy.sh'],
    ],
  },
  {
    id: 'docs',
    num: '05',
    title: 'Documentación',
    tagline: 'README · DEPLOYMENT · NOTES',
    pr: 5,
    required: [
      'docs/README.md, docs/DEPLOYMENT.md y docs/NOTES.md',
      'Modelo de red, decisiones IAM y manejo de configuración',
      'Riesgos conocidos y mejoras pendientes (HTTPS, WAF, autoscaling…)',
    ],
    extras: [
      'Cada decisión con su alternativa descartada',
      'Runbook con rollback y tabla de solución de problemas',
      'Lecciones del primer despliegue real en AWS',
    ],
    files: [
      ['docs/README.md', 'docs/README.md'],
      ['docs/DEPLOYMENT.md', 'docs/DEPLOYMENT.md'],
      ['docs/NOTES.md', 'docs/NOTES.md'],
    ],
  },
];

/* --------------------------------------------------------------------------
 * Arquitectura: nodos del diagrama interactivo
 * ------------------------------------------------------------------------ */
const ARCH = {
  internet: {
    title: 'Internet',
    text: 'Único origen de tráfico permitido hacia el ALB, por HTTP:80. HTTPS (ACM + 443) queda documentado como la mejora prioritaria.',
  },
  alb: {
    title: 'Application Load Balancer',
    text: 'En subredes públicas de 2 zonas. Health check a /health cada 15 s, descarta headers HTTP inválidos y en prod tiene protección contra borrado.',
  },
  ecs: {
    title: 'ECS Fargate (subredes privadas)',
    text: 'Tareas sin IP pública, accesibles solo desde el security group del ALB en el puerto 3000. Contenedor no-root, filesystem de solo lectura y sin capacidades de Linux.',
  },
  nat: {
    title: 'Salida controlada',
    text: 'Las tareas solo pueden salir por 443. NAT único en staging (costo) y uno por zona en prod (alta disponibilidad). Las capas de ECR bajan gratis por el endpoint S3.',
  },
  logs: {
    title: 'CloudWatch Logs',
    text: 'Logs JSON con requestId, versión (SHA) y entorno. Retención de 14 días en staging y 90 en prod; modo non-blocking para no frenar la app.',
  },
  bitbucket: {
    title: 'Bitbucket Pipelines',
    text: 'El CI corre sin credenciales. El deploy pide un token OIDC firmado por Bitbucket para el environment Staging o Production.',
  },
  oidc: {
    title: 'OIDC → BitbucketDeployRole',
    text: 'AWS solo acepta el token si aud = workspace y sub = {repo}:{environment}:{step}. Credenciales temporales de 1 hora: cero access keys guardadas.',
  },
  ecr: {
    title: 'ECR + pulumi up',
    text: 'Imagen con tag inmutable = SHA del commit. Pulumi despliega con waitForSteadyState y el circuit breaker revierte solo si las tareas no quedan sanas.',
  },
};

/* --------------------------------------------------------------------------
 * Decisiones técnicas (cada una respaldada por un commit)
 * ------------------------------------------------------------------------ */
const DECISIONS = [
  {
    cat: 'App',
    title: 'Configuración que falla rápido',
    why: 'Todas las variables se validan con zod al arrancar. Si algo es inválido, el proceso no inicia y el error dice exactamente qué variable corregir: mejor fallar en el deploy que a mitad de una petición.',
    alt: 'Leer process.env directamente y descubrir el error en producción.',
    commit: '6b96c7d',
  },
  {
    cat: 'App',
    title: 'Logs JSON correlacionables',
    why: 'Cada línea es JSON con service, env, version y requestId. Un usuario puede reportar el ID y soporte encuentra la traza completa en CloudWatch. Los headers sensibles se redactan antes de escribirse.',
    alt: 'console.log en texto plano: imposible filtrar ni correlacionar.',
    commit: '533d45a',
  },
  {
    cat: 'Contenedor',
    title: 'Runtime distroless no-root',
    why: 'Sin shell, sin gestor de paquetes y sin curl: la superficie de ataque mínima. Corre como UID 65532 con filesystem de solo lectura. El healthcheck está escrito en Node porque no hay curl.',
    alt: 'node:alpine, que incluye shell y apk.',
    commit: '96d5d47',
  },
  {
    cat: 'Contenedor',
    title: 'Builds reproducibles',
    why: 'Imágenes base fijadas por digest (no por tag) y npm ci --ignore-scripts. Un cambio silencioso de una imagen o un script malicioso de una dependencia no pueden colarse en el build.',
    alt: 'Tags flotantes como node:24, que cambian sin aviso.',
    commit: '96d5d47',
  },
  {
    cat: 'Red',
    title: 'Tareas privadas, salida mínima',
    why: 'Las subredes privadas no tienen ruta al Internet Gateway y las tareas no reciben IP pública. Solo pueden salir por HTTPS: una app comprometida no podría abrir SSH ni conexiones a otros puertos.',
    alt: 'Tareas en subredes públicas con IP pública: más barato, pero expuestas.',
    commit: 'd7c08c2',
  },
  {
    cat: 'Red',
    title: 'Endpoint S3 restringido a ECR',
    why: 'Gratis y ahorra costo de NAT: las capas de las imágenes bajan sin salir a internet. Su política solo permite leer el bucket de capas de ECR, así no sirve para exfiltrar datos.',
    alt: 'Todo el tráfico por el NAT (~0.045 USD por GB).',
    commit: '00df7c9',
  },
  {
    cat: 'IAM',
    title: 'OIDC en vez de access keys',
    why: 'El pipeline obtiene credenciales de 1 hora intercambiando un token firmado por Bitbucket. No hay claves que rotar, filtrar o robar. Un rol por entorno: staging nunca obtiene credenciales de prod.',
    alt: 'Usuario IAM con access keys en variables del CI.',
    commit: '9bdac22',
  },
  {
    cat: 'IAM',
    title: 'Permissions boundary obligatorio',
    why: 'El rol de despliegue puede crear roles, lo que normalmente permite escalar privilegios. Solo puede crearlos si llevan el boundary del entorno, que limita sus permisos efectivos. Además hay denegaciones explícitas (crear usuarios, adjuntar AdministratorAccess…).',
    alt: 'Limitar solo por prefijo de nombre: permitiría crear un rol con más permisos.',
    commit: '9bdac22',
  },
  {
    cat: 'IAM',
    title: 'appTaskRole con cero permisos',
    why: 'La API no llama a servicios de AWS, así que su identidad no tiene ninguna política. Además se fuerza la exclusividad: si alguien agrega una política a mano, el siguiente deploy la elimina.',
    alt: 'Rol con permisos "por si acaso".',
    commit: 'd7c08c2',
  },
  {
    cat: 'Despliegue',
    title: 'Build once, deploy many',
    why: 'La imagen se construye una vez con tag inmutable = SHA del commit. Producción despliega exactamente la misma imagen validada en staging, solo desde main y con aprobación manual.',
    alt: 'Reconstruir la imagen para cada entorno.',
    commit: 'd19114c',
  },
  {
    cat: 'Despliegue',
    title: 'Rollback automático',
    why: 'Circuit breaker con rollback y waitForSteadyState: si las tareas nuevas no quedan sanas, ECS vuelve solo a la versión anterior y el pipeline queda en rojo. Sin downtime: las nuevas arrancan junto a las actuales.',
    alt: 'Despliegue "fire and forget" sin verificar el estado final.',
    commit: '0aea585',
  },
  {
    cat: 'Costos',
    title: 'Diferenciar staging y prod',
    why: 'Staging: FARGATE_SPOT (hasta ~70 % más barato) y un NAT. Prod: on-demand, 2 tareas en 2 zonas, NAT por zona y protección contra borrado del ALB.',
    alt: 'Misma configuración en ambos: o caro en staging o frágil en prod.',
    commit: '0aea585',
  },
  {
    cat: 'CI/CD',
    title: 'CI sin acceso a la nube',
    why: 'El CI valida todo con mocks y contenedores locales: no necesita credenciales de AWS. Un PR malicioso no puede tocar la infraestructura.',
    alt: 'Dar credenciales al CI para correr pruebas contra AWS.',
    commit: 'cbecbe2',
  },
  {
    cat: 'CI/CD',
    title: 'CI solo en push',
    why: 'El plan gratuito admite 5 pasos simultáneos: push + PR lanzaban 6 y una ejecución fallaba sin ejecutar código. Se mantuvo el CI en cada push; main se valida tras cada merge.',
    alt: 'Push + pull-requests: validaba el merge, pero siempre una ejecución en rojo.',
    commit: 'b09dbf2',
  },
];

/* --------------------------------------------------------------------------
 * Lecciones del primer despliegue real (lo que los mocks no podían ver)
 * ------------------------------------------------------------------------ */
const LESSONS = [
  {
    error: 'Not authorized to perform sts:AssumeRoleWithWebIdentity',
    cause: 'El sub real de Bitbucket es {repo}:{env}:{step}; la confianza esperaba {repo}{env}:* (sin el ":").',
    fix: 'El deploy imprime los claims del token (nunca el token) y la causa apareció en un intento. Tests con la semántica de StringLike de IAM.',
    commit: 'e6d051e',
  },
  {
    error: "name '…-tg-' plus 7 random chars is longer than 32",
    cause: 'El autonaming de Pulumi agrega 7 caracteres aleatorios y supera el límite de los target groups.',
    fix: 'Nombre determinista <servicio>-<entorno>-tg<puerto>. Verificado con pulumi preview contra AWS real antes del pipeline.',
    commit: 'f8ca11b',
  },
  {
    error: 'not authorized to perform: ec2:GetSecurityGroupsForVpc',
    cause: 'CreateLoadBalancer la invoca internamente y no está cubierta por ec2:Describe*.',
    fix: 'Se agregó esa acción exacta como lectura. Mínimo privilegio ajustado con evidencia, nunca ec2:*.',
    commit: '4dec2cd',
  },
  {
    error: 'Paso HALTED: allowance_exceeded',
    cause: 'Minutos de build del plan gratuito agotados tras 17 ejecuciones en un día.',
    fix: 'Staging completado desde local con el procedimiento documentado, verificado de punta a punta y destruido para no generar costos.',
    commit: '69b3536',
  },
];

/* --------------------------------------------------------------------------
 * Timeline: hitos del proceso (kind: phase | build | fix | deploy | delivery)
 * ------------------------------------------------------------------------ */
const MILESTONES = [
  { date: '26 nov · 18:56', kind: 'build', title: 'Arranque del proyecto', text: 'TypeScript estricto, Fastify, Vitest y convenciones del repo.', commit: '5a4419d' },
  { date: '26 nov · 19:19', kind: 'build', title: 'API con logging JSON', text: '/health y /hello con configuración validada y requestId.', commit: '533d45a' },
  { date: '26 nov · 19:55', kind: 'build', title: '38 tests, 100 % cobertura', text: 'Tests en memoria con app.inject() y umbral mínimo del 90 %.', commit: 'a147249' },
  { date: '27 nov · 11:47', kind: 'build', title: 'Imagen distroless', text: 'Multi-stage, no-root, digests fijados, HEALTHCHECK en Node.', commit: '96d5d47' },
  { date: '27 nov · 14:29', kind: 'phase', title: 'PR #1 · Fase 1 integrada', text: 'API base con Fastify, logging y tests en main.', pr: 1 },
  { date: '27 nov · 17:09', kind: 'phase', title: 'PR #2 · Docker integrado', text: 'Compose endurecido y smoke test automatizado.', pr: 2 },
  { date: '27 nov · 23:34', kind: 'build', title: 'Red VPC en 2 zonas', text: 'Subredes privadas sin IGW, NAT, Flow Logs y endpoint S3.', commit: '00df7c9' },
  { date: '27 nov · 23:48', kind: 'build', title: 'Security groups e IAM', text: 'ECS solo desde el ALB, salida 443 y roles de mínimo privilegio.', commit: 'd7c08c2' },
  { date: '28 nov · 00:01', kind: 'build', title: 'ALB + ECS Fargate', text: 'Circuit breaker, despliegue sin downtime y Spot en staging.', commit: '0aea585' },
  { date: '28 nov · 00:16', kind: 'build', title: 'Bootstrap OIDC', text: 'Roles por entorno, permissions boundary y ECR compartido.', commit: '9bdac22' },
  { date: '28 nov · 00:28', kind: 'build', title: 'Pipelines CI + deploy', text: 'CI sin credenciales y deploy manual con OIDC.', commit: 'd19114c' },
  { date: '28 nov · 00:33', kind: 'build', title: 'Documentación completa', text: 'README, DEPLOYMENT y NOTES con riesgos y extras.', commit: 'cb3bdfb' },
  { date: '28 nov · 01:01', kind: 'deploy', title: 'CI en verde en Bitbucket', text: 'Pipelines activado (2FA), environments creados, 38 + 193 tests.', commit: '997da06' },
  { date: '28 nov · 01:13', kind: 'fix', title: 'Límite de concurrencia', text: 'Push + PR = 6 pasos > 5: CI solo en push.', commit: 'b09dbf2' },
  { date: '28 nov · 04:17', kind: 'phase', title: 'PR #3 → #6 integrados', text: 'Infraestructura, pipelines, documentación y corrección del CI.', pr: 6 },
  { date: '28 nov', kind: 'deploy', title: 'Cuenta AWS segura', text: 'Root con MFA, usuario admin con MFA, aws login sin claves y presupuesto de 20 USD.' },
  { date: '28 nov', kind: 'deploy', title: 'Bootstrap aplicado', text: '13 recursos: OIDC, roles por entorno, boundaries y ECR.' },
  { date: '28 nov · 03:12', kind: 'fix', title: 'Fix: formato del sub OIDC', text: 'Diagnóstico con los claims reales del token.', commit: 'e6d051e' },
  { date: '28 nov · 03:21', kind: 'fix', title: 'Fix: nombre del target group', text: 'Límite de 32 caracteres de AWS.', commit: 'f8ca11b' },
  { date: '28 nov · 03:29', kind: 'fix', title: 'Fix: permiso implícito del ALB', text: 'ec2:GetSecurityGroupsForVpc como lectura.', commit: '4dec2cd' },
  { date: '28 nov', kind: 'deploy', title: 'Staging en vivo', text: '44 recursos, smoke 4/4 contra el ALB, tareas sin IP pública.' },
  { date: '28 nov · 06:55', kind: 'phase', title: 'PR #7 · Lecciones integradas', text: 'Correcciones y lecciones documentadas; staging destruido (costo 0).', pr: 7 },
  { date: '28 nov · 15:05', kind: 'delivery', title: 'Entrega', text: 'PR #8, repositorio público y verificado sin secretos.', pr: 8 },
  { date: '9 dic', kind: 'delivery', title: 'Esta demo', text: 'democumplo.maurocastro.cl', },
];

/* --------------------------------------------------------------------------
 * Servicios de AWS (según los recursos declarados en infra/src)
 * group: code (desplegado con Pulumi) | runtime (usado sin crearlo) | ops (operación)
 * hourly: genera costo por hora mientras staging está encendido
 * ------------------------------------------------------------------------ */
const SERVICE_SUMMARY = [
  { value: 7, label: 'servicios desplegados con código' },
  { value: 3, label: 'usados en ejecución', prefix: '+' },
  { value: 3, label: 'de operación de la cuenta', prefix: '+' },
  { value: 53, label: 'recursos: 40 staging · 13 bootstrap' },
  { value: 3, label: 'cobran por hora (NAT, ALB y Fargate)', accent: true },
];

const SERVICES = [
  {
    group: 'code',
    icon: '⬡',
    name: 'Amazon VPC',
    stack: 'staging',
    hourly: true,
    what: 'VPC, 4 subredes, Internet Gateway, NAT Gateway, Elastic IP, tablas de rutas, endpoint S3, Flow Logs y security groups con sus reglas.',
    cost: 'NAT Gateway ≈ 0,045 USD/h',
  },
  {
    group: 'code',
    icon: '⇶',
    name: 'Elastic Load Balancing',
    stack: 'staging',
    hourly: true,
    what: 'Application Load Balancer público, target group de tipo IP y listener HTTP :80 con health check a /health.',
    cost: 'ALB ≈ 0,0225 USD/h',
  },
  {
    group: 'code',
    icon: '▣',
    name: 'Amazon ECS',
    stack: 'staging',
    what: 'Cluster con Container Insights, capacidad Fargate Spot, task definition endurecida y servicio con circuit breaker.',
  },
  {
    group: 'code',
    icon: '◇',
    name: 'AWS Fargate',
    stack: 'staging',
    hourly: true,
    what: 'Cómputo serverless donde corren las tareas: 0,25 vCPU y 512 MB, sin servidores que administrar.',
    cost: 'Spot ≈ 0,004 USD/h',
  },
  {
    group: 'code',
    icon: '⬢',
    name: 'Amazon ECR',
    stack: 'bootstrap',
    what: 'Repositorio hello-api con tags inmutables, escaneo de vulnerabilidades al subir y política de ciclo de vida.',
  },
  {
    group: 'code',
    icon: '≡',
    name: 'CloudWatch Logs',
    stack: 'staging',
    what: 'Log group de la aplicación (JSON con requestId) y log group de VPC Flow Logs, ambos con retención de 14 días.',
  },
  {
    group: 'code',
    icon: '⚿',
    name: 'AWS IAM',
    stack: 'ambos',
    what: 'Proveedor OIDC, 4 roles, políticas acotadas, permissions boundaries y exclusividad de políticas en appTaskRole.',
  },
  {
    group: 'runtime',
    icon: '⇄',
    name: 'AWS STS',
    what: 'Intercambia el token OIDC de GitHub o Bitbucket por credenciales temporales de 1 hora (AssumeRoleWithWebIdentity).',
  },
  {
    group: 'runtime',
    icon: '▤',
    name: 'Amazon S3',
    what: 'Almacena las capas de las imágenes de ECR; las tareas las descargan por el endpoint privado, sin pasar por el NAT.',
  },
  {
    group: 'runtime',
    icon: '◔',
    name: 'CloudWatch (métricas)',
    what: 'Container Insights: CPU, memoria y red por tarea y por servicio.',
  },
  {
    group: 'ops',
    icon: '$',
    name: 'AWS Budgets',
    what: 'Presupuesto de 20 USD al mes con avisos al 80 %, al 100 % y por pronóstico.',
  },
  {
    group: 'ops',
    icon: '◉',
    name: 'AWS CloudTrail',
    what: 'Auditoría de cada llamada: confirmó que GitHubActions creó el ALB con el rol acotado.',
  },
  {
    group: 'ops',
    icon: '⚷',
    name: 'IAM Identity / Sign-In',
    what: 'aws login sin access keys y MFA en root y en el usuario administrador.',
  },
];

const SERVICE_GROUPS = {
  all: 'Todos',
  code: 'Con código (Pulumi)',
  runtime: 'En ejecución',
  ops: 'Operación',
};
