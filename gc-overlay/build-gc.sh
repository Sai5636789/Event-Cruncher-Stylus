#!/usr/bin/env bash
# Builds and starts Grammar Cruncher with the Recording Space on http://localhost:8080
#   gc-overlay/build-gc.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
"$HERE/apply.sh"
cd "$HERE/../apps/grammar-cruncher/demo"
docker compose up -d --build "${@:-web}"
