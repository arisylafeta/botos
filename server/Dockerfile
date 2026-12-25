# BotOS in one image: the API, the app it serves, the embedded thread/WS engine
# (`server/src/threads/`), the database migrations it applies at startup, and the in-process routine
# sweep. With `postgres` this is the whole default stack; there is no separate worker or
# intelligence container.
#
# ONE IMAGE ON PURPOSE. There is no CORS anywhere in the server, so the app must reach `/api` on its
# own origin. Shipping them together means a deployment needs one service and no path rules, and the
# two halves cannot end up disagreeing about which host they are on.
#
# Multi-stage so the build's dependencies do not ship. Non-root because nothing here needs to be.
#
#   docker build -f server/Dockerfile -t botos:latest .

FROM oven/bun:1.4.3 AS deps

WORKDIR /app

# Manifests before sources, so a source change does not reinstall the world.
COPY package.json bun.lock ./
# The shared tsconfig, which every package extends. Vite reads it while transforming and fails
# without it, in a stack trace that names esbuild rather than a missing file.
COPY tsconfig.base.json tsconfig.base.json
COPY bunfig.toml bunfig.toml
# Read by `shared/client-version.ts` (`import policy from "../release-policy.json"`), which both the
# app and the server import, so the app build and the runtime each need it at the repository root.
COPY release-policy.json release-policy.json
COPY app/package.json app/package.json
COPY server/package.json server/package.json
COPY shared/package.json shared/package.json
COPY toolkit/package.json toolkit/package.json
COPY extension/package.json extension/package.json
COPY management-agent/package.json management-agent/package.json
COPY cli/package.json cli/package.json
COPY packages/avatars/package.json packages/avatars/package.json
RUN bun install --frozen-lockfile


FROM oven/bun:1.4.3 AS prod-deps

WORKDIR /app

COPY package.json bun.lock tsconfig.base.json bunfig.toml release-policy.json ./
COPY app/package.json app/package.json
COPY server/package.json server/package.json
COPY shared/package.json shared/package.json
COPY toolkit/package.json toolkit/package.json
COPY extension/package.json extension/package.json
COPY management-agent/package.json management-agent/package.json
COPY cli/package.json cli/package.json
COPY packages/avatars/package.json packages/avatars/package.json
RUN bun install --frozen-lockfile --production \
  --filter server --filter @openbot/shared --filter @openbot/toolkit


FROM deps AS app-build

# `prebuild` generates the app's config, so the app is built through its own script rather than by
# calling vite directly, or the generated file is missing and the build fails on an import.
COPY app app
COPY scripts scripts
COPY shared shared
COPY toolkit toolkit
# The server's source too: `generate-app-config` reads the tenant package through
# `server/src/tenant-package`, so the app cannot be built without it.
COPY server server
COPY examples examples
COPY packages/avatars packages/avatars
RUN bun run --filter supabots-avatars build && bun run --cwd app build


FROM oven/bun:1.4.3 AS runtime

# Not root. The API opens a socket and talks to Postgres; neither needs privileges, and a Chromium
# container is a separate image with its own reasons.
RUN groupadd --system --gid 1001 botos \
  && useradd --system --uid 1001 --gid botos botos

WORKDIR /app

COPY --from=prod-deps /app/node_modules node_modules
COPY --from=prod-deps /app/package.json package.json
COPY --from=prod-deps /app/bun.lock bun.lock
COPY --from=prod-deps /app/release-policy.json release-policy.json
COPY --from=prod-deps /app/server/node_modules server/node_modules
COPY --from=prod-deps /app/toolkit/node_modules toolkit/node_modules
# shared files import zod at runtime, and the isolated install resolves it from shared/node_modules
COPY --from=prod-deps /app/shared/node_modules shared/node_modules

COPY server server
COPY shared shared
# The egress rules and their matcher. `server/src/computer/policy-network.ts` imports them from the
# computer's source rather than keeping a copy, so the server checks a navigation against the same
# rules the computer's filter enforces. It needs Node built-ins and `shared/`, nothing installed, so
# the one file is enough. Without it the server exits on its first import.
COPY agent-computer/src/egress.ts agent-computer/src/egress.ts
COPY toolkit toolkit
COPY examples examples

# The built app, served by the process below. `APP_DIST_DIR` is what turns that on, so an image
# without this layer is still a working API.
COPY --from=app-build /app/app/dist app/dist
ENV APP_DIST_DIR=/app/app/dist

USER botos:botos

# Public release identity is baked into the final image, independently of installation sidecars.
ARG SUPABOTS_BUILD_VERSION
ARG SUPABOTS_BUILD_COMMIT
ARG SUPABOTS_BUILD_DISTRIBUTION_ID
ARG SUPABOTS_BUILD_REPOSITORY
ARG SUPABOTS_BUILD_CHANNEL
ENV SUPABOTS_BUILD_VERSION=${SUPABOTS_BUILD_VERSION} \
    SUPABOTS_BUILD_COMMIT=${SUPABOTS_BUILD_COMMIT} \
    SUPABOTS_BUILD_DISTRIBUTION_ID=${SUPABOTS_BUILD_DISTRIBUTION_ID} \
    SUPABOTS_BUILD_REPOSITORY=${SUPABOTS_BUILD_REPOSITORY} \
    SUPABOTS_BUILD_CHANNEL=${SUPABOTS_BUILD_CHANNEL}

# Where this server runs, said by the image so no deployment has to. On a single-user BotOS outside a
# container only callers on this machine are the administrator; in here every caller arrives through
# the container engine's network, so that rule would refuse everybody. See `singleUserAccess` in
# server/src/config.ts.
ENV SUPABOTS_IN_CONTAINER=true
ENV NODE_ENV=production
ENV PORT=3001
EXPOSE 3001

WORKDIR /app/server

LABEL org.opencontainers.image.title="BotOS" \
      org.opencontainers.image.description="Self-hosted multi-agent workspace: API, web app, threads and routines in one process" \
      org.opencontainers.image.licenses="MIT"

# Startup applies the Drizzle and `intelligence_lite` migrations idempotently before serving
# (`server/src/index.ts`), so a fresh database needs nothing run beforehand. Run one replica per
# database; two starting at once would race on the migration.
CMD ["bun", "src/production-entry.ts"]
