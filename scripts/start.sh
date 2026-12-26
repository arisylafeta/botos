#!/usr/bin/env bash
#
# Start the local OpenBot stack and verify each service answers as OpenBot.
# Safe to rerun: matching services are left running, and unrelated port holders are reported.

# Before anything else, and before the `set` line below, which is itself bash-only: this file is
# bash, and being read by `sh` used to end it with exit 1 and no output at all. See that file.
. "$(dirname "$0")/require-bash.sh"
# `holder`, `running` and `stop_matching`, which also work in Git Bash on Windows. See that file.
. "$(dirname "$0")/processes.sh"

set -euo pipefail

cd "$(dirname "$0")/.."
ROOT="$PWD"
if [ -f "$ROOT/.openbot-update-journal.json" ]; then
  # Only the exact in-flight updater operation may start before acceptance. A normal startup
  # must not run source whose migration/activation was interrupted.
  bun "$ROOT/scripts/update.ts" local assert-start --root "$ROOT"
fi
if [ -f "$ROOT/.openbot-release.json" ] && [ -z "${SUPABOTS_UPDATE_OPERATION:-}" ]; then
  # Keep ordinary host restarts on the accepted build identity. Quoting each export treats
  # release strings as data; no shell text from metadata is evaluated.
  release_environment="$(bun "$ROOT/scripts/update.ts" local build-environment --root "$ROOT")"
  while IFS= read -r release_setting; do
    export "$release_setting"
  done <<< "$release_environment"
fi
# SUPABOTS_LOG_DIR, for a second stack from the same checkout (a test run, say): it keeps its logs
# apart rather than over the logs of a stack a developer already has running.
LOGS="${SUPABOTS_LOG_DIR:-$ROOT/.logs}"
mkdir -p "$LOGS"

if [ ! -f "$ROOT/.env" ]; then
  printf '\033[31m%s\033[0m\n' ".env is missing. Copy .env.example to .env and fill in the required settings."
  exit 1
fi

# The environment first, then .env, then the default. Compose and the API server both read .env, so a
# port or token configured there is what this script must use as well.
setting() {
  local name="$1" fallback="$2" value="${!1:-}"
  if [ -z "$value" ]; then
    # `|| true`, BECAUSE A KEY THIS FUNCTION HAS A DEFAULT FOR IS ROUTINELY ABSENT FROM `.env`.
    #
    # That is the whole reason the second argument exists: `.env.example` does not list `APP_PORT`,
    # so a perfectly ordinary `.env` has no line for it. `grep` finding nothing is an exit status of
    # 1, `pipefail` makes it the pipeline's, and `set -e` then killed the script on the way to the
    # fallback that was sitting right there — before the first line of output, so the failure
    # named neither the key nor the file.
    #
    # Under bash that status did not escape the command substitution and the fallback won, which is
    # why this stood for as long as it did: the bug was invisible until somebody ran the script with
    # `sh`, where the same code exits 1 in silence. The refusal at the top of this file now names
    # that, and this closes the trap underneath it — an absent key takes the default in either
    # shell, which is what the argument always promised.
    value="$(grep -E "^$name=" "$ROOT/.env" | tail -1 | cut -d= -f2- | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/" || true)"
  fi
  printf '%s' "${value:-$fallback}"
}

APP_PORT="$(setting APP_PORT 3010)"
SERVER_PORT="$(setting SERVER_PORT 3001)"
COMPUTER_PORT="$(setting COMPUTER_PORT 4100)"
SUPERVISOR_PORT="$(setting SUPERVISOR_PORT 4500)"
# Through `setting`, like every other key here, so `.env` counts as the comment above says and as
# docs/configuration.md tells people to rely on. Read from the environment alone, `false` in `.env`
# was ignored: the supervisor was still started and the server still told to use it.
ONE_COMPUTER_EACH="$(setting SUPABOTS_ONE_COMPUTER_EACH true)"
export APP_PORT SERVER_PORT
SUPERVISOR_TOKEN="$(setting SUPERVISOR_TOKEN openbot-dev-supervisor-token)"
COMPUTER_TOKEN="$(setting COMPUTER_TOKEN openbot-dev-computer-token)"

