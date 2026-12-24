# Supabots v1.0 Master Plan — Action Board & "The Agent IS the Card"

> **Status:** LOCKED (2026-12-24) · **Target Launch:** Jan 1, 2027 (6 build days: Dec 24–30)  
> **North Star:** Eliminate the 3 human bottlenecks of running 10–100+ autonomous agents — **context load/unload**, **QA & founder taste drift**, and **comprehension of what's being built** — so you wake up, clear real decisions in 30 seconds, and never reload 6 chats.

---

## 1. Locked Premises & Ruthless Scope Cuts (Next 6 Days)

### What We Are Building
1. **Universal Action Board (`/board`)** — An exception-first morning command center modeled on ReBattery's V1.2 Action Cards (`REQ-054`) in Supabots' tempered Liquid Glass, replacing chat-tab juggling.
2. **One Strict, Generalizable `ActionCard` Schema (`shared/action-card.ts`)** — Zod-validated 5-slot contract emitted by *any* Bot (`propose_action_card` Pi tool) and auto-emitted by Routines, Inbound Webhook Triggers, Approvals, and Failed Runs.
3. **"The Agent IS the Card" Inline Steering** — Tap the clean `32px` white sparkle-waveform Voice button (or quick text) right on any card → Bot dances, streams **borderless 2-line faded rolling text** directly inside the card (zero chat drawer), and mutates the card in place.
4. **Shared Standing Rules (`user_global` Procedural Memory)** — So every Bot inherits your QA/taste rules automatically without repeating yourself across workstreams.
5. **Real Dogfooding First** — Wire 1–2 real daily workflows (X Research Routine + Devin PR/Deploy approvals) by Day 5 so the Jan 1 launch video is a 100% real morning session.

