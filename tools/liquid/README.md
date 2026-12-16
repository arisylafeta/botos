# tools/liquid

Playwright tools for the liquid glass redesign. They use the repo's `playwright-core` and the
installed headless shell (`~/.cache/ms-playwright/chromium_headless_shell-1248`); nothing is downloaded.
Video uses the system `/usr/bin/ffmpeg` through a symlinked `PLAYWRIGHT_BROWSERS_PATH` in `$TMPDIR/liquid-pw`.
Both need a running preview in single-user mode (loopback = admin); they finish onboarding through
`POST /api/me/onboarding` if needed. They run from any worktree (routes are read from the checkout the script lives in).

## shoot.ts: screenshots

```sh
bun tools/liquid/shoot.ts --base http://127.0.0.1:4411 --out /tmp/shots \
  [--routes settings,bots | --routes '^/admin/'] [--area A..F] \
  [--viewports desktop,mobile] [--themes light,dark] [--states | --no-states] \
  [--concurrency 4] [--settle 600] [--motion]
```

- Every route file under `app/src/routes`. Dynamic params come from live API data (agents, channels,
  skills, routines, goals, check-ins, plugin servers and tools, components, boundary rules). Routes with no
  data are reported as `skipped: no data`.
- `--routes`: a comma list of substrings, or one regex. It is matched against the template (`/bots/$agentId`),
  the filled path and the route file name. `--area` uses the route→area map from areas.md.
- 1440×900 and 390×844, light and dark (`localStorage["openbot-theme"]` + `colorScheme`), with
  `prefers-reduced-motion: reduce` for stable pixels (`--motion` turns that off).
- States (on by default when `--routes`/`--area` is given): the `STATES` list at the top of `shoot.ts`.
  A state whose locator is missing is `skipped: <reason>` and has no file.
- Output: `<out>/<slug>[--<state>]--<viewport>--<theme>.png` and `<out>/_report.json` (path, finalPath, area,
  viewport, theme, state, file, status, ms, consoleErrors and up to 3 samples).

## motion.ts: animation video, frames and metrics

```sh
bun tools/liquid/motion.ts --list
bun tools/liquid/motion.ts --base http://127.0.0.1:4411 --scenario dialog-open-close --out /tmp/motion \
  [--route /path] [--viewport desktop|mobile] [--theme light|dark] [--reduced-motion] \
  [--frames] [--trace] [--fps-frames 12]
bun tools/liquid/motion.ts --base ... --scenario all --out /tmp/motion      # prints a table at the end
bun tools/liquid/motion.ts --compare /tmp/motion-before /tmp/motion-after  # dirs or metrics.json files
```

Per scenario, `<out>/<scenario>/` gets `video.webm`, `frames/*.png` (N frames spread over the interaction
window; `--frames` instead screenshots every ~33ms while it runs), `metrics.json` (fps median/p5/min/frames,
long tasks count/max, CLS without recent input, durationMs, consoleErrors) and `trace.zip` with `--trace`.
Metrics cover only the scenario's `run()`.

To add a scenario, append `{ name, route, description, viewport?, setup?(page), run(page) }` to `SCENARIOS`
in `motion.ts`. Throw `skip("reason")` (or let `first()` throw it) when the UI isn't there.

Limits: headless chromium uses software GL and only draws frames when something changes. Idle gaps show up
as low `p5`/`min` fps, and WebGL glass is slower than on a real GPU. Compare runs with each other, not with 60fps.
`chat-streaming` sends a real message (it creates a channel in that preview's database). The preview has no
model, so it captures only the composer, send and pending states.