# The personal edition's one computer carries only the one person's Bots, so it is started as theirs,
# which lets them record in a Bot's browser (agent-computer's person-access.ts).
EDITION="$(setting SUPABOTS_EDITION team)"
if [ "$EDITION" = "personal" ]; then
  COMPUTER_PERSON_ID=personal
else
  COMPUTER_PERSON_ID=
fi
export COMPUTER_PERSON_ID

# Whether this run minted a secret that something already running may not have.
#
# A process that is answering is not necessarily a process holding the current configuration, and
# the two are easy to confuse because one is observable and the other is not. Everything below that
# skips work because a service "is already up" has to consult this first.
SECRETS_ROTATED=false

green() { printf '\033[32m%s\033[0m\n' "$1"; }
red()   { printf '\033[31m%s\033[0m\n' "$1"; }
info()  { printf '\033[2m%s\033[0m\n' "$1"; }

# Does whatever holds this port answer as OpenBot, rather than merely answer?
#
# `curl -f` proves something is listening and returned 2xx. That is not the same claim, and the gap
# between them is not academic: any single-page app serves its own index.html for every path it does
# not recognise, so an unrelated dashboard sitting on a default port answers 200 to
# `/api/capabilities` as readily as this server does.
#
# When that happened here the cost was not a wrong answer, it was a wrong answer three stages later.
# `require_free_or_ours` reported "already up", the server was therefore never started, `wait_for`
# printed a green "server ready", and the run died at stage 3 parsing a mouthful of HTML as JSON —
# a JSON parse error standing in for "that port belongs to something else".
#
# So each surface is asked for something only it can produce.
identifies_as_openbot() {
  local port="$1" name="$2"
  case "$name" in
    # A field of this server's own payload. A stray 200 does not carry it.
    server)
      curl -fsS --max-time 3 "http://localhost:$port/api/copilotkit/info" 2>/dev/null \
        | grep -q '"licenseStatus"'
      ;;
    # The app is static HTML with nothing to interrogate, so its title is the identity available.
    app)
      curl -fsS --max-time 3 "http://localhost:$port/" 2>/dev/null \
        | grep -qi '<title>[^<]*OpenBot'
      ;;
    # Compose services on dedicated loopback ports, answering a route named for this stack.
    *)
      curl -fsS --max-time 3 "http://localhost:$port/health" >/dev/null 2>&1
      ;;
  esac
}

require_free_or_ours() {
  local port="$1" name="$2" who
  who="$(holder "$port")"
  [ -z "$who" ] && return 0
  if identifies_as_openbot "$port" "$name"; then
    info "  $name: already up on $port ($who)"
    return 0
  fi
  red "  $name: port $port is held by something that is not OpenBot: $who"
  # `tr`, not `${name^^}`, which is bash 4. macOS ships bash 3.2, where that expansion is a "bad
  # substitution" and the run ended on it instead of on this hint.
  red "  Re-run with $(printf '%s' "$name" | tr '[:lower:]' '[:upper:]')_PORT=<free port>, or stop that process yourself."
  exit 1
}

# As wait_for, but satisfied only by OpenBot answering, not by anything answering.
wait_for_openbot() {
  local port="$1" name="$2" tries="${3:-40}"
  for _ in $(seq 1 "$tries"); do
    identifies_as_openbot "$port" "$name" && { green "  $name ready"; return 0; }
    sleep 1
  done
  red "  $name never answered as OpenBot on port $port"
  red "  Either it failed to start, or that port belongs to another process."
  red "  Log: $LOGS/${name}.log"
  exit 1
}

wait_for() {
  local url="$1" name="$2" tries="${3:-40}"
  for _ in $(seq 1 "$tries"); do
    curl -fsS --max-time 3 "$url" >/dev/null 2>&1 && { green "  $name ready"; return 0; }
    sleep 1
  done
  red "  $name never became ready at $url"
  red "  Log: $LOGS/${name}.log"
  exit 1
}

