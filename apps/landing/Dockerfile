# syntax=docker/dockerfile:1
#
# Next.js standalone image for apps/landing, the project's site, in a pnpm + Turborepo monorepo.
# Build from the repo root, with the address it's served at (link previews, the sitemap and the
# origin web vitals are accepted from are built from it):
#   docker build -f apps/landing/Dockerfile --build-arg SITE_URL=https://example.com -t landing .
# Run as production does (read-only root, no capabilities):
#   docker run --rm -p 3000:3000 --read-only \
#     --tmpfs /app/apps/landing/.next/cache:uid=1001,gid=1001 \
#     --cap-drop ALL --security-opt no-new-privileges landing

# Node: exact version (matches .node-version) pinned by multi-arch index digest.
ARG NODE_IMAGE=node:26.15.1-alpine3.24@sha256:dd6f241b9c59c6b93629e3b597f4581a834bce342b9834a68cd6cb264abe113f

# ---- base: Node + pnpm (standalone binary, checksum-verified; no npm, no Corepack) ----
FROM ${NODE_IMAGE} AS base
# Keep PNPM_VERSION equal to "packageManager" in package.json. The checksums are the
# GitHub release assets pnpm-linux-{x64,arm64}-musl.tar.gz for that version.
ARG PNPM_VERSION=12.14.0
ARG PNPM_SHA256_AMD64=d7115e2f2791d79bf9e7e448609537595bb7787de1ef5292ce91ff3d1be2629e
ARG PNPM_SHA256_ARM64=511a54809bdfd28270d30011d1697f582c8130d555b4fa0e2856b1a7534c98bf
ARG TARGETARCH
RUN set -eux; \
    case "${TARGETARCH}" in \
      amd64) arch=x64; sha="${PNPM_SHA256_AMD64}" ;; \
      arm64) arch=arm64; sha="${PNPM_SHA256_ARM64}" ;; \
      *) echo "unsupported architecture: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    wget -qO /tmp/pnpm.tar.gz "https://github.com/pnpm/pnpm/releases/download/v${PNPM_VERSION}/pnpm-linux-${arch}-musl.tar.gz"; \
    echo "${sha}  /tmp/pnpm.tar.gz" | sha256sum -c -; \
    mkdir -p /opt/pnpm; \
    tar -xzf /tmp/pnpm.tar.gz -C /opt/pnpm; \
    rm /tmp/pnpm.tar.gz; \
    ln -s /opt/pnpm/pnpm /usr/local/bin/pnpm; \
    pnpm --version
ENV pnpm_config_store_dir=/pnpm/store \
    NEXT_TELEMETRY_DISABLED=1 \
    TURBO_TELEMETRY_DISABLED=1
WORKDIR /repo

# ---- pruner: a copy of the monorepo with only landing and what it depends on ----
FROM base AS pruner
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm dlx "turbo@$(node -p 'require("./package.json").devDependencies.turbo')" prune landing --docker

# ---- deps: install from the lockfile; this layer is reused until a manifest changes ----
FROM base AS deps
COPY --from=pruner /repo/out/json/ .
COPY --from=pruner /repo/out/pnpm-lock.yaml ./pnpm-lock.yaml
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm fetch && pnpm install --frozen-lockfile --offline

# ---- builder ----
FROM deps AS builder
COPY --from=pruner /repo/out/full/ .
# The site's address and the deployment id are inlined at build time.
ARG SITE_URL
ARG NEXT_DEPLOYMENT_ID
ENV SITE_URL=${SITE_URL} \
    NEXT_DEPLOYMENT_ID=${NEXT_DEPLOYMENT_ID}
RUN pnpm exec turbo run build --filter=landing

# ---- runner: standalone output only, non-root ----
FROM ${NODE_IMAGE} AS runner
# The web vitals endpoint compares the browser's origin with the address the pages were built for.
ARG SITE_URL
ENV SITE_URL=${SITE_URL} \
    NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000
WORKDIR /app
# Alpine's fixes published since the base image was built (nightly.yaml's scan finds them
# before the base is rebuilt), and no npm or Corepack: the server and the health check run on
# node and wget alone, and npm's bundled packages only bring advisories.
# landing.yaml passes the day as ALPINE_FIXES_AS_OF: a new value is a cache miss for this step,
# so the build cache never keeps an older upgrade for more than a day.
ARG ALPINE_FIXES_AS_OF=unset
RUN echo "Alpine fixes as of ${ALPINE_FIXES_AS_OF}" && apk upgrade --no-cache && \
    rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack && \
    addgroup -S -g 1001 nodejs && adduser -S -u 1001 -G nodejs -H -s /sbin/nologin nextjs
# Files stay owned by root and read-only to the app. Only .next/cache is writable; in
# Kubernetes it's an emptyDir so the root filesystem can be read-only.
COPY --from=builder /repo/apps/landing/.next/standalone ./
COPY --from=builder /repo/apps/landing/.next/static ./apps/landing/.next/static
COPY --from=builder /repo/apps/landing/public ./apps/landing/public
RUN mkdir -p apps/landing/.next/cache && chown 1001:1001 apps/landing/.next/cache
LABEL org.opencontainers.image.title="landing" \
      org.opencontainers.image.licenses="MIT"
USER 1001:1001
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=15s --retries=3 \
    CMD wget -qO /dev/null http://127.0.0.1:3000/api/health/ || exit 1
CMD ["node", "apps/landing/server.js"]
