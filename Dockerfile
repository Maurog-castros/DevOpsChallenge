# syntax=docker/dockerfile:1.12
# =============================================================================
# hello-api — imagen de producción
#
# Multi-stage build:
#   1. build      → instala todas las dependencias y compila TypeScript a dist/
#   2. prod-deps  → instala solo dependencias de producción
#   3. runtime    → imagen final distroless: solo dist/ + node_modules de producción
#
# Imágenes base fijadas por digest (builds reproducibles): una actualización
# silenciosa del tag no puede cambiar ni comprometer el build. Las actualizaciones
# se hacen de forma explícita (p. ej. con Renovate/Dependabot).
# Build y runtime usan Debian 13 (trixie): misma glibc en ambas etapas.
# =============================================================================

ARG NODE_IMAGE=node:24-trixie-slim@sha256:4d00acb4bcc42c454c4eb801526f7ad7f772ea3bd4fd168c5cc2e384abcbb9d4
ARG RUNTIME_IMAGE=gcr.io/distroless/nodejs24-debian13:nonroot@sha256:675c532423b908f9e56f9d60a4e62309b63cd2a3175acb90a46b96f7ee68e121

# -----------------------------------------------------------------------------
# Etapa 1: build — compila TypeScript
# -----------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS build
WORKDIR /app

# Se copian primero solo los manifiestos: la capa de dependencias queda en caché
# mientras package*.json no cambie, aunque cambie el código.
COPY package.json package-lock.json ./

# --ignore-scripts: ninguna dependencia ejecuta código durante la instalación
# (mitiga ataques de cadena de suministro vía scripts postinstall).
RUN --mount=type=cache,target=/root/.npm \
    npm ci --ignore-scripts --no-audit --no-fund

COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

# -----------------------------------------------------------------------------
# Etapa 2: prod-deps — solo dependencias de producción
# -----------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS prod-deps
WORKDIR /app

COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --omit=dev --ignore-scripts --no-audit --no-fund

# -----------------------------------------------------------------------------
# Etapa 3: runtime — imagen final
# Distroless: sin shell, sin gestor de paquetes, sin curl/wget. Solo el runtime
# de Node y el usuario no-root `nonroot` (UID 65532).
# -----------------------------------------------------------------------------
FROM ${RUNTIME_IMAGE} AS runtime

# Metadatos inyectados por CI (`--build-arg`), útiles para trazabilidad.
ARG APP_VERSION=local
ARG VCS_REF=unknown
ARG BUILD_DATE=unknown

# Etiquetas OCI estándar: permiten saber qué commit y versión generó la imagen.
LABEL org.opencontainers.image.title="hello-api" \
      org.opencontainers.image.description="API minimalista (health + hello) para ECS Fargate" \
      org.opencontainers.image.version="${APP_VERSION}" \
      org.opencontainers.image.revision="${VCS_REF}" \
      org.opencontainers.image.created="${BUILD_DATE}" \
      org.opencontainers.image.source="https://bitbucket.org/maurocastro/devopschallenge"

# Configuración no sensible con valores por defecto. Los secretos NUNCA se
# definen aquí: en ECS se inyectan en runtime desde Secrets Manager / SSM.
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    LOG_LEVEL=info \
    APP_VERSION=${APP_VERSION}

WORKDIR /app

# Los archivos quedan con dueño root y el proceso corre como nonroot:
# la aplicación puede leer su código, pero no modificarlo.
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# package.json es necesario en runtime: declara "type": "module" (ESM).
COPY package.json ./

# Usuario no-root explícito y numérico (verificable por políticas como runAsNonRoot).
USER 65532:65532

EXPOSE 3000

# Docker marca el contenedor como healthy/unhealthy. En ECS se define un
# healthCheck equivalente en la task definition (ECS no usa esta instrucción).
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
    CMD ["/nodejs/bin/node", "dist/healthcheck.js"]

# ECS y `docker stop` envían SIGTERM: la app drena conexiones y sale con código 0.
STOPSIGNAL SIGTERM

# El ENTRYPOINT de distroless ya es /nodejs/bin/node.
CMD ["dist/server.js"]