stop_server_processes_for_restart() {
  stop_matching "bun --env-file=../.env src/production-entry.ts"
  stop_matching "bun --env-file=../.env src/index.ts"
}

echo
echo "OpenBot"
echo "======="

# Provision the installation's Composio project with the existing CLI sign-in, independently of
# Learning. The helper preserves supplied keys and Arcade. The server reads the resulting .env on
# launch. Bun preserves exported values over .env, including empty strings. A child cannot change
# this shell's environment, so clear only blank overrides before setup and later server processes.
#
# Best-effort, like Learning below. It used to run bare under `set -e`, so a checkout with no key
# could not start at all while offline, signed out of the CLI, on a CLI without
# `integrations composio provision`, or against an Ops without the provisioning service. A failure
# is now the helper's one-line reason, and OpenBot starts with apps unavailable.
if [[ "${COMPOSIO_API_KEY:-}" != *[![:space:]]* ]]; then
  unset COMPOSIO_API_KEY
fi
COMPOSIO_BEFORE="$(setting COMPOSIO_API_KEY "")"
if COMPOSIO_LINE="$(bun scripts/setup-composio.ts 2>&1 | tail -1)"; then
  info "  $COMPOSIO_LINE"
else
  red "  Composio: apps are unavailable this run. ${COMPOSIO_LINE:-The Composio setup did not run.}"
fi
# Whatever the helper reported, a key that is new in .env must reach a server that is already up.
if [ -z "$COMPOSIO_BEFORE" ] && [ -n "$(setting COMPOSIO_API_KEY "")" ]; then
  SECRETS_ROTATED=true
fi

info "1/4  Docker services"
# The server applies its migrations and runs the thread/WS engine itself when it starts below, so
# the database is the only service it needs from here before then.
SERVICES=(postgres)
if [ "$ONE_COMPUTER_EACH" = "true" ]; then
  SERVICES+=(supervisor)
fi
#
# Every selected service, every run, whether or not it is already answering: answering says the
# process is alive, not that its environment still matches the deployment's. `docker compose up -d`
# is declarative and does nothing for a service whose configuration has not changed, so naming them
# all costs a comparison and buys the guarantee that what is running is what this run configured.
# Named services start whatever profile they sit behind in docker-compose.yml.
SERVICES+=(agent-computer)

export SUPERVISOR_TOKEN COMPUTER_TOKEN
export COMPUTER_PORT SUPERVISOR_PORT
# Quiet progress, because stdout is /dev/null while stderr is still the terminal. Seeing that
# terminal, newer Compose (v5 and later) picks its interactive build display and tries to draw it on
# stdout, and stops with "failed to get console: provided file is not a console". An environment
# variable rather than `--progress`, because a Compose too old to know the flag refuses it, and one
# too old to know the variable ignores it.
COMPOSE_PROGRESS=quiet docker compose up -d --build "${SERVICES[@]}" >/dev/null
wait_for "http://localhost:$COMPUTER_PORT/health" "agent-computer"

green "  built-in Bot runtime: embedded in server"

# Automatic Learning collects nothing until a container is assigned. The server assigns this
# project's `openbot` container on its own once it exists (server/src/learning/auto-assign.ts), but
# the runtime key it holds cannot create one. A CopilotKit CLI login can, whether or not a project is
# selected here, and so can INTELLIGENCE_SERVICE_TOKEN on a local evaluation install, so make sure the
# container exists before the server looks. Never fatal and never interactive: one line, whatever
# happens, and with nothing that can create it the line says exactly what to run.
LEARNING_CONTAINER="$(setting CPK_INTELLIGENCE_LEARNING_CONTAINER_ID "")"
LEARNING_AUTO_ASSIGN="$(setting SUPABOTS_LEARNING_AUTO_ASSIGN true)"
if [ -z "$LEARNING_CONTAINER" ] && [ "$LEARNING_AUTO_ASSIGN" != "false" ] \
   && [ "$LEARNING_AUTO_ASSIGN" != "0" ] && { [ -n "$(setting CPK_INTELLIGENCE_API_KEY "")" ] || [ -n "$(setting INTELLIGENCE_API_KEY "")" ]; }; then
  LEARNING_LINE="$(bun scripts/setup-learning.ts --non-interactive 2>>"$LOGS/learning-setup.log" | tail -1 || true)"
  info "  ${LEARNING_LINE:-Automatic Learning: the container check did not run. Log: $LOGS/learning-setup.log}"
