# Spec: OpenAI `gpt-live-1.1` Voice + Pi/Gemini Brain (`/lab` Weekend 1 MVP)

> **Status:** Revised after Principal Engineer review (all 7 blocking items resolved; ready for ticket approval)
> **Target Deadline:** Sunday, December 20, 2026 (`docs/ROADMAP.md` Phase 1)
> **Exit Scenarios:** `S1` (Natural Think-and-Talk) and `S2` (Mid-Flight Interruption & Steer)

---

## 1. Goal & Architecture

Add OpenAI's full-duplex **`gpt-live-1.1`** model (`/v1/live/sessions`) behind BotOS's `server/src/voice/` seam using **Client Delegation** and a server-side **Sideband WebSocket**, paired with a fresh **Pi runtime** (`PiAgUiAgent`) per delegation (running Gemini / Neon or any configured model) and a distraction-free Liquid Glass `/lab` page (`app/src/routes/_authed/lab.tsx`).

```text
Browser (_authed/lab.tsx + app/src/lib/voice/live.ts via tryClient)
  │  WebRTC Audio (full-duplex)        Streaming fetch SSE: GET /api/voice/live/events?callId=...
  │  POST /api/voice/live/calls        DELETE /api/voice/live/calls/:callId (keepalive: true)
  ▼                                    ▲  ({ kind: "state" | "commentary" | "visual" })
OpenAI gpt-live-1.1                    │
  POST /v1/live/sessions ──► returns { session.id, transport.sdp }
  ▲
  │  Sideband WS: wss://api.openai.com/v1/live/sessions/{session_id}/attach
  │  ◄── session.input_transcript.delta / session.output_transcript.delta
  │  ◄── session.delegation.created / session.delegation.cancelled
  │  ──► session.commentary.append ({ delegation_id, content <= 1600 chars })
  ▼
BotOS Server (server/src/voice/live-sideband.ts)
  │  TranscriptRingBuffer (coalesced turns + monotonic seq) + generation-fenced AbortController
  ▼
Fresh PiAgUiAgent per delegation (wired from server/src/index.ts with Vault/OAuth + bot tools)
```

---

## 2. Env & Config Contract (`server/src/voice/config.ts`)

Keep voice credentials isolated from chat/dictation keys, supporting `BOTOS_*` precedence with legacy `VOICE_*` fallback (preserving exact `"VOICE_PROVIDER"`, `"VOICE_MODEL"`, `"VOICE_API_KEY"` tokens in error messages so existing tests stay green; also document `BOTOS_VOICE_*` in `.env.example`):

| Env Var | Values / Default | Notes |
|---|---|---|
| `BOTOS_VOICE_PROVIDER` / `VOICE_PROVIDER` | `"openai-live" \| "openai-realtime" \| "xai-realtime"` | Existing `openai-realtime` and `xai-realtime` paths stay 100% untouched. |
| `BOTOS_VOICE_MODEL` / `VOICE_MODEL` | Defaults to `"gpt-live-1.1"` when provider is `"openai-live"` | Still required for legacy providers. |
| `BOTOS_VOICE_API_KEY` / `VOICE_API_KEY` | Required OpenAI API key | Never sent to the browser. |
| `BOTOS_VOICE_NAME` / `VOICE_NAME` | Default `"marin"` (`openai-live`/`openai-realtime`), `"ara"` (`xai-realtime`) | |
| `BOTOS_VOICE_BRAIN_MODEL` | Optional override (e.g. `google/gemini-2.5-flash`) | Falls back to workspace `runtimeModel` via `resolveRuntimeModelApiKey` / `resolvePiProviderAuth`. |

---

## 3. Server Design (`server/src/voice/` + `server/src/index.ts` + `server/src/http-server.ts`)

