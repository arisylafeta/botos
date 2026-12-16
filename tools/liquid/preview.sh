#!/usr/bin/env bash
# Preview of the liquid UI redesign (local only, loopback, single-user mode).
#   tools/liquid/preview.sh <A-F|int> [start|stop|status|restart|logs]   (default: start)
# Area L (index i = 0..5): code from /root/liquid-wt/<L> (override with LIQUID_WT),
#   app 4411+i · server 4421+i · intelligence-lite 4431+i · database openbot_<l>
#   in the shared liquid-preview Postgres on 127.0.0.1:4320.
# int (the merged liquid-ui branch): code from the checkout this script lives in (override with
#   LIQUID_WT), app 4419 · server 4429 · intelligence-lite 4439 · database openbot_int.
# Stopping kills only that preview's process groups; the shared database stays up.
# Set LIQUID_BUN_DIR to a directory holding the Bun to run with (the repo pins 1.4.3; on the
# system's 1.3.14 the server's Postgres driver can hang under parallel queries).
set -euo pipefail

LETTER="${1:-}"; ACTION="${2:-start}"
HERE="$(cd "$(dirname "$0")" && pwd)"
[ -n "${LIQUID_BUN_DIR:-}" ] && [ -x "$LIQUID_BUN_DIR/bun" ] && export PATH="$LIQUID_BUN_DIR:$PATH"
case "$LETTER" in
  A|B|C|D|E|F) ;;
  a|b|c|d|e|f) LETTER="$(echo "$LETTER" | tr a-f A-F)" ;;
  int|INT) LETTER="INT" ;;
  *) echo "usage: $0 <A-F|int> [start|stop|status|restart|logs]" >&2; exit 2 ;; esac
if [ "$LETTER" = "INT" ]; then
  LOWER="int"; APP_PORT=4419; SERVER_PORT=4429; INTEL_PORT=4439
  DEFAULT_WT="$(cd "$HERE/../.." && pwd)"
else
  IDX=$(( $(printf '%d' "'$LETTER") - 65 ))
  LOWER="$(echo "$LETTER" | tr A-F a-f)"
  APP_PORT=$((4411 + IDX)); SERVER_PORT=$((4421 + IDX)); INTEL_PORT=$((4431 + IDX))
  DEFAULT_WT="/root/liquid-wt/$LETTER"
fi
for p in "$APP_PORT" "$SERVER_PORT" "$INTEL_PORT"; do
  if [ "$p" -lt 4411 ] || [ "$p" -gt 4439 ]; then echo "refusing port $p (allowed 4411-4439)" >&2; exit 1; fi
done

WT="${LIQUID_WT:-$DEFAULT_WT}"
PREVIEW="/root/liquid-ui-work/preview"
AREA_DIR="$PREVIEW/areas/$LETTER"
RUN="$AREA_DIR/run"
ENV_FILE="$AREA_DIR/preview.env"
DB="openbot_$LOWER"
PG="postgres://openbot:openbot@127.0.0.1:4320"
SEED="$HERE/seed.ts"
mkdir -p "$RUN"

write_env() {
  [ -f "$ENV_FILE" ] && return
  ( umask 077
    KEK="$(openssl rand -base64 32)"
    IKEY="preview-$(openssl rand -hex 16)"
    cat >"$ENV_FILE" <<EOF
DATABASE_URL=$PG/$DB
KEY_ENCRYPTION_KEY=$KEK
PORT=$SERVER_PORT
SERVER_PORT=$SERVER_PORT
APP_PORT=$APP_PORT
OPENBOT_SINGLE_USER=true
TRUSTED_ORIGINS=http://localhost:$APP_PORT,http://127.0.0.1:$APP_PORT
INTELLIGENCE_API_URL=http://127.0.0.1:$INTEL_PORT
INTELLIGENCE_GATEWAY_WS_URL=ws://127.0.0.1:$INTEL_PORT
CPK_INTELLIGENCE_API_KEY=$IKEY
OPENBOT_LEARNING_AUTO_ASSIGN=false
OPENAI_API_KEY=
DO_NOT_TRACK=1
COPILOTKIT_TELEMETRY_DISABLED=true
OPENBOT_PRODUCT_TELEMETRY=0
OPENAI_BASE_URL=http://127.0.0.1:9/v1
EOF
  )
  chmod 600 "$ENV_FILE"
}

psql_db() { # db sql...
  local db="$1"; shift
  docker exec -i liquid-preview-postgres-1 psql -v ON_ERROR_STOP=1 -qtAX -U openbot -d "$db" "$@"
}