fi

# The personal edition's own browser: the person's installed Chrome or Edge, as a window on their
# desktop with the Recorder in it (docs/personal-edition.md). It runs on the host and runs nobody
# else's (`COMPUTER_PEOPLE_ONLY=on`). OpenBot Desktop does not do this: it shows the person's browser
# in the page, on the one computer. The server finds it through `SUPABOTS_BROWSER_URL`, exported so the
# server started below reads it over .env. Never fatal: without Chrome or Edge, or with a Recorder
# that will not build, OpenBot starts without the person's browser and the line says why.
#
# SUPABOTS_PERSON_BROWSER=off starts OpenBot without it, as OpenBot Desktop runs, and as a test run
# should, so it never opens a Chrome window on the desktop of whoever runs it.
PERSON_BROWSER="$(setting SUPABOTS_PERSON_BROWSER on)"
if [ "$EDITION" = "personal" ] && [ "$PERSON_BROWSER" = "off" ]; then
  info "  your browser: off (SUPABOTS_PERSON_BROWSER=off)"
elif [ "$EDITION" = "personal" ]; then
  BROWSER_PORT="$(setting BROWSER_PORT 4101)"
  if [ ! -f extension/dist/manifest.json ]; then
    info "  building the Recorder for your browser"
    (cd extension && bun install --frozen-lockfile && bun scripts/build.ts) >"$LOGS/recorder-build.log" 2>&1 \
      || red "  Recorder: the build failed. Log: $LOGS/recorder-build.log"
  fi
  if [ ! -f extension/dist/manifest.json ]; then
    :
  elif identifies_as_openbot "$BROWSER_PORT" browser; then
    info "  your browser: already up on $BROWSER_PORT"
  else
    (cd "$ROOT" && COMPUTER_TOKEN="$COMPUTER_TOKEN" \
      COMPUTER_PEOPLE_ONLY=on \
      SUPABOTS_RECORDER_DIR="$ROOT/extension/dist" \
      PORT="$BROWSER_PORT" \
      bun scripts/start-local-chrome-computer.ts >"$LOGS/browser.log" 2>&1 &)
    for _ in $(seq 1 20); do
      identifies_as_openbot "$BROWSER_PORT" browser && break
      sleep 1
    done
  fi
  if identifies_as_openbot "$BROWSER_PORT" browser; then
    export SUPABOTS_BROWSER_URL="http://127.0.0.1:$BROWSER_PORT"
    green "  your browser: Chrome or Edge on this computer, with the Recorder"
  else
    red "  your browser: did not start, so Browser is hidden. Log: $LOGS/browser.log"
  fi
fi

info "2/4  Server"
require_free_or_ours "$SERVER_PORT" server
#
# A running server is left alone UNLESS this run minted a secret, because it read its environment
# once at startup and has no way to notice the file changed underneath it.
#
# Skipping it on "already answering" is the same mistake the Bot containers had: answering proves the
# process is alive, not that it agrees with the deployment. A server holding the previous
# `AGENT_TOOL_TOKEN` refuses every callback its own Bots make, which reaches a person as "no results"
# rather than as an error.
if [ "$SECRETS_ROTATED" = "true" ]; then
  info "  a secret was generated this run, so the server is restarted to pick it up"
  stop_server_processes_for_restart
  sleep 1
