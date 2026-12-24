# Swarm Engine Inspiration — Capy (`Kapitano`) + Antigravity Native Swarm

Saved architectural reference for Supabots' upcoming Swarm & Sub-Agent orchestration layer (v1.x / v2). Combines what works best in **Capy (`capy.ai`)** and **Google Antigravity's native Swarm + Message Board**, mapped onto Supabots' **Action Board + Hermes-grade `delegate_subagent`** architecture.

---

## Part 1: Capy (`Kapitano`) Swarm Protocol

### State Machine

```mermaid
stateDiagram-v2
    [*] --> Kickoff: user asks for a swarm
    Kickoff --> Shape: check existing Goals, crew, notes, Drive
    Shape --> Limits: pick hillclimb / sweep / build
    Limits --> ApprovalCard: paid spend expected
    Limits --> GoalCreated: no paid spend (local machine + existing plan)
    ApprovalCard --> GoalCreated: user approves (Goal + caps created on approval)
    GoalCreated --> Wave: launch threads on disjoint units
    Wave --> Verify: reports land as thread completions
    Verify --> Wave: weak or failed unit, re-brief or fresh thread
    Verify --> Record: progress logged on the Goal
    Record --> Wave: queue not empty, check limits and capacity
    Record --> Synthesis: all units in
    Synthesis --> Closed: Goal closed as reached, workers archived
    Closed --> [*]
```

### Step-by-Step Mechanics

1. **Kickoff:** A bare `/swarm` asks what to drive; a concrete goal acts immediately. Always checks existing Goals first (no duplicates) and inspects available crew/machine capacity.
2. **Shape (3 typed swarm modes — never one generic loop):**
   - **Metric hillclimb:** Move a real measured number (e.g., test pass rate, latency, error count).
   - **Batch sweep:** Work through a queue of disjoint independent units and count `done / total` (e.g., 14-unit security audit).
   - **Ambitious build:** Open-ended parallel build judged against a deterministic verification bar instead of a scalar metric.
3. **Limits (Pre-Spend Approval Gate):**
   - If paid spend is expected (cloud machines, API credits), **zero workers start**. Instead, the Captain emits **one Approval Card** that bundles Goal creation + spend cap + memory cap in a single action.
   - If the user removes paid spend (e.g., *"run them all on my desktop"*), the card is dropped and the Goal starts immediately.
4. **Wave (Disjoint Ownership & Model Matching):**
   - Each worker owns **one coherent unit** (never an arbitrary list of files).
   - Read-only work can share a workspace; anything that edits/builds/tests gets its own isolated copy/worktree.
   - **No blind model downgrades:** Hard security/architecture work stays on frontier models; synthesis/merge can use a different model.
   - Respect org-wide concurrency limits by sizing waves to free slots.
5. **Verify (Deterministic Evidence Before Counting):**
   - A worker report does **not** increment Goal progress until checked against deterministic evidence (`file:line`, test runs, CI).
   - High-stakes or weak units are re-briefed or re-checked on a **fresh thread**.
6. **Record & Archive:**
   - Log progress on the Goal, refresh the pinned tracker from its data file, re-check caps/capacity, and **archive finished workers per wave** so every wave starts on clean threads.
7. **Synthesis & Close:**
   - One dedicated synthesis thread merges, deduplicates, and ranks all unit reports; then the Goal is closed as reached with evidence.

### Automatic vs. Captain Judgment
- **Automatic:** Thread completion/failure/input-request wakes the Captain; pinned tracker refreshes from its data file; spend & memory caps are enforced.
- **Captain Judgment:** Slicing work, re-scoping mid-flight (e.g. cutting 14 threads to 3), deciding what passes verification, and pacing waves.

### Capy UI Details Worth Stealing
- **Inline Clickable Sub-Agent List Card:** Inside the parent Captain's chat, all active workers render as one compact scrollable list (`[spinner] Unit title` left · `Model` right). Clicking any row opens that worker's live transcript (`Working for 55s · Thought for 4s · Reading...`) in the right split pane — no useless node graphs.
- **Whisper-Quiet Composer Footer:** `Model` · `Context % left` · `Target machine ●` · `Tokens` right beneath the input.

---

## Part 2: Antigravity Native Swarm Architecture

Antigravity's native swarm solves multi-agent coordination with **four clean primitives**: an append-only Message Board, zero-token reactive parking, an Overview Pane (`plan.json`), and an independent Stall Monitor.

### 1. Shared Append-Only Message Board (Coordination Backbone)
- Every message has a monotonically increasing sequence number (`#seq`), sender roster name, and timestamp.
- **Cursor-based reads:** Agents pass `read_board(since=LAST)` so they only consume deltas, or `read_board(seqs=[...])` to pull one specific referenced message without dragging in noise.
- **Zero-token parking (`swarm_wait`):** Instead of polling, agents call `swarm_wait(since=LAST, mentions_only=true)`. Waiting costs **zero tokens**; the runtime wakes the agent automatically when a message `@mentions` it, mentions `@all`, or a background task completes.
- **Public briefs:** Spawning a worker posts its brief publicly on the board as an `@mention` so every member knows who owns what and what "done" looks like. Workers can optionally `fork` from another member's conversation history instead of starting blank.