### 3.1 Dedicated `/api/voice/live/*` Routes (Zero Collision with Channel Chat)
Instead of overloading `POST /api/voice/calls` (which requires `channelId` and drives `channel-chat.tsx`'s `VoiceSession`), `/lab` uses dedicated endpoints inside `server/src/voice/routes.ts`:
- **`POST /api/voice/live/calls`** (`x-openbot-voice: 1`, `requireUser`): Accepts `{ botId, sdp }`. Loads bot profile via `profiles.get(actor, botId)`, creates the OpenAI Live session, attaches the sideband, enforces per-user cap (**max 1 active live session per user** — cleanly closes/replaces any prior one) and global cap (**64**), generates `callId = crypto.randomUUID()`, and returns `{ transport: "webrtc", sdp, callId }`. Never returns or logs upstream `sessionId`.
- **`DELETE /api/voice/live/calls/:callId`** (`x-openbot-voice: 1`, `requireUser`): Verifies `entry.ownerUserId === actor.id` (returns `404` for both missing and unowned `callId` to prevent enumeration), tears down sideband + active Pi run.
- **`GET /api/voice/live/events?callId=...`** (`requireUser`): Verifies `entry.ownerUserId === actor.id` (`404` otherwise), caps listeners at **4 per `callId`**, pushes the current state snapshot immediately on subscribe, sends SSE keepalive comments (`: ping\n\n`) every **8s**, sets `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-store`, `X-Accel-Buffering: no`, and cleans up on `req.raw.signal` abort and stream `cancel()`.
- **Bun Idle Timeout (`server/src/http-server.ts` & `app/serve.ts`):** Call `server.timeout(request, 0)` for `/api/voice/live/events` (and `30` for `/api/voice/live/calls`) so Bun's 10s default `idleTimeout` never kills the live SSE stream.

### 3.2 `live-provider.ts` & `prompts.ts`
- `live-provider.ts`: `POST https://api.openai.com/v1/live/sessions` with `delegation: { type: "client", acknowledgement_delay_ms: 0 }`, `model: config.model`, `voice: config.voice`, `instructions`, and `transport: { type: "webrtc", sdp }`. Asserts `201 Created`, reads bounded JSON (`MAX_VOICE_SDP_BYTES + 64 KB`), validates `session.id` and `isVoiceSdp(transport.sdp)`. If handshake/attach aborts or fails after `201 Created`, best-effort closes/cancels the upstream session cleanly.
- `prompts.ts`: Resolves standalone markdown prompts via `join(import.meta.dir, "prompts", ...)` (works in both repo root `bun test` and `server/Dockerfile` `WORKDIR /app/server`). Interpolates variables in a **single regex pass** (`/\{\{(\w+)\}\}/g`) with `JSON.stringify(agentName)` so bot names cannot double-interpolate or inject instructions.
  - [`server/src/voice/prompts/live-voice-system.md`](../../server/src/voice/prompts/live-voice-system.md)
  - [`server/src/voice/prompts/live-brain-system.md`](../../server/src/voice/prompts/live-brain-system.md)

### 3.3 `live-sideband.ts` (Lifecycle, Coalesced Buffer & Race-Free Pi Bridge)
- **Reconnect vs Teardown:** On abnormal WS close (`code !== 1000`) while `callId` is still open, attempt max **2 bounded reconnects** (`250ms`, `1000ms`). Tear down permanently on clean `1000` close, exhausted reconnects, `DELETE /api/voice/live/calls/:callId`, or **15-minute hard TTL**.
- **Outbox & Backpressure:** Bounded outbox (`MAX_OUTBOX = 32`). While WS is `CONNECTING`, queue final synthesis (dropping intermediate progress milestones if saturated); on `open`, flush queued entries only if their `generation` still matches `this.generation`.
- **Coalesced `TranscriptRingBuffer`:** Coalesce consecutive `session.input_transcript.delta` / `session.output_transcript.delta` chunks by role into turn entries (capped at `MAX_TURNS = 24`, `MAX_CHARS = 16_000`) with monotonic `seq` IDs (tracking `lastDelegatedSeq`, never raw array indices).
- **Fresh `PiAgUiAgent` per Delegation (Wired from `server/src/index.ts`):**
  - `server/src/index.ts` injects a `voiceBrain` factory into `createApp` → `createVoiceRoutes` that resolves `BOTOS_VOICE_BRAIN_MODEL` (fallback `runtimeModel`), Vault/OAuth credentials, and bot tools/subagents for `(actor, botId)`.
  - Each `session.delegation.created` instantiates a **fresh `PiAgUiAgent`** (avoiding `PiAgUiAgent` instance mutation and `TurnRunner` thread-lock `409` races on rapid `S2` barge-ins).
  - On `session.delegation.created` (`id`): increment `generation`, abort any active Pi run (`AbortController` + unsubscribe RxJS `Observable`), snapshot bounded `partialFindings` (max **8 entries / 2,000 chars**), and launch the new Pi run.
  - On `session.delegation.cancelled`: abort active Pi run cleanly without starting a new turn.
  - **Stale-write fence:** Every `session.commentary.append` checks `gen === this.generation && !abort.signal.aborted`.
- **Commentary Cadence:**
  - **`t = 0s`:** Zero backend commentary (lets `acknowledgement_delay_ms: 0` speak the 3–6 word heads-up cleanly).
  - **Mid-flight (`PARTIAL`):** Throttled to max **1 append every 4.0s**, ≤80 tokens, speakable findings only.
  - **Final synthesis:** Never throttled — dispatched immediately on `RUN_FINISHED` (≤1600 chars, split at sentence boundaries if longer).

---

## 4. Minimal `/lab` UI & 6 Awkward States (`app/src/routes/_authed/lab.tsx`)

Placed under `_authed/lab.tsx` (NOT `_authed/_app/`) so `/lab` has a calm, distraction-free full-screen Liquid Glass canvas with zero `<AppSidebar />` or `<MobileTabBar />` clutter:
- **Browser Transport (`app/src/lib/voice/live.ts`):** Uses `tryClient` (`app/src/lib/client.ts`) streaming `fetch` for SSE (zero `EventSource` usage — compliant with `biome.json`), `fetch(..., { keepalive: true })` + `pagehide` for `DELETE /api/voice/live/calls/:callId`, and adds clean `rule: "temporary"` allowlist entries in `api/client-boundary.allow.ts` (scoped to Phase 1 `/lab`).
- **UI Layout:**
  - **Top Floating Pill (`rounded-full`):** Bot selector + brain badge (`Gemini / Neon`) + `End` circle button.
  - **Center Stage:** Direct `BotAvatar` (`packages/avatars`, `avatarFromSeed(bot.avatarSeed)`, `theme={useThemeKey()}`, `220px`, `finish="liquid-glass"`, `darkModeGlasses={true}`, no circular frame) + 1-line status pill + soft-masked 2-line caption strip.
  - **Bottom Floating Dock (`rounded-full`):** Circular `Mute` + primary `Call / End` icon buttons.
- **6 Awkward States (Aligned to `packages/avatars`):**
  - `IDLE`: `agentStatus="idle"`, `expression="attentif"`, `follow={true}`.
  - `LISTENING`: `state="idle"`, `expression="curieux"`, subtle mic-RMS scale.
  - `THINKING`: `agentStatus="thinking"`, subtle float, shimmering `Thinking…` pill.
  - `PARTIAL`: brief timed `state="notify"` beat on each new commentary → `agentStatus="working"`, 1-line caption gist.
  - `INTERRUPTED`: brief timed `state="wide"` (`0.4s`) → `expression="attentif"`, `Steering…` pill (`600ms`).
  - `ERROR`: brief timed `state="alert"` (`1.2s`) → `state="idle"` + `expression="confus"`, `--destructive` pill + circular `Retry`.
- **Phase 2 Hook:** Center stage accepts optional `visualArtifact: { type: "svg" | "html"; payload: string } | null` (always `null` in Phase 1) fed by `{ kind: "visual" }` SSE events next week.

---

## 5. Ruthless Cuts (Out of Scope for Weekend 1)
1. No `render_visual` / live SVG/HTML canvas (Phase 2).
2. No voice transcript DB persistence changes (`sessions.ts` untouched).
3. No edits to `channel-chat.tsx` or existing `openai-realtime` / `xai-realtime` calls.
4. No custom swarm scheduler (reuses existing bot tools/subagents if configured).

---

## 6. Tickets (Vertical Slices & Verification Gates)

Tracked locally in this spec (no extra GitHub Issues).

| Ticket | Title | Owns (files) | Depends on | Verification Gate (Done when) |
|---|---|---|---|---|
| **VL-1** | `gpt-live-1.1` Config, Single-Pass Prompt Loader & Handshake | `server/src/voice/{config,provider,live-provider,prompts}.ts`, `server/src/voice/prompts/*.md`, `.env.example`, `server/tests/voice-provider.test.ts` | — | `bun test server/tests/voice-provider.test.ts` green (`gpt-live-1.1` defaults, `import.meta.dir` single-pass prompt loader, mocked `POST /v1/live/sessions`, zero regression on `openai-realtime`/`xai-realtime` & error tokens). |
| **VL-2** | Sideband WS Bridge, Coalesced Buffer & `S1`/`S2` Fence | `server/src/voice/live-sideband.ts`, `server/tests/voice-live-sideband.test.ts` | **VL-1** | `bun test server/tests/voice-live-sideband.test.ts` green with mocked `WebSocketServer` + scripted fresh `PiAgUiAgent` proving `S1` (delegation, 4s mid-flight throttle, immediate final synthesis), `S2` (barge-in abort + RxJS unsubscribe, stale-write fence, `partialFindings` carryover, `delegation.cancelled`), abnormal WS reconnect, and outbox flushing. |
| **VL-3** | Live Routes, `index.ts` Brain Wiring, Bun Timeout & `/lab` UI | `server/src/voice/routes.ts`, `server/src/app.ts`, `server/src/index.ts`, `server/src/http-server.ts`, `app/serve.ts`, `app/src/lib/voice/live.ts`, `app/src/routes/_authed/lab.tsx`, `app/src/routeTree.gen.ts`, `api/client-boundary.allow.ts`, `server/tests/voice-routes.test.ts` | **VL-2** | `bun test server/tests/voice-*.test.ts api/client-boundary.test.ts`, `bun run lint`, `bun run typecheck`, and `bun run --cwd app build` all exit 0; `/lab` renders all 6 states with `BotAvatar` and clean teardown on hangup/`pagehide`. |
| **VL-4** | Live Smoke & Scenario Gate (`S1` & `S2`) | `/root/bots-deploy/.env` (runtime config) + live verification | **VL-3** | Live call on `https://bots.arisylafeta.com/lab` passes `S1` (<3s first response, concise spoken answer) and `S2` (<500ms barge-in, steered completion without restart). |
| **VL-5** | Full Bot Wiring, Shared Voice↔Chat Thread & Structured Voice Trace Logs | `server/src/index.ts`, `server/src/agents/agent-resolver.ts`, `server/src/copilot.ts`, `server/src/threads/{store,server}.ts`, `server/src/voice/live-sideband.ts`, `server/tests/voice-live-sideband.test.ts`, `app/src/routes/_authed/lab.tsx`, `docs/ROADMAP.md`, `docs/plans/openai-live-voice.md` | **VL-4** | `liveVoice.createBrainRunner` resolves the full Bot via `actorAgentResolver` + headless computer tools + shared 1-on-1 `channelStore.direct` thread (loads recent chat history & persists completed voice turns without lock contention); structured JSON voice trace logs emit with zero secrets/PII; `/lab` shows subtle brain-active indicator during `THINKING`/`PARTIAL`; all voice tests, guardrails, lint, typecheck, and app build pass. |