### Explicitly Cut / Deferred Until Post-v1.0
- **No Kanban boards** (`In Review` graveyards fail past 7 agents).
- **No 2D node graphs or AI org charts** (decorative topology, zero decision signal).
- **No new multi-agent swarm runtime** (build over Supabots' existing Bots, Routines, Triggers, Approvals, and ArtifactPane).
- **No expensive full-duplex voice-call push** (card tap-to-steer uses lightweight SpeechRecognition / STT + rolling text).
- **No `ART-2` Docs/Sheets suite** (defer to v1.0.1; keep existing ArtifactPane + live interactive widgets).

---

## 2. The Universal `ActionCard` Contract (`shared/action-card.ts`)

Every card — whether a supplier trade, a GitHub PR, a morning research brief, a new Artifact, or a failed run — conforms to one strict Zod schema so Bots can never dump walls of prose or invent sloppy layouts:

```ts
export type ActionCardStatus = "working" | "needs_you" | "ready" | "failed" | "done";
export type ActionCardStopReason = "decision" | "review" | "blocked" | "stalled" | "failed" | "done";
export type ActionCardKind = "draft" | "steps" | "choice" | "artifact" | "error";

export interface ActionCardDataRow {
  key: string;       // Short label: "Buyer", "Diff", "Impact", "Cost"
  lead: string;      // Single crisp scannable line
  tone?: "neutral" | "good" | "warn" | "danger";
  details?: Array<{ k: string; v: string; full?: boolean }>; // +N ▾ mini-accordion
}

export type ActionCardPreview =
  | { type: "draft"; channel: "email" | "message"; to: string; subject?: string; body: string }
  | { type: "steps"; note: string; steps: Array<{ title: string; meta: string }> }
  | { type: "choices"; options: Array<{ id: string; title: string; meta: string }> }
  | { type: "artifact"; artifactId: string; title: string; summary?: string }
  | { type: "error"; summary: string; trace: string; retryable: boolean };

export interface ActionCard {
  id: string;
  botId: string;
  channelId: string;
  ref: string;                   // Short monospace ref: "PR-412", "REQ-054", "BRIEF-12"
  topic?: string;                // Compact pill: "OAuth Fix", "Skoda Enyaq 82"
  stage?: { step: number; total: number; label: string }; // 5-segment progress bar
  status: ActionCardStatus;
  stopReason: ActionCardStopReason; // Explicit WHY it stopped (never just a green dot)
  kind: ActionCardKind;
  headline: string;              // <= 72 chars, imperative
  summary: string;               // 1–2 lines explaining WHY it matters now
  recommendation?: string;       // Pre-baked recommended action (cuts cognitive load in half)
  verification?: { passed: boolean; summary: string }; // Automated QA/verifier proof before human review
  rows: ActionCardDataRow[];     // Tonal data band with smooth 0fr->1fr +N ▾ rows
  preview?: ActionCardPreview;   // Expanded "Open for details ∨" proof/payload
  ctaLabel: string;              // Slide-to-Confirm label ("Slide to ship", "Slide to send")
  safetyFloor?: string;          // Optional lock banner for high-risk / irreversible actions
  recipientLabel?: string;       // Quiet footer context
  createdAt: string;
  updatedAt: string;
  resolvedAt?: string | null;
  resolution?: { outcome: "approved" | "rejected"; verb: string; choiceId?: string } | null;
}
```

### Event-Driven Sources (Zero Hardcoded Domain State Machines)
```
  Routines (cron) ─────────┐
  Webhook Triggers ────────┤
  Bot Tool: propose_action_card ──▶ [ action_cards (Postgres) ] ──▶ SSE ──▶ /board (Action Board)
  Approvals / Safety Floor ┤                                                    │
  Failed Runs ─────────────┘                                                    ├─▶ Slide-to-Confirm → Execute / Resume Bot
                                                                                ├─▶ Voice Steer → Stream 2-line rolling text → Mutate card
                                                                                └─▶ Artifact Chip → Slide open ArtifactPane
```

---

## 3. 6-Day Execution Roadmap (Dec 24 → Dec 30)

| Day | Slice | Concrete Deliverables & Verification Gate |
| :--- | :--- | :--- |
| **Day 1 (Dec 24)** | **Card Craft & Contract Lock** | Validate cleaned-up `/lab` on `staging.arisylafeta.com/lab`. Lock `shared/action-card.ts` Zod schema & types. |
| **Day 2 (Dec 25)** | **Backend & Pi Tool (`ACTION-1`)** | Migration `0096_action_cards.sql` (`action_cards` table + indexes), REST + SSE routes (`/api/action-cards`, `POST /:id/resolve`, `POST /:id/steer`), `propose_action_card` Pi tool, and automatic card emitters for **Routines**, **Approvals**, and **Failed Runs**. Staging-first migration verify + PE 3-reviewer panel. |
| **Day 3 (Dec 26)** | **Live Action Board UI (`ACTION-2`)** | Promote `/lab` V1.2 tempered-glass card components into production `/board` wired to live Postgres + SSE, top `AwaySummary` strip (*"While you were away: X ready · Y blocked · Z running quietly"*), real `SlideToConfirm` resolution + `Undo`, and `artifact` preview cards opening `ArtifactPane` side-by-side. |
| **Day 4 (Dec 27)** | **Real "Agent IS the Card" Steering (`ACTION-3`)** | Wire the card's `32px` white sparkle-waveform Voice button (Web Speech / STT + optional quick-text fallback) to `POST /api/action-cards/:id/steer` → wakes the Bot in that thread, streams real **borderless 2-line rolling text** directly inside the card, and lets the Bot call `update_action_card` live in place. |
| **Day 5 (Dec 28)** | **Shared Standing Rules (`MEM-1`) + Dogfooding** | Add `scope: 'user_global' | 'bot_private'` + `kind: 'semantic' | 'procedural' | 'episodic'` on `personal_memories` so every Bot inherits your standing QA/taste rules automatically. Wire 2 real daily workflows (X Research Routine + Devin PR/Deploy cards) and dogfood `/board` all day. |
| **Day 6 (Dec 29–30)** | **QA Polish & Launch (`LAUNCH-1`)** | Desktop + mobile Light/Dark Playwright sweep, `supabots.si` landing page, npm `supabots` publish, and record a **real 60s morning Action Board walkthrough** for Jan 1, 2027. |

---

## 4. Post-v1.0 Native Surfaces (Same `ActionCard` JSON Contract)
- **`v1.0.1` (Week 1 Post-Launch — \$0, No Apple Dev Fee):** **macOS Menu Bar Liquid Glass Action Cards** inside our existing Tauri app (`desktop/`) — live badge count, `Cmd+Shift+S` floating card stack over any app, Slide-to-Confirm + Voice Steer + native macOS actionable notifications.
- **`v1.1` (When Ready for \$99/yr Apple Developer Account):** Thin native iOS / Capacitor shell over `/api/action-cards` adding **Lock Screen Rich Action Cards** (`UNNotificationContentExtension`), **Interactive Home Screen Widgets** (WidgetKit), and **Dynamic Island Live Activities** (Bot face + 5-segment progress bar, testable locally in free Mac iOS Simulator before paying \$99).

---

## 5. Reference Artifacts
- Live staging prototype: **[https://staging.arisylafeta.com/lab](https://staging.arisylafeta.com/lab)** (`feat/action-card-lab` @ `01e1e426c`)
- North-star card craft: [rebattery-action-cards-v1.2-reference.html](file:///root/.gemini/antigravity/brain/6dad27e2-0f86-4a41-95f3-f6da1c96bf39/rebattery-action-cards-v1.2-reference.html)
- Parked shared React primitives: branches `feat/affectui-kit-a` and `feat/affectui-kit-b` (ready to pull `AwaySummary` / `BlockedOnYou` straight into Day 3).