### 2. Workspace Isolation & Live Model Hot-Swap
- **3 explicit workspace modes at spawn time:**
  - `inherit` — shares the coordinator's workspace (default for read-only scouts, reviewers, verifiers).
  - `share` — dedicated working copy sharing repo storage (for parallel authors editing/building simultaneously).
  - `branch` — fully isolated clone (for risky or divergent work).
- **Worker states:** `waiting` (parked, zero cost) · `working` (mid-turn) · `stopped` (unloaded after restart; an `@mention` revives it) · `killed` (permanent; deletes its `share`/`branch` workspace, so work must be landed first).
- **Live `model` switch (never kill+respawn for quota):** A `waiting` or `stopped` worker (or a sharded `<name>-1..k` group) can be switched to another model **while keeping its entire conversation** — it is informed of the switch and resumes unfinished work on the new model.
- **Sharded spawning:** Supports `n` homogeneous copies (`worker-1..n`) or `tasks: [...]` per-worker slice targets combined with one shared brief.

### 3. Overview Pane (`plan.json`) + Screenshot Timeline
- Rather than adding a noisy "narrator" agent, the Swarm UI derives its **Overview** directly from the board + roster + one tiny `plan.json` file written by the coordinator:
  ```json
  {
    "goal": { "title": "4-8 word goal", "line": "At most 12 words." },
    "tasks": { "auditor": "Short task phrase", "fixer": "Short task phrase" },
    "threads": [
      {
        "id": "t-split",
        "title": "Outcome-grouped thread",
        "goal": "What this group delivers.",
        "tasks": ["auditor", "fixer"]
      }
    ]
  }
  ```
- **Rules that keep the Overview clean:**
  - `threads` are 1–6 groups **by outcome delivered, never by agent**.
  - Never put status, blockers, or asks into `plan.json` — live status is derived automatically from the board and roster.
- **Visual proof timeline:** For UI/visual work, workers flag milestone screenshots on their own line:
  `Screenshot: <absolute path> | what changed (≤10 words)` (same viewport & theme, full window, no crops) — automatically rendering a visual before/after timeline in the Overview.

### 4. Independent Stall Monitor (`swarm_monitor`)
A dedicated lightweight worker whose **only** job is deadlock detection — it never edits files, runs builds, reviews code, or answers the user:
- Runs a daemon cron (`*/3 * * * *`, `IsDaemon: true` so it doesn't block idle detection) and calls `read_board(status=true)` to inspect every member's `state`, `parked_on`, `read #seq`, and `last_post #seq`.
- **Stall definition:** Every live member except the monitor (coordinator included) is `waiting` or `stopped`, while the job is not `[done]`. (If anyone is `working`, it is never a stall.)
- **5 exact stall diagnoses (each triggers at most 1 short `@<member> [stall] #seq` ping):**
  1. *Result went to nobody* (posted without `@coordinator`) → ping `@coordinator`.
  2. *Coordinator ended turn with unread posts* → ping `@coordinator` with unread `#seq`s.
  3. *Unanswered `@mention`* (member named after its last post) → re-ping that member once; on repeat tick, escalate to `@coordinator` (likely out of quota → hot-swap model).
  4. *Circular wait chain* → name who waits on whom by `#seq` to `@coordinator`.
  5. *Idle coordinator with no work assigned* → ping `@coordinator`.
- **Anti-spam & auto-dormancy:** Never repeats the same alert on consecutive ticks (backs off to ~10 min, caps at 3 alerts). Kills its own cron and parks on `mentions_only: false` (zero cost) as soon as `[done]` is posted or nothing moves for 5 ticks (~15 min), auto-resuming on the next post.

---

## Part 3: Synthesis — What Supabots Combines (Our Unfair Advantage)

| Layer | Borrowed From | How It Lives in Supabots |
|---|---|---|
| **Typed Goal Shapes** (`hillclimb` · `sweep` · `build`) | Capy | Drives Action Card segmented progress bars & done criteria |
| **Pre-Spend / Risk Approval Gate** | Capy | Emits one **Action Board** `Slide to confirm` card before costly fan-out |
| **Zero-Token Board + Reactive Wake + Stall Monitor** | Antigravity | Postgres-backed swarm event log + lightweight stall detector (no zombie hangs) |
| **Workspace Isolation + Live Model Hot-Swap** | Antigravity + Capy | `inherit` (read-only) vs isolated worktree (writes) + automatic failover on 429/quota |
| **Visual Proof Timeline (`Screenshot:` convention)** | Antigravity | Surfaces directly in Action Card previews & Computer/Artifact pane |
| **Inline Clickable Sub-Agent List in Chat** | Capy | Compact worker-list card inside parent Bot's message; click row → live transcript in right pane |
| **Cross-Bot Triage & Voice Steering** | **Supabots Original** | **Action Board (`/board`) + X-style Smoked-Glass Voice Steer Sheet** above all Bots & Swarms |