fi
if identifies_as_openbot "$SERVER_PORT" server; then
  # A personal edition server started before the browser of its person was: it has no address for
  # it, and says so by offering no browser. The edition is single-user, so this answers without
  # signing in.
  if [ -n "${SUPABOTS_BROWSER_URL:-}" ]; then
    OFFERED="$(curl -fsS --max-time 3 "http://localhost:$SERVER_PORT/api/browser" 2>/dev/null || true)"
    if ! printf '%s' "$OFFERED" | grep -q '"available":true'; then
      info "  server: up, but without your browser, so it is restarted to pick it up"
      stop_server_processes_for_restart
      sleep 1
    fi
  fi
fi
# Redirect the whole background group. Redirecting only Bun inside `(command &)` leaves its
# waiting Bash wrapper holding the updater's captured stdout/stderr open after this script exits.
if ! identifies_as_openbot "$SERVER_PORT" server; then
  if [ "$ONE_COMPUTER_EACH" = "true" ]; then
    (cd server && PORT="$SERVER_PORT" \
      COMPUTER_SUPERVISOR_URL="http://localhost:$SUPERVISOR_PORT" \
      SUPERVISOR_TOKEN="$SUPERVISOR_TOKEN" \
      COMPUTER_TOKEN="$COMPUTER_TOKEN" \
      bun --env-file=../.env src/production-entry.ts) >"$LOGS/server.log" 2>&1 &
  else
    (cd server && PORT="$SERVER_PORT" \
      bun --env-file=../.env src/production-entry.ts) >"$LOGS/server.log" 2>&1 &
  fi
fi
wait_for_openbot "$SERVER_PORT" server
# Routine sweeps run in-process inside the server (no standalone worker process).

info "3/4  Runtime health"
INFO="$(curl -fsS --max-time 8 "http://localhost:$SERVER_PORT/api/copilotkit/info")"
# Read with Bun, which every run of this script already needs, rather than python3, which not every
# machine has. On Windows `python3` is usually the Microsoft Store alias, which prints "Python was not
# found" and exits 49, so the run stopped here with the server and worker up and the app never
# started.
bun run - "$INFO" <<'JS'
const info = JSON.parse(process.argv[2]);
const status = info.licenseStatus;
const agents = Object.keys(info.agents ?? {});
if (status !== "valid") {
  console.log(`\x1b[31m  licence is '${status}', not 'valid'.\x1b[0m`);
  console.log("\x1b[31m  Check CPK_INTELLIGENCE_API_KEY (or INTELLIGENCE_API_KEY): npx copilotkit@latest login && npx copilotkit@latest project select\x1b[0m");
  console.log("\x1b[31m  See README.md for Intelligence setup.\x1b[0m");
  process.exit(1);
}
if (agents.length === 0) {
  console.log("\x1b[31m  No Bots registered.\x1b[0m");
  process.exit(1);
}
console.log(`\x1b[32m  licence valid · mode ${info.mode} · Bots: ${agents.join(", ")}\x1b[0m`);
JS

info "4/4  App"
require_free_or_ours "$APP_PORT" app
if ! identifies_as_openbot "$APP_PORT" app; then
  (cd app && bun run dev --port "$APP_PORT" --strictPort) >"$LOGS/app.log" 2>&1 &
fi
wait_for_openbot "$APP_PORT" app

cat <<EOF

$(green "Ready. http://localhost:$APP_PORT")

Next steps:

  - Direct Bot chat:       http://localhost:$APP_PORT/bot
  - Bots:                  http://localhost:$APP_PORT/bots
  - Audit trail:           http://localhost:$APP_PORT/admin/audit
  - Boundaries/policy:     http://localhost:$APP_PORT/admin/boundaries
  - Setup docs:            README.md
  - Configuration docs:    docs/configuration.md

Try:

  1. Open /bot and ask: Open news.ycombinator.com and tell me the top story.
  2. Create a Bot in /bots and start a channel with it.
  3. Review browser/file actions in /admin/audit.
  4. Add a deny rule in /admin/boundaries, then retry the same action.

Logs: $LOGS

Stop all of it: bash scripts/stop.sh
  The app, the API server, the Docker services, and each Bot's computer, which compose
  does not own because the supervisor makes it. Pass --keep-computers to leave the browsers signed
  in. Nothing is deleted either way: the database, the files and the browser profiles are volumes.
EOF
