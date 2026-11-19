#!/usr/bin/env bash
# Releases one service on this server. CI pushes the image to GHCR, pulls it here, then runs:
#   /opt/gympin/deploy.sh api|web ghcr.io/<owner>/gym-api:<tag>
# Runs database migrations (api), swaps the container, and rolls back to the previous image if
# the new one is not healthy within ~2 minutes.
set -euo pipefail
cd "$(dirname "$0")"

service=${1:?usage: deploy.sh api|web <image>}
ref=${2:?usage: deploy.sh api|web <image>}
case "$service" in api) image=gym-api ;; web) image=gym-web ;; *) echo "unknown service: $service" >&2; exit 2 ;; esac
compose() { docker compose "$@"; }
docker image inspect "$ref" >/dev/null || { echo "image $ref is not on this server (pull it first)" >&2; exit 1; }

had_previous=false
if docker image inspect "$image:current" >/dev/null 2>&1; then
  docker tag "$image:current" "$image:previous"
  had_previous=true
fi
docker tag "$ref" "$image:current"

if [ "$service" = api ]; then
  echo "==> Migrating the database"
  # A failed migration stops here: the running API is left untouched.
  if ! timeout 300 docker compose run --rm --no-deps api ./node_modules/.bin/prisma migrate deploy; then
    $had_previous && docker tag "$image:previous" "$image:current"
    echo "Migration failed or took over 5 minutes (check DATABASE_URL in api.env); nothing was released." >&2
    exit 1
  fi
fi

echo "==> Starting $service"
compose up -d --no-deps "$service"
compose up -d --no-deps caddy
compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile >/dev/null 2>&1 || true

healthy() {
  if [ "$service" = api ]; then
    [ "$(docker inspect -f '{{.State.Health.Status}}' "$(compose ps -q api)")" = healthy ]
  else
    compose exec -T web node -e "fetch('http://127.0.0.1:3100/').then(r=>process.exit(r.status<500?0:1),()=>process.exit(1))"
  fi
}

for _ in $(seq 1 40); do
  if healthy 2>/dev/null; then
    echo "==> $service ${ref##*:} is live"
    # Keep only current + previous: drop the other registry tags of this image.
    docker images --format '{{.Repository}}:{{.Tag}}' | grep "/$image:" | grep -vxF "$ref" | xargs -r docker rmi >/dev/null 2>&1 || true
    docker image prune -f >/dev/null
    exit 0
  fi
  sleep 3
done

echo "!! $service ${ref##*:} did not become healthy. Last logs:" >&2
compose logs --tail 60 "$service" >&2 || true
if $had_previous; then
  echo "==> Rolling back to the previous image" >&2
  docker tag "$image:previous" "$image:current"
  compose up -d --no-deps "$service"
fi
exit 1
