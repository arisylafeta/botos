# Ticket: Pay-Per-Call Tool Gateway (Treg) Alongside Composio

- **Status:** Potential / Future (Earned from Real Usage)
- **Area:** Connections / MCP & Tool Brokers (`server/src/plugins/`, `/connections`)

## Goal
Let a BotOS deployment use **both** a per-user OAuth SaaS broker (**Composio** / Arcade — Gmail, Slack, Calendar, GitHub, CRM) **and** a pay-per-call API tool gateway (**Treg** `treg.to` — enrichment, scraping, SEO, image/video/voice APIs billed per call) side-by-side without choosing one or the other.

## Two-Phase Path

### Phase 1 — Zero-Code (Available Today)
- Add Treg as a remote MCP server via **`/connections` → `+ Add server`** (`https://treg.to/mcp/v2/` + Treg API token).
- Coexists immediately with Composio; per-Bot `plugin_grants` work automatically.

### Phase 2 — Native Multi-Broker & Spend UX (If Earned by Usage)
1. **Lift the single-broker invariant** in `server/src/plugins/provider-wiring.ts` and `server/src/plugins/broker.ts` so a deployment can run an OAuth SaaS broker (`composio` / `arcade`) **and** a pay-per-call tool gateway (`treg`) simultaneously.
2. **DB migration:** Widen the `provider IN ('composio', 'arcade')` `CHECK` constraints on `brokered_connections`, `brokered_accounts`, and `brokered_identities`.
3. **Treg adapter + catalog:** Implement `VendorTransport` / directory listing for Treg's pay-per-call catalog with real logos in `AppIcon` / `brand-logos.ts` and optional per-call cost / balance badge in `/connections` and Bot activity logs.

## Non-Goals (For Now)
- Do not replace Composio or refactor the single-broker architecture until Phase 1 (remote MCP) proves real daily usage and hits concrete UX/visibility limits.
