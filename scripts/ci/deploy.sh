#!/usr/bin/env bash
# =============================================================================
# Despliegue de hello-api a un entorno desde Bitbucket Pipelines.
#
#   bash scripts/ci/deploy.sh <staging|prod>
#
# Flujo:
#   1. Guardas: prod solo desde la rama main.
#   2. Credenciales AWS temporales vía OIDC (sin access keys): el token del paso de
#      Bitbucket se intercambia por el rol BitbucketDeployRole-<entorno>.
#   3. Imagen: en staging se construye y publica en ECR con tag = SHA del commit (si
#      no existe ya); en prod se exige que exista (build once, deploy many).
#   4. `pulumi up` del stack del entorno con ese imageTag (espera estado estable).
#   5. Smoke test contra la URL pública del ALB.
#
# Variables requeridas (Repository/Deployment variables de Bitbucket):
#   PULUMI_ACCESS_TOKEN  (secured)  token de Pulumi Cloud
#   PULUMI_ORG                      organización de Pulumi Cloud
#   AWS_REGION                      región de los stacks
#   AWS_ROLE_ARN         (por deployment) ARN de BitbucketDeployRole-<entorno>
# Variables que provee Bitbucket: BITBUCKET_STEP_OIDC_TOKEN (paso con `oidc: true`),
#   BITBUCKET_COMMIT, BITBUCKET_BRANCH, BITBUCKET_BUILD_NUMBER.
# =============================================================================
set -euo pipefail

ENVIRONMENT="${1:?Uso: deploy.sh <staging|prod>}"

readonly PULUMI_VERSION="3.278.0"
readonly AWS_CLI_VERSION="2.34.20"
readonly PROJECT="hello-api"
readonly TOOLS_DIR="${HOME}/.deploy-tools"

log() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
fail() { printf '\n\033[1;31m✘ %s\033[0m\n' "$*" >&2; exit 1; }

