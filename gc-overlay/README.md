# gc-overlay: the Recording Space on top of Grammar Cruncher

The Recording Space screens (and the "hear this line" voice button) are **ours**. They live here, in the
ECS repo, so nothing has to be sent to the Grammar Cruncher (GC) repo.

| Path | What it is |
|---|---|
| `files/apps/student/src/tdp/` | The whole Recording Space (new files). Copied into GC at build time. |
| `patches/student-integration.patch` | The few lines added to six existing GC files (Navbar, `index.js`, `routes/index.js`, `MainLayout.jsx`, `ConstructSentence.jsx`, `constructSentence.scss`). The two router edits let the app run under `/grammar/` in production. |
| `GC_BASE` | The one GC commit the patch fits. The `apps/grammar-cruncher` submodule is pinned to it. |
| `apply.sh` | Adds the overlay to a GC checkout. Checks the pin, safe to run twice. |
| `build-gc.sh` | `apply.sh`, then builds and starts the GC containers on http://localhost:3001. |

## Everyday use
```
git submodule update --init apps/grammar-cruncher   # once, after cloning
gc-overlay/build-gc.sh                              # build GC with the Recording Space
```
**Edit the Recording Space in `gc-overlay/files/...`, not inside `apps/grammar-cruncher/`.** The copy inside the
submodule is overwritten by the next build.

## Keeping the pin
Do not move the submodule (`git submodule update --remote`, or committing a new pointer) without re-making the patch.
`apply.sh` refuses to run on any other GC commit.

## Moving to a newer GC version
1. `git submodule update --init apps/grammar-cruncher`, then `git -C apps/grammar-cruncher checkout <new commit>`.
2. Apply the six edits by hand to the six files (the old patch shows what they were).
3. `git -C apps/grammar-cruncher diff --binary -- apps/student/src/components/Navbar/index.js apps/student/src/index.js apps/student/src/layout/MainLayout.jsx apps/student/src/pages/Assignment/ConstructSentence.jsx apps/student/src/styles/pages/constructSentence.scss apps/student/src/routes/index.js > gc-overlay/patches/student-integration.patch`
4. `git -C apps/grammar-cruncher rev-parse HEAD > gc-overlay/GC_BASE`, and commit the new submodule pointer with them.