ensure_db() {
  if ! docker ps --format '{{.Names}}' | grep -qx liquid-preview-postgres-1; then
    docker compose -p liquid-preview -f "$PREVIEW/compose.yml" up -d --wait
  fi
  for _ in $(seq 1 30); do psql_db openbot -c 'select 1' >/dev/null 2>&1 && break; sleep 1; done
  if [ "$(psql_db openbot -c "select 1 from pg_database where datname='$DB'")" != "1" ]; then
    psql_db openbot -c "CREATE DATABASE $DB OWNER openbot" && echo "created database $DB"
  fi
  psql_db "$DB" -c 'CREATE EXTENSION IF NOT EXISTS vector' >/dev/null
}

running() { [ -f "$RUN/$1.pid" ] && kill -0 "$(cat "$RUN/$1.pid")" 2>/dev/null; }

start_bg() { # name dir cmd...
  local name="$1" dir="$2"; shift 2
  if running "$name"; then echo "$name already running (pid $(cat "$RUN/$name.pid"))"; return; fi
  # setsid makes it its own group leader; it writes its pid (= the group id stop kills).
  (cd "$dir" && exec setsid bash -c 'echo $$ >"$0"; exec "$@"' "$RUN/$name.pid" "$@") \
    >"$RUN/$name.log" 2>&1 </dev/null &
  sleep 1
  echo "started $name (pid $(cat "$RUN/$name.pid")), log $RUN/$name.log"
}

wait_up() { # url
  for _ in $(seq 1 120); do curl -fs -o /dev/null "$1" && { echo "up: $1"; return 0; }; sleep 1; done
  echo "NOT UP: $1 (see $RUN/*.log)"; return 1
}

do_stop() {
  for name in app server intelligence; do
    local f="$RUN/$name.pid"
    if [ -f "$f" ]; then
      local pid; pid="$(cat "$f")"
      kill -- "-$pid" 2>/dev/null || kill "$pid" 2>/dev/null || true
      rm -f "$f"; echo "stopped $LETTER/$name"
    fi
  done
}

do_status() {
  echo "area $LETTER  code $WT  db $DB"
  for name in intelligence server app; do
    if running "$name"; then echo "  $name: running (pid $(cat "$RUN/$name.pid"))"; else echo "  $name: stopped"; fi
  done
  echo "  app    http://127.0.0.1:$APP_PORT/"
  echo "  server http://127.0.0.1:$SERVER_PORT/health"
  echo "  intel  http://127.0.0.1:$INTEL_PORT/healthz"
}

do_start() {
  [ -d "$WT/app" ] || { echo "no worktree at $WT" >&2; exit 1; }
  [ -d "$WT/node_modules" ] || (cd "$WT" && bun install)
  write_env
  ensure_db
  (cd "$WT" && bun run generate:app-config >/dev/null)
  (cd "$WT/server" && bun --env-file="$ENV_FILE" scripts/migrate.ts)

  set -a; . "$ENV_FILE"; set +a
  PORT=$INTEL_PORT HOST=127.0.0.1 start_bg intelligence "$WT/intelligence-lite" bun src/index.ts
  start_bg server "$WT/server" bun --env-file="$ENV_FILE" src/index.ts
  start_bg app "$WT/app" bun --bun node_modules/vite/bin/vite.js --host 127.0.0.1 --port "$APP_PORT" --strictPort

  wait_up "http://127.0.0.1:$INTEL_PORT/healthz"
  wait_up "http://127.0.0.1:$SERVER_PORT/health"
  wait_up "http://127.0.0.1:$APP_PORT/"

  if [ "${LIQUID_NO_SEED:-}" != "1" ]; then
    (cd "$WT/server" && DATABASE_URL="$PG/$DB" OPENBOT_BASE_URL="http://127.0.0.1:$SERVER_PORT" \
      bun "$SEED") || echo "seed failed (preview still running)"
  fi
  echo "Area $LETTER: open http://127.0.0.1:$APP_PORT/  (ssh -L $APP_PORT:127.0.0.1:$APP_PORT)"
}

case "$ACTION" in
  start) do_start ;;
  stop) do_stop ;;
  restart) do_stop; sleep 1; do_start ;;
  status) do_status ;;
  logs) tail -n 40 "$RUN"/*.log ;;
  *) echo "unknown action $ACTION" >&2; exit 2 ;;
esac