require_vars() {
  local missing=()
  for name in "$@"; do
    [[ -n "${!name:-}" ]] || missing+=("${name}")
  done
  ((${#missing[@]} == 0)) || fail "Faltan variables: ${missing[*]}"
}

# -----------------------------------------------------------------------------
# 1. Guardas
# -----------------------------------------------------------------------------
guard() {
  case "${ENVIRONMENT}" in
    staging | prod) ;;
    *) fail "Entorno desconocido: ${ENVIRONMENT} (usa staging o prod)" ;;
  esac
  require_vars PULUMI_ACCESS_TOKEN PULUMI_ORG AWS_REGION AWS_ROLE_ARN BITBUCKET_COMMIT
  [[ -n "${BITBUCKET_STEP_OIDC_TOKEN:-}" ]] ||
    fail "No hay token OIDC: el paso debe declarar 'oidc: true'"

  # Las "deployment permissions" de Bitbucket son de pago; esta guarda garantiza que
  # producción solo se despliega desde main.
  if [[ "${ENVIRONMENT}" == "prod" && "${BITBUCKET_BRANCH:-}" != "main" ]]; then
    fail "Producción solo se despliega desde main (rama actual: ${BITBUCKET_BRANCH:-desconocida})"
  fi
}

# -----------------------------------------------------------------------------
# Herramientas en versiones fijas (reproducibilidad)
# -----------------------------------------------------------------------------
install_tools() {
  log "Instalando Pulumi ${PULUMI_VERSION} y AWS CLI ${AWS_CLI_VERSION}"
  mkdir -p "${TOOLS_DIR}"
  curl -fsSL "https://get.pulumi.com/releases/sdk/pulumi-v${PULUMI_VERSION}-linux-x64.tar.gz" |
    tar -xz -C "${TOOLS_DIR}"
  curl -fsSL -o /tmp/awscliv2.zip \
    "https://awscli.amazonaws.com/awscli-exe-linux-x86_64-${AWS_CLI_VERSION}.zip"
  unzip -q -o /tmp/awscliv2.zip -d /tmp
  /tmp/aws/install --install-dir "${TOOLS_DIR}/aws-cli" --bin-dir "${TOOLS_DIR}/bin" --update
  export PATH="${TOOLS_DIR}/pulumi:${TOOLS_DIR}/bin:${PATH}"
  pulumi version
  aws --version
}

# -----------------------------------------------------------------------------
# 2. Credenciales AWS vía OIDC
# -----------------------------------------------------------------------------
# Muestra los claims del token OIDC (nunca el token): permiten comparar el `aud` y el
# `sub` reales con la relación de confianza del rol cuando AWS rechaza el intercambio.
print_oidc_claims() {
  local payload
  payload="$(printf '%s' "${BITBUCKET_STEP_OIDC_TOKEN}" | cut -d '.' -f 2)"
  node -e '
    const claims = JSON.parse(Buffer.from(process.argv[1], "base64url").toString("utf8"));
    const { iss, aud, sub, repositoryUuid, deploymentEnvironmentUuid, branchName } = claims;
    console.log(JSON.stringify({ iss, aud, sub, repositoryUuid, deploymentEnvironmentUuid, branchName }, null, 2));
  ' "${payload}"
}

configure_aws() {
  log "Claims del token OIDC de Bitbucket (diagnóstico)"
  print_oidc_claims
  log "Asumiendo ${AWS_ROLE_ARN} con el token OIDC de Bitbucket"
  local token_file
  token_file="$(mktemp)"
  printf '%s' "${BITBUCKET_STEP_OIDC_TOKEN}" >"${token_file}"
  # El SDK de AWS (usado por el AWS CLI y por el provider de Pulumi) detecta estas
  # variables y llama a sts:AssumeRoleWithWebIdentity automáticamente.
  export AWS_WEB_IDENTITY_TOKEN_FILE="${token_file}"
  export AWS_ROLE_SESSION_NAME="bitbucket-${ENVIRONMENT}-${BITBUCKET_BUILD_NUMBER:-local}"
  export AWS_DEFAULT_REGION="${AWS_REGION}"
  aws sts get-caller-identity --output table
}

# -----------------------------------------------------------------------------
# 3. Imagen en ECR (tag inmutable = SHA del commit)
# -----------------------------------------------------------------------------
image_exists() {
  aws ecr describe-images --repository-name "${ECR_REPOSITORY_NAME}" \
    --image-ids "imageTag=${IMAGE_TAG}" >/dev/null 2>&1
}

publish_image() {
  local bootstrap_stack="${PULUMI_ORG}/${PROJECT}-bootstrap/shared"
  ECR_REPOSITORY_URL="$(pulumi stack output ecrRepositoryUrl --stack "${bootstrap_stack}")"
  ECR_REPOSITORY_NAME="$(pulumi stack output ecrRepositoryName --stack "${bootstrap_stack}")"
  IMAGE_TAG="${BITBUCKET_COMMIT}"

  if image_exists; then
    log "La imagen ${ECR_REPOSITORY_URL}:${IMAGE_TAG} ya existe en ECR: se reutiliza"
    return
  fi

  if [[ "${ENVIRONMENT}" == "prod" ]]; then
    # Build once, deploy many: prod despliega la MISMA imagen validada en staging.
    fail "La imagen ${IMAGE_TAG} no existe en ECR: despliega primero este commit a staging"
  fi

  log "Construyendo y publicando ${ECR_REPOSITORY_URL}:${IMAGE_TAG}"
  aws ecr get-login-password |
    docker login --username AWS --password-stdin "${ECR_REPOSITORY_URL%%/*}"
  DOCKER_BUILDKIT=1 docker build \
    --build-arg APP_VERSION="${IMAGE_TAG}" \
    --build-arg VCS_REF="${IMAGE_TAG}" \
    --build-arg BUILD_DATE="$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    --tag "${ECR_REPOSITORY_URL}:${IMAGE_TAG}" \
    .
  docker push "${ECR_REPOSITORY_URL}:${IMAGE_TAG}"
}

# -----------------------------------------------------------------------------
# 4. Pulumi up
# -----------------------------------------------------------------------------
deploy() {
  local stack="${PULUMI_ORG}/${PROJECT}/${ENVIRONMENT}"
  log "Desplegando ${stack} con imageTag=${IMAGE_TAG}"
  (
    cd infra
    npm ci --no-audit --no-fund
    npm run build
    # Solo modifica la copia de trabajo del runner, nunca el repositorio.
    pulumi config set imageTag "${IMAGE_TAG}" --stack "${stack}"
    # waitForSteadyState: el comando falla si ECS no queda estable (y el circuit
    # breaker revierte automáticamente a la versión anterior).
    pulumi up --yes --diff --non-interactive --suppress-progress --stack "${stack}"
    pulumi stack output --stack "${stack}"
  )
  APP_URL="$(cd infra && pulumi stack output albUrl --stack "${stack}")"
}

# -----------------------------------------------------------------------------
# 5. Smoke test contra el entorno desplegado
# -----------------------------------------------------------------------------
smoke() {
  log "Smoke test contra ${APP_URL}"
  # El DNS de un ALB recién creado puede tardar en propagarse: hasta 5 minutos.
  SMOKE_TIMEOUT_MS=300000 node scripts/smoke-test.mjs "${APP_URL}"
}

main() {
  guard
  install_tools
  configure_aws
  publish_image
  deploy
  smoke
  log "Despliegue de ${ENVIRONMENT} completado: ${APP_URL}"
}

main
