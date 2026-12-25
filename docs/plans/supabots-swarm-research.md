# SupaBots Bot Swarms — Research & Future Architecture Plan (Post-Background Agents)

> **Status:** Research & design blueprint (post-Background Agents Slices 0–5). Complements [swarm-engine-inspiration.md](swarm-engine-inspiration.md) (Capy + Antigravity native swarm) with primary-source lessons from 16+ open-source swarm systems audited in Dec 2026 (`Ovich/swarmstorm`, `gastownhall/beads`, `openai/symphony`, `OrchestratorInc/agent-orchestrator`, `nicobailon/pi-subagents`, `heymegabyte/agent-skills`, `EzyTeamG/AWO`, `jayminwest/overstory`).

---

## 1. Core Thesis: How SupaBots Bots Should Run Swarms

Once Background Agents (Slices 0–5) are live, a SupaBots Bot can talk to individual workers (Claude Code, Antigravity `agy acp`, Codex, Pi, Hermes, OpenClaw, OpenCode, Gemini CLI). The **next evolution** is letting a Bot act as a **Swarm Captain** coordinating 3 to 30+ Background Agents on one coherent goal without context rot, merge collisions, runaway spend, or rubber-stamp approvals.

The single biggest engineering lesson across 16+ open-source swarm frameworks is:

> **Never enforce safety, file-ownership, merge ordering, or spend invariants in prompt prose alone.** Put deterministic mechanics into the **SupaBots Postgres/runtime engine**, and keep Bot prompts/skills tiny (~150 lines) for judgment, slicing, and choreography.

---

## 2. What We Steal (and What We Explicitly Reject)

### Steal Into SupaBots

