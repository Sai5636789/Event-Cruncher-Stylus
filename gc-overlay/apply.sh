#!/usr/bin/env bash
# Adds the ECS Recording Space to a plain Grammar Cruncher checkout, without touching the GC repo.
#   gc-overlay/apply.sh [path-to-grammar-cruncher]     (default: apps/grammar-cruncher)
# Safe to run again: it does nothing if the overlay is already in place.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GC="$(cd "${1:-$HERE/../apps/grammar-cruncher}" && pwd)"
PATCH="$HERE/patches/student-integration.patch"
WANT="$(tr -d '[:space:]' < "$HERE/GC_BASE")"

[ -d "$GC/apps/student/src" ] || { echo "Not a Grammar Cruncher checkout: $GC (did you run: git submodule update --init?)" >&2; exit 1; }

# 1. The patch only fits one GC version. Refuse to guess on another one.
HAVE="$(git -C "$GC" rev-parse HEAD)"
if [ "$HAVE" != "$WANT" ]; then
  echo "Grammar Cruncher is at $HAVE but the overlay was made for $WANT." >&2
  echo "Run: git submodule update --init apps/grammar-cruncher   (or re-make the patch, see gc-overlay/README.md)" >&2
  exit 1
fi

# 2. The five edited GC files (a patch, so only our added lines are stored).
if git -C "$GC" apply --reverse --check "$PATCH" 2>/dev/null; then
  echo "Integration patch already applied."
elif git -C "$GC" apply --check "$PATCH" 2>/dev/null; then
  git -C "$GC" apply "$PATCH"; echo "Integration patch applied."
else
  echo "The integration patch does not fit this Grammar Cruncher checkout (it has local changes or another version)." >&2
  exit 1
fi

# 3. The Recording Space itself (new files; copied over, so edits in gc-overlay/files always win).
mkdir -p "$GC/apps/student/src"
rm -rf "$GC/apps/student/src/tdp"
cp -R "$HERE/files/apps/student/src/tdp" "$GC/apps/student/src/tdp"
echo "Recording Space copied into $GC/apps/student/src/tdp"
