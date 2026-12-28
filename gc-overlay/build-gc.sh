#!/usr/bin/env bash
# Builds and starts Grammar Cruncher with the Recording Space on http://localhost:3001
# (ECS is on 3000 and the landing page on 3003, as in the request to UF IT).
#   gc-overlay/build-gc.sh
set -euo pipefail
export DEMO_PORT="${DEMO_PORT:-3001}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
"$HERE/apply.sh"
cd "$HERE/../apps/grammar-cruncher/demo"
docker compose up -d --build "${@:-web}"
