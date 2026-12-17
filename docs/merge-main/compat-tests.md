# App tests that run the merged app against Ari's server routes (server/src)

Author: app fix agent. Tree: /root/scratch/main-merge/wt (merge-main). Run from app/ with `bun test ./tests/<file>`.

## The headline

Ari's server (server/src, identical to ari-main) serves **no `/api/v2` route at all**
(`grep -rn "/api/v2/" server/src` finds only an Expo push URL in delivery/push.ts). Its API lives at
`/api/agents`, `/api/plugins`, `/api/setup`, `/api/route`, `/api/routines`, `/api/admin/enterprise/...`,
`/api/me`, `/api/channels`, and so on (server/src/app.ts).

The merged app follows upstream: every data read and write goes through the orval-generated client
at `/api/v2/organizations/{organizationId}/...` (`app/src/lib/api/generated/**`, about 100 files in
app/src/lib call it via `organizationId()`).

Ari's app bridged the gap for Bots only, with `app/src/lib/api/served-today.ts`: a table that
rewrote `/api/v2/organizations/*/bots[/{id}]` to `/api/agents[/{id}]` and renamed the envelope
(`{agents}` to `{bots}`), wired into `app/src/lib/api/request.ts` (`servedToday(url, method)`), plus
`export const ORGANIZATION_ID = "default"`. Upstream removed both, because upstream's server serves v2.
The merged tree has upstream's request.ts (no served-today.ts, no ORGANIZATION_ID).

So the merged app cannot talk to Ari's server as-is. This is a product-level incompatibility, not a
test problem: docker-compose.yml builds the server from server/Dockerfile (Ari's), so a stack started
from this tree would serve an app whose calls to `/api/v2/...` all 404. The orchestrator needs to
decide between (a) running upstream's server image, (b) porting a v2 layer into Ari's server, or
(c) restoring and extending a served-today shim in the app. A Bots-only shim would not be enough
(see the endpoints below).

## Per test

All 9 are **genuine app↔Ari-server incompatibilities**. None is markup-only, so I fixed none of them.

| Test | Classification | Evidence |
|---|---|---|
| agent-api-path.test.ts | genuine (API v2) | Mounts `createAgentRoutes` (server/src/agents/routes.ts) behind fetch and only accepts paths starting with `/api/agents/` ("unexpected request; never forward"). `agentQueryOptions` (app/src/lib/agents/queries.ts:109) now calls generated `getBot(organizationId(), id)` → `/api/v2/organizations/default/bots/{id}`, and the mutations call the v2 bots operations. Ari's served-today shim, which mapped these to `/api/agents`, was removed upstream. |
| bot-setup.test.tsx | genuine (API v2) | Same server routes (`createAgentRoutes`) behind fetch, with only `/api/agents/*` and `/api/admin/enterprise/me` served. Setup reads the Bot via `agentQueryOptions` → `/api/v2/organizations/{org}/bots/{id}` and renames via the v2 PATCH. 6 of the tests fail waiting for data that never arrives. |
| bot-your-skills-personal.test.tsx | genuine (module removed + API v2) | `SyntaxError: Export named 'saveSkillMutationOptions' not found in module app/src/lib/plugins/mutations.ts`. Upstream moved it to app/src/lib/skills/mutations.ts, where it calls generated `replaceSkill(organizationId(), slug, ...)` → `PUT /api/v2/organizations/{org}/skills/{slug}`. Ari's server's skills write is `POST /api/plugins/skills` (createPluginRoutes, server/src/plugins/routes.ts), which is what the test mounts. Fixing the import alone would still send v2 requests that the fake does not route to Ari's plugin routes. |
| bots-api-today.test.ts | genuine (shim + constant removed) | `SyntaxError: Export named 'ORGANIZATION_ID' not found in module app/src/lib/api/request.ts`. The test exists to prove the generated Bots client works against "today's server" through Ari's `served-today.ts` table. Its fetch answers `/api/agents*` only and returns 404 for `/api/v2/...`. Upstream deleted both `served-today.ts` and `ORGANIZATION_ID`. **Side effect:** while this file sits in app/tests, `organization-address.test.ts` ("no request names an organization itself") fails, because it scans app/tests for the removed `ORGANIZATION_ID` constant and finds 7 uses in this file (lines 18, 172, 205, 210, 224, 238, 250). |
| permissions-describe.test.tsx | genuine (API v2) | The fake serves Ari's `/api/admin/enterprise/capabilities/{translate,preview,batch}` from server/src/admin/capability-changes. The app now calls generated `translateCapabilityChanges` / `previewCapabilityChanges` / `batchUpdateCapabilities` → `/api/v2/organizations/{org}/capabilities/translate`, `/capabilities/preview`, `/capabilities/batch-update` (app/src/lib/capability-changes/{translate,queries,mutations}.ts). The reading and the preview never arrive. 2 of 4 tests fail; the 2 that pass need no server. |
| route-long-message.test.ts | genuine (API v2) | Mounts `createRoutingRoutes` (server/src/routing/routes.ts) at `/api/route`. `routeMessage` (app/src/lib/channels/route.ts) now posts to `/api/v2/organizations/default/conversations/route` (error: "unexpected /api/v2/organizations/default/conversations/route"). |
| routines-no-worker.test.ts | genuine (module removed upstream) | `SyntaxError: Export named 'stoppedRoutinesGuidance' not found in module app/src/lib/routines/queries.ts`. `SweepRecord`, `nothingIsFiring` and `stoppedRoutinesGuidance` exist only in base-ari (queries.ts and routines-list.tsx). The merged routines list is upstream's v2 `listRoutines` (`/api/v2/organizations/{org}/routines`), whose schema in api/openapi.yaml has no sweep or worker record. Ari's server returns `sweep: sweepDto(sweptAt)` from `/api/routines` (server/src/routines/routes.ts:107). The "nothing is running your routines" warning is gone from the merged app, together with the data it read. |
| setup-checklist-editions.test.tsx | genuine (API v2) | Mounts `createSetupRoutes` (server/src/setup) and throws "unexpected" for anything that is not `/api/setup*`. The app reads the checklist with generated `getSetupChecklist(organizationId())` → `/api/v2/organizations/{org}/setup-checklist` (app/src/lib/setup/queries.ts:68). The list never renders: `Unable to find role="list" name "Setup"`. |
| skins-opendots-frame.test.tsx | genuine (API v2) | The fake serves `createAgentRoutes` at `/api/agents*`, plus `/api/me`, `/api/capabilities`, `/api/channels`, `/api/routines`, `/api/responsibilities`, `/api/proactive/settings`, `/api/memory` and `/api/bots/attention`. It also asserts that requests went to `/api/agents` (l.324) and `/api/memory` (l.624). The merged app reads all of these at `/api/v2/...` (bots, people/me, conversations, ...). The roster is empty, so "Your Bots" never draws, and every downstream assertion fails (nav links, Pause Ada, Lisbon conversation). 11 tests fail. None of the failures is a markup difference that would remain once the data arrives, and the requests it asserts on are Ari's addresses. |

## Note on browser-page (not one of the above)

`browser-page.test.tsx` fails identically in base-main and in base-ari (`error: Unexpected` loading
app/src/assets/openbot-logo.png under bun 1.3.14). This is a pre-existing failure.
