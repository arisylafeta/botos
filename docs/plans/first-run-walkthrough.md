# Ticket: First-Run Walkthrough (Including Composio Setup)

- **Status:** Planned
- **Owner:** UI Designer + Backend (when wiring key persistence)
- **Area:** Onboarding / Setup (`/onboarding`, `/settings/setup`, CLI wizard)

## Goal
Give a first-time BotOS user (self-hosted personal or team deployment) a crisp, macOS-styled guided walkthrough so they go from a blank install to a working Bot with real connected apps in under 3 minutes — without hunting through `.env` files or seeing an empty/monogram Connections page.

## Walkthrough Steps
1. **Welcome & Appearance:** Quick theme/skin preview (`BotOS`, `Tokyo Night`, `SynthWave '84`, etc.).
2. **AI & Voice Provider:** Verify or paste primary LLM provider key(s) (Claude, OpenAI, Gemini) and optional `gpt-live-1.1` voice key.
3. **Set up Composio & App Connections (Required Step in Walkthrough):**
   - Explain clearly that BotOS uses a **Composio Platform Project API Key** (`platform.composio.dev` → *Settings → Project Settings → API Keys*) — one key per deployment, isolated per user account.
   - Guided input / verification check for `COMPOSIO_API_KEY` (with a skippable *"I'll add it later"* path so users aren't blocked).
   - Once verified, immediately surface a curated quick-connect grid (Gmail, Google Calendar, GitHub, Slack, Notion, Linear) with real Composio logos so the user connects their first 1–2 apps right inside the walkthrough.
4. **Create & Design Your First Bot:** Open the streamlined Bot creation step (clickable avatar designer popover, name, instructions, model, connected apps) and land straight in the first chat.

## Acceptance Criteria
- [ ] First-run walkthrough is accessible on fresh boot and re-openable from `Settings → Setup`.
- [ ] Setting up `COMPOSIO_API_KEY` is an explicit, guided step with live validation (`GET /composio/apps` returns real apps + logos) and clear instructions distinguishing **Project API Key** from personal/org keys.
- [ ] Skipping Composio leaves the app fully usable with built-in search/MCP servers and a clear prompt in `/connections` to finish Composio setup later.
- [ ] Matches BotOS macOS HIG + lighter frosted glass design system (`DESIGN.md`).
