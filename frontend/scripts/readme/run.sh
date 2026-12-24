#!/usr/bin/env bash
# Retake the README screenshots: bash frontend/scripts/readme/run.sh
# Needs Docker, uv, bun and Google Chrome. Your own database, Redis data and
# browser sessions are not used, and nothing is sent to X, LinkedIn or a model.
set -euo pipefail

root="$(cd "$(dirname "$0")/../../.." && pwd)"
work="$(mktemp -d)"
sessions="/tmp/linkx/sessions"
db="linkx-readme-db" cache="linkx-readme-redis"

export POSTGRES_SERVER=127.0.0.1 POSTGRES_PORT=55432 POSTGRES_DB=app
export POSTGRES_USER=postgres POSTGRES_PASSWORD=readme
export REDIS_URL=redis://127.0.0.1:56379/0 SCHEDULER_ENABLED=false
export ENVIRONMENT=local SECRET_KEY=readme-demo SENTRY_DSN=
export FIRST_SUPERUSER=maya@example.com FIRST_SUPERUSER_PASSWORD=readme-demo-pass
export SESSIONS_DIR="$sessions" UPLOAD_DIR="$work/uploads"
export README_WEB=http://127.0.0.1:4011 README_API=http://127.0.0.1:8011
export README_MODEL_PORT=8399 FRONTEND_HOST="$README_WEB" VITE_API_URL="$README_API"
export AI_API_BASE="http://127.0.0.1:$README_MODEL_PORT/v1"
export OPENAI_API_COMPATIBLE_BASE_URL="$AI_API_BASE"
export OPENAI_API_COMPATIBLE_API_KEY=demo AI_API_KEY=demo
export AI_MODEL=openai/gpt-5.6-luna VISION_AI_MODEL=openai/gpt-5.6-luna

pids=()
cleanup() {
  for pid in ${pids[@]+"${pids[@]}"}; do kill "$pid" 2>/dev/null || true; done
  docker rm -f "$db" "$cache" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

wait_for() {
  for _ in $(seq 60); do
    "$@" >/dev/null 2>&1 && return
    sleep 0.5
  done
  echo "Timed out waiting for: $*" >&2
  tail -20 "$work"/*.log >&2
  exit 1
}

docker run -d --rm --name "$db" -p 127.0.0.1:55432:5432 \
  -e POSTGRES_PASSWORD -e POSTGRES_USER -e POSTGRES_DB postgres:18-alpine >/dev/null
docker run -d --rm --name "$cache" -p 127.0.0.1:56379:6379 redis:7-alpine >/dev/null

(cd "$root/frontend" && bunx vite build --outDir "$work/web" >"$work/build.log" 2>&1) &
build=$!

cd "$root/backend"
wait_for docker exec "$db" pg_isready -h 127.0.0.1 -U postgres -d app
uv run alembic upgrade head >"$work/migrate.log" 2>&1
uv run python app/initial_data.py >"$work/initial.log" 2>&1
uv run python ../frontend/scripts/readme/seed.py 2>"$work/seed.log"
uv run uvicorn app.main:app --host 127.0.0.1 --port 8011 >"$work/api.log" 2>&1 &
pids+=($!)

wait "$build"
cd "$root/frontend"
bunx vite preview --outDir "$work/web" --host 127.0.0.1 --port 4011 --strictPort \
  >"$work/web.log" 2>&1 &
pids+=($!)

wait_for curl -fs "$README_API/api/v1/utils/health-check/"
wait_for curl -fs "$README_WEB"
bun scripts/readme/capture.mjs
