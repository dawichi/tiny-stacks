# Architecture Overview

tiny-stacks is a browser-only Angular game. Vercel serves the built frontend; the application has no backend API, account system, or server-side game state. The game graph, simulation, and progress run in the player's browser.

## Routes and modes

| Route | Mode | State behavior |
|-------|------|----------------|
| `/` | Home | Links to the optional tutorial, Sandbox, and Challenges. |
| `/tutorial` | Tutorial | Loads its guided board; completion is stored locally. |
| `/sandbox` | Sandbox | Loads an editable example or the player's saved board and Origin rates. With `?board=`, shows a shared board without saving it until the player keeps it. |
| `/challenges` | Challenge list | Shows today's daily deploy (after Launch Day) and thirteen levels in eight chapters, unlocked progressively, with the personal-best cost per level. |
| `/challenges/:id` | Challenge | Loads a challenge-owned board; deploy locks editing and scores the scripted run. With `?board=`, starts from a shared board that fits the level. Locked levels redirect to the list. `daily-YYYY-MM-DD` ids load the [daily deploy](../gameplay/challenges.md#daily-deploy) for that date. `custom?level=…` loads a [custom level](../gameplay/challenges.md#custom-levels), as a test run until it is calibrated; it is never saved to progress. |
| `/editor` | Level editor | Edits a custom level (starting board, traffic, rules) and opens it as a test run. Keeps the draft locally. |

Tutorial is recommended and optional. Sandbox and the first Challenge are available without completing it.

The home page ships in the initial bundle; every other route is lazy-loaded (`loadComponent` in `app.routes.ts`), so the first visit downloads only what the home page needs.

## Application boundaries

- `src/app/core/game/` owns board rules, the simulation model, tick engine, service configuration, routing, and metrics.
- `src/app/core/storage/` owns typed local-storage access and validation of values read from storage.
- `src/app/core/sharing/` owns packed boards (`board-link.ts`), used by share links and saved personal bests.
- `src/app/core/challenges/` owns challenge definitions, board setup, requirement checks, deploy scoring, the post-deploy diagnosis, the shared traffic profile (`traffic-profile.ts`), the daily level generator, custom levels (`custom-level.ts`), the balance harness, and progress.
- `src/app/core/tutorial/` owns tutorial steps and completion state.
- `src/app/features/` contains routed screens and UI components grouped by feature.
- `src/app/app.routes.ts` defines the public routes.

`Simulation` is framework-independent. Angular services own the interactive board and coordinate game modes around it. See [Simulation Model](simulation.md) for request, time, and metrics behavior.

## State and persistence

`GameStateService` owns the active board and undo/redo history. Loading a mode replaces the board and resets history. Challenge boards also identify pre-placed services that cannot be moved or deleted; their settings and connections remain editable.

`StorageService` writes only app-owned keys in origin-scoped `localStorage`:

| Key | Owner | Contents |
|-----|-------|----------|
| `tiny-stacks-state` | Sandbox | Versioned board (including service settings and path rules) and per-Origin requests-per-second rates. |
| `tiny-stacks-challenge-progress` | Challenges | Versioned stars and the personal-best run (metrics and packed board) by challenge. |
| `tiny-stacks-tutorial-complete` | Tutorial | Completion flag. |
| `tiny-stacks-editor-draft` | Level editor | The unfinished custom level, as a level code. |

Sandbox board state has a version number (currently 2). `sanitizeSandboxState` accepts versions 1 and 2 and the legacy unversioned shape, drops unknown versions, and sanitizes services, service settings, connections, method and path rules, and traffic rates. Challenge progress is stored as version 2; progress from the earlier eight-level design is discarded because its levels no longer exist. The editor draft is decoded like a shared level code. `StorageService.clearAll()` removes only these four keys; it leaves unrelated storage on the same origin alone.

The player owns this browser data. It is not synchronized to a server or backed up by the project. Clearing browser storage or switching browsers can remove progress.

## Trust boundaries

- The public browser bundle contains no application secrets and performs no authenticated server operations.
- Browser storage is runtime-controlled input. JSON parsing alone does not validate it; storage schemas must remain in place.
- Share links are untrusted input from anyone. `decodeBoard` caps their length, gives every service a fresh id, and runs the board through `sanitizeBoard`; challenge links must also pass `fitBoardToLevel`. A link carries only a board: no ids, progress, or settings beyond the board's own. Level links (`?level=`) are decoded by `decodeLevel`, which also caps and cleans the name and briefing text, clamps traffic to the editor's ranges, and refuses a level with problems.
- GitHub stores the source repository and runs CI. Vercel builds and serves the public frontend through its Git integration.
- Vercel account credentials and project settings are managed externally and must not be copied into this repository.

## Current design rationale

- A plain TypeScript simulation separates request behavior from Angular rendering and lets tests advance simulated time directly.
- Sandbox-owned board persistence prevents Tutorial and Challenges from overwriting a player's sandbox.
- Challenge definitions are data-driven, and seeded runs make retries repeatable.

Challenge scoring and the mechanics behind it are recorded in [ADR 0001](../adr/0001-outcome-based-challenge-scoring.md). Create an ADR when a future change needs an explicit decision record with supported alternatives and consequences.