| Primitive | Source | How It Lives in SupaBots |
| :--- | :--- | :--- |
| **Live Worktree Diff Watching + Mid-Flight Collision Negotiation** | `Ovich/swarmstorm` | Runtime periodically polls `git status --porcelain` across active `GitWorktreeManager` checkouts and stores active file claims in Postgres. If Worker B touches a file claimed by Worker A, SupaBots posts a collision alert on the Swarm Board requiring coordination before merge. |
| **Serialized `merge-lock` Gate** | `Ovich/swarmstorm` + `gastown` Refinery | Only one branch lands onto the target integration branch at a time (Postgres advisory lock -> rebase -> narrow verification -> fast-forward -> post-merge check). Dirty merges bounce straight back to the owning Background Agent's worktree. |
| **Compile-Time `ownedPathsOverlap` + SHA-Pinned Test Receipts** | `heymegabyte/agent-skills` (`swarm-execution-kernel.ts`) | Before dispatching a wave, runtime normalizes `owned_paths` and rejects concurrent overlapping writers unless linked by a `depends_on` DAG edge. Every worker completion card stores `(commit_sha, verify_cmd, exit_code, acceptance_digest)` captured *at* `HEAD` — post-test edits invalidate the receipt. |
| **External Crash-Proof Task DAG + Repo `WORKFLOW.md` + Host Secret Isolation** | `gastownhall/beads` + `openai/symphony` `SPEC.md` | Task DAG and append-only `#seq` board live in Postgres (never inside one LLM's context window). Optional repo-checked `WORKFLOW.md` defines build/test/merge policy. External API/tracker secrets stay on the SupaBots host/tool proxy, never passed into worker containers. |
| **2-Strike Failure-Fingerprint Circuit Breaker** | `EzyTeamG/AWO` | Hash `(command, exit_code, normalized_error)` + `tree_sha` on every failed check. After 2 identical failures (or unchanged tree), halt worker retries automatically and surface a concise Escalation Card on `/board`. |
| **Independent Builder / Verifier Separation + Blind Competing Mode** | `Ovich/swarmstorm` + Boost / our 3-way A/B/C competition | Builders never self-certify. High-stakes specs/UI/algorithms can run in **`compete` mode** (2–3 blind Background Agents with distinct theses + 1 Judge/Merger Bot that scores gaps and overlaps). |
| **Automated CI & PR-Comment Bounce-Back** | `OrchestratorInc/agent-orchestrator` | GitHub/CI failure webhooks and PR review comments route directly back into the owning Background Agent's live session/worktree (bounded retries) before waking the human. |
| **Minimal-Token Typed Swarm Tools + Dual Caps + Pre-Spend Card** | `nicobailon/pi-subagents` + Capy + `warren` | Give Captain Bots ~7 tiny typed tools (~1.5k tokens total) with hard **active concurrency** AND **cumulative spawn/USD** caps bundled into ONE `/board` `SlideToConfirm` card when paid spend is expected. |
| **Anti-Swarm Admission Gate + Same-Session Pre-Hydration** | `jayminwest/overstory` (`STEELMAN.md`) + `am-will/swarms` | Overstory measured 20 agents = \$60/6h vs 1 agent = \$9/8h on tightly coupled work. Captain Bots refuse fan-out when edits are coupled; when fanning out, the Captain pre-hydrates exact file paths, contracts, and adjacent-worker boundaries in every worker brief. |

### Explicitly Reject (Proven Failure Modes)
- **Shared-checkout parallelism (`am-will/swarms`):** No git worktrees -> `.git/index.lock` races, cross-task staging pollution, and clobbered plan markdown.
- **Heavy MCP tool dumps & fake metrics (`ruvnet/ruflo`):** Massive context tax and performative orchestration theater.
- **Unbounded autonomous daemon factories (`gastown` runtime):** \$1k+/mo token burn, patrol loops debugging themselves, and Temporal+K8s ops bloat.
- **Corporate persona roleplay (`EzyTeamG/AWO` 53-seat studio):** Pure prompt noise with zero reliability gain.

---

## 3. Target SupaBots Data Model & Runtime Primitives (v2)

Built directly on top of Slice 1–5's `background_agents`, `background_agent_sessions`, `background_agent_runs`, `work_items`, `bot_goals`, and `action_cards`:

1. **`bot_swarms`** — Top-level swarm run (`id`, `owner_user_id`, `captain_bot_id`, `origin_thread_id`, `shape: 'sweep' | 'hillclimb' | 'build' | 'compete'`, `charter_json`, `status`, `max_concurrency`, `max_total_spawns`, `max_cost_usd_micros`, `spent_cost_usd_micros`, `action_card_id`).
2. **`bot_swarm_units`** — Durable DAG nodes (`id`, `swarm_id`, `role: 'builder' | 'verifier' | 'competitor' | 'judge'`, `background_agent_id`, `session_id`, `owned_paths_json`, `depends_on_json`, `status`, `attempt_count`, `last_failure_fingerprint`, `verified_commit_sha`, `receipt_json`).
3. **`bot_swarm_board_events`** — Append-only `#seq` coordination log (`seq BIGINT IDENTITY`, `swarm_id`, `sender`, `mentions_json`, `kind: 'brief' | 'claim' | 'collision' | 'handoff' | 'review' | 'stall' | 'done'`, `body`, `screenshot_meta_json`).
4. **`bot_swarm_file_claims`** — Live file-claim table updated from `GitWorktreeManager` diff snapshots (`swarm_id`, `unit_id`, `repo_rel_path`, `claimed_at`) with collision detection trigger.
5. **Lightweight Stall Monitor (`bg_agent.swarm_monitor` work item):** Periodic non-LLM Postgres check (zero tokens!) detecting stalled units, unanswered handoffs, or deadlocked wait chains and waking ONLY the Captain Bot or surfacing one `/board` card.

---

## 4. Minimal Captain Bot Tool Surface (~1.5k Tokens Total)

| Tool | Purpose |
| :--- | :--- |
| `swarm_plan` | Validate DAG + compile-time `ownedPathsOverlap` check + emit 1 pre-spend `/board` Approval Card if spend/risk thresholds trigger. |
| `swarm_dispatch_wave` | Launch ready disjoint units (or blind `compete` units) onto isolated `GitWorktreeManager` worktrees with pre-hydrated briefs and Settled Charter stop rules. |
| `swarm_status` | Compact delta read (`since_seq`, active units, file collisions, spend vs cap, failure fingerprints). |
| `swarm_steer` | Redirect, answer, or hot-swap model/driver on a live unit without dropping context. |
| `swarm_verify` | Spawn an independent read-only verifier against a unit's exact `commit_sha` + capture SHA-pinned receipt + Playwright screenshots. |
| `swarm_merge` | Acquire serialized `merge-lock`, rebase + fast-forward + run post-merge verification, bounce back on conflict. |
| `swarm_close` | Synthesize evidence, archive workers, record <=3 factual friction lines, close Goal. |

---

## 5. UX Surface (Zero New Top-Level Clutter)

- **Inside Bot Chat (Capy pattern):** One compact inline clickable worker list card (`[status] Unit title · Model · $cost`) that opens the live worker transcript/diff in the right side pane.
- **Inside `/background-agents` -> Mission Control:** Toggleable **Swarm View** grouping active runs by Swarm (`Charter`, live `File Claims / Collisions` strip, DAG wave status, spend bar, visual `Screenshot:` timeline).
- **Inside `/board` (Action Board):** Only 4 things appear for a swarm:
  1. **Live Progress / Swarm Card** (`status: "working"`, updated in place on one `sourceRef` per swarm: active workers, wave checklist, elapsed time, and live spend vs cap; morphs into the final review card when done).
  2. **Pre-Spend / Settled Charter Card** (`SlideToConfirm` before launching costly parallel waves).
  3. **Tier-2 / 2-Strike Escalation Card** (when a worker hits a dangerous command, 2 identical failures, or a broken charter assumption).
  4. **Final Verified Deliverable / Merge Card** (with SHA-pinned test receipt + real git diff + visual proof).

---

## 6. Suggested Rollout After Background Agents Slices 0–5 Land

- **Phase A (Local Development Workflow):** Use isolated git worktrees, compile-time owned-path overlap checks, SHA-pinned verification receipts, and serialized merge-lock discipline during multi-agent engineering runs.
- **Phase B (SupaBots v2.1 — Durable Swarm Graph + Guardrails):** Add `bot_swarms` / `bot_swarm_units` / `bot_swarm_board_events`, compile-time `ownedPathsOverlap`, serialized `merge-lock`, SHA-pinned receipts, and 2-strike failure-fingerprint circuit breaker.
- **Phase C (SupaBots v2.2 — Captain Tools, Live Diff Watching & Competing Mode):** Expose the 7 minimal Captain tools, live worktree `file_claims` collision detection, `compete` + Judge mode, and CI/PR webhook bounce-back.
- **Phase D (SupaBots v2.3 — Swarm UI, Live Progress Card & Stall Monitor):** Inline Capy worker list in chat, in-place **Live Progress / Swarm Action Card** on `/board`, Mission Control Swarm View, and zero-token Postgres stall monitor.
