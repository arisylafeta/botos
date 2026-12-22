# infra/

Everything needed to run BotOS on one machine, plus optional Terraform/OpenTofu to create that machine and its DNS record.

| File | What it is |
| --- | --- |
| `compose.yaml` | `postgres` + `botos`, plus the optional `caddy` (HTTPS) and `computer` (sandbox) profiles |
| `compose.build.yaml` | Override that builds the images from this checkout instead of pulling them |
| `Caddyfile` | Automatic HTTPS and WebSocket/SSE proxy for `SUPABOTS_DOMAIN` → `botos:3001` |
| `.env.example` | Every setting the stack reads. Copy it to `.env` |
| `terraform/` | Hetzner Cloud server + firewall + Cloudflare DNS + cloud-init bootstrap |

## Networks

- `data` (internal, no egress): `postgres` and `botos` only.
- `default`: `botos`, `caddy`, `agent-computer`.

`agent-computer` runs a Bot's shell and browser, so it is never on `data` and cannot reach Postgres. Postgres publishes no port. `botos` publishes only `127.0.0.1:${SUPABOTS_PORT:-3200}`, and public traffic goes through Caddy on 80/443.

## Docker Compose (laptop or an existing server)

Requires Docker with the Compose v2 plugin.

```sh
cd infra
cp .env.example .env && chmod 600 .env
# Fill in POSTGRES_PASSWORD (openssl rand -hex 32), KEY_ENCRYPTION_KEY (openssl rand -base64 32)
# and at least one model provider.
docker compose up -d
docker compose ps        # botos should be "healthy"
```

Open <http://localhost:3200>. Migrations run when the server starts. Out of the box `.env` runs single-user mode: one administrator, no sign-in, served on loopback only.

### Public domain with HTTPS

1. Point an A (and AAAA) record for your domain at the server, and open ports 80 and 443.
2. In `.env`:
   - set `SUPABOTS_DOMAIN=bots.example.com` and `COMPOSE_PROFILES=caddy`
   - delete `SUPABOTS_SINGLE_USER` and `TRUSTED_ORIGINS`. The server refuses to start in single-user mode on a public address. `TRUSTED_ORIGINS` and `SUPABOTS_PUBLIC_URL` are derived from the domain.
   - configure sign-in: `BETTER_AUTH_URL=https://<domain>`, `BETTER_AUTH_SECRET`, `INITIAL_ADMIN_EMAILS`, `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET`. The redirect URI is `https://<domain>/api/auth/callback/google`.
3. `docker compose up -d`. Caddy obtains the certificate on the first request.

### Agent computer sandbox

Add `computer` to `COMPOSE_PROFILES`. Then set `AGENT_COMPUTER_URL=http://agent-computer:4100` and the same `COMPUTER_TOKEN` (`openssl rand -hex 32`) for both services in `.env`.

### Building images locally

Until the images are published to `ghcr.io/arisylafeta/`, or to run your own changes:

```sh
docker compose -f compose.yaml -f compose.build.yaml up -d --build
```

### Operating

```sh
docker compose logs -f botos
docker compose pull && docker compose up -d      # update
docker compose exec postgres pg_dump -U botos botos > botos-$(date +%F).sql   # backup
```

Back up `KEY_ENCRYPTION_KEY` with the database. Without that key, the stored credentials cannot be decrypted.

## Terraform / OpenTofu (fresh VPS + DNS)

Creates a Hetzner Cloud server (Ubuntu 24.04), a firewall that allows only 22/80/443, and Cloudflare A/AAAA records for `botos_domain`. cloud-init then installs Docker and the Compose plugin, writes `compose.yaml`, `Caddyfile` and `.env` to `/opt/botos`, and generates `POSTGRES_PASSWORD` and `KEY_ENCRYPTION_KEY` on the server.

No secrets go into user data or Terraform state: the model keys and sign-in settings are added over SSH.

You need:
- a Hetzner Cloud API token (read/write)
- a Cloudflare API token with DNS edit permission on the zone
- the zone ID

```sh
cd infra/terraform
cp terraform.tfvars.example terraform.tfvars     # domain, zone ID, SSH public key
export TF_VAR_hcloud_token=...  TF_VAR_cloudflare_api_token=...
tofu init && tofu apply                          # or: terraform init && terraform apply
```

Then:

```sh
$(tofu output -raw ssh_command)
cat /opt/botos/NEXT_STEPS.txt
nano /opt/botos/.env        # model provider + sign-in
cd /opt/botos && docker compose up -d
```

To follow the first boot, run `cloud-init status --wait` on the server.

Notes:
- The server ignores later changes to `user_data` and `image`, so editing the templates never replaces the machine or its database. To update a running server, copy the files to `/opt/botos` over SSH.
- `cloudflare_proxied` is off by default so Caddy terminates TLS itself. If you turn it on, set the zone's SSL mode to Full (strict).
- Narrow `ssh_allowed_cidrs` to your own address.
- `tofu destroy` deletes the server **and its database**. Take a backup first.
