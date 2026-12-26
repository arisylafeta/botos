# Releasing SupaBots

SupaBots releases are cut directly from this repository using GitHub Releases and self-hosted OCI
container images (`ghcr.io/arisylafeta/supabots` and `ghcr.io/arisylafeta/supabots-agent-computer`).
Zero proprietary CDN mirrors, closed images, or external cloud accounts are required.

## Pre-Release Verification

Every release commit must pass the full quality and scorecard gates on `main`:

```sh
bun run sync:registries --check
bun run scorecard:check
bun run format:check
bun run lint
bun run typecheck
bun run test:offline
```

## Cutting a Release

1. Update `## Unreleased` in [CHANGELOG.md](../CHANGELOG.md) to the target version (`## X.Y.Z`) and
   bump `"version"` in root `package.json`.
2. Merge the release PR to `main` and tag `vX.Y.Z`.
3. Build and publish the multi-arch container images (`linux/amd64`, `linux/arm64`) from
   `server/Dockerfile` and `agent-computer/Dockerfile` to `ghcr.io/arisylafeta/supabots:vX.Y.Z`
   and `ghcr.io/arisylafeta/supabots-agent-computer:vX.Y.Z`.
4. Optionally sign images with [cosign](https://docs.sigstore.dev/cosign/) against
   [docs/cosign.pub](cosign.pub):

   ```sh
   cosign verify --key docs/cosign.pub --insecure-ignore-tlog=true ghcr.io/arisylafeta/supabots:vX.Y.Z
   ```

## Deploying a Release

Pin an exact tag or digest in `infra/.env` and deploy with Compose (see
[infra/README.md](../infra/README.md) and [docs/deployment.md](deployment.md)):

```sh
cd infra
docker compose pull && docker compose up -d
```

Database migrations run automatically at server startup under a PostgreSQL advisory lock
(`server/src/db/apply-migrations.ts`). Never edit committed `server/drizzle/*.sql` files.
