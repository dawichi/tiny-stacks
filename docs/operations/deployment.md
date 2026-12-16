# Development and Deployment

## Local development

The project uses Bun `1.3.4` (`packageManager` in `package.json`). Install from the committed lockfile and run the app with:

```sh
bun install --frozen-lockfile
bun start
```

The development server uses `http://localhost:4200`.

| Purpose | Command |
|---------|---------|
| Lint and format check | `bun run check` |
| Type-check app and tests | `bun run typecheck` |
| Production build | `bun run build` |
| Unit tests | `bun run test` |
| Browser tests | `bun run e2e` (first time: `bunx playwright install chromium`) |
| Dependency audit | `bun audit` |

## Continuous integration

GitHub Actions runs on pushes, pull requests, manual dispatch, and weekly. It uses Ubuntu, Bun `1.3.4`, and `bun install --frozen-lockfile`, then runs `bun run typecheck`, `bun run check`, `bun audit --audit-level=critical`, `bun run test`, `bun run build`, and the Playwright browser tests (`bun run e2e`, after installing Chromium).

Tests come in five layers. The first four run in Vitest with jsdom (`bun run test`); the last runs in a real Chromium (`bun run e2e`):

| Layer | Files | What it protects |
|-------|-------|------------------|
| Simulation | `core/game/simulation.spec.ts` | Each engine mechanic (Cache sizes, LB retries, queues, bots, path rules, retries, rate limits, slowdowns) and determinism. |
| Balance | `core/challenges/balance.spec.ts`, `core/challenges/daily.spec.ts` | Every level: starting board, solving it without the lesson, the intended board, and the overbuilt board score as designed, on several seeds. Generated dailies: same level for every player, a three-star reference and a starting board that does not pass. `core/challenges/custom-level.spec.ts`: custom level codes round-trip, tampered codes are clamped or refused, and a test run calibrates a level its creator solves with three stars. See [challenge calibration](../gameplay/challenges.md). |
| Campaign | `core/challenges/challenge-playthrough.spec.ts` | Every level played in order through the real app services (tick engine, deploy, scoring, progress, unlocks). The app must give exactly the harness result, at any speed and after any build time. |
| Rendered UI | `features/**/*.spec.ts` | Challenge list and page (briefing, deploy, results, next level, locked redirect, requirements, outage badges), inspector controls (Cache size, rate limit, path rules), and Sandbox keyboard play and persistence. `core/tutorial/tutorial.spec.ts` covers the tutorial steps. |
| Browser | `e2e/*.e2e.ts` | What jsdom cannot see: fixed panels never covering a pre-placed service on any level ([board clearance rules](../design/ui-layout.md#board-clearance-for-challenge-levels)), Hot Reads built by hand with real drag and drop and scored at real speed, the full tutorial with panel clearance at every step, outage badges rendered unclipped, the results report (diagnosis, timeline hover, no horizontal overflow), share links (a board shared after three stars opens for a fresh player and scores the same, a Sandbox link never overwrites the visitor's board, broken and foreign links are refused), the personal best loading back with undo, Lunch Rush won by turning on autoscaling in the inspector (and the toggle absent from earlier levels), today's daily deploy locked until Launch Day and then opening from the list with its briefing, the level editor (a level made, test-run, calibrated, and shared, then scored the same by a fresh player; the draft surviving a reload; broken level links refused), and every route loading without console errors. |

The full dependency report is produced with `bun audit`. CI fails for critical advisories; the accepted current baseline has no critical findings but contains high and moderate build/test dependency advisories. GitHub vulnerability alerts and Dependabot security updates are enabled. The maintainer reviews new alerts weekly; target remediation is seven days for high, 30 days for moderate, and 90 days for low severity. See the [dependency security guide](dependency-security.md) for the current scan and triage policy.

## Production deployment

- Production URL: [tiny-stacks.dawichi.dev](https://tiny-stacks.dawichi.dev).
- Vercel project: `tiny-stacks`, configured with the Angular framework.
- Source: `dawichi/tiny-stacks` on GitHub.
- Vercel deploys automatically through its Git integration when changes are pushed to `main`. The Vercel deployment history inspected for this documentation work showed production deployments from that repository and branch.
- The maintainer has chosen to keep direct pushes to `main`; pull requests are not required and CI is not a pre-deployment gate. A push may reach production before its GitHub Actions run completes. This is an explicit, scoped release exception: run the full local validation before pushing, then inspect CI and Vercel immediately after the push. If CI fails, fix forward or roll back the deployment.
- Vercel's project inspection reported no custom root directory, build command, or output directory override. Project-level settings and the Git integration remain managed in Vercel.
- [vercel.json](../../vercel.json) pins the dependency install to Bun `1.3.4` with the frozen lockfile. Vercel auto-detects the Angular build/output settings and serves the frontend.

Treat a push to `main` as a production release. Direct-to-main release is authorized for this project; otherwise, do not push or change production without an explicit user request.

## Inspecting and recovering deployments

The Vercel CLI is not a project dependency. If it is unavailable globally, invoke it with Bun:

```sh
bunx --yes vercel project inspect tiny-stacks
bunx --yes vercel inspect https://tiny-stacks.dawichi.dev
bunx --yes vercel list tiny-stacks --limit 10
```

Rollback command syntax is:

```sh
bunx --yes vercel rollback <deployment-id-or-url>
```

Inspect the deployment and confirm the target with the user before running rollback; it changes production traffic. Vercel serves the frontend, while player progress remains in each browser's local storage and is unaffected by a deployment rollback.

## Failure boundaries

- A frontend build or deployment failure is handled through GitHub Actions and Vercel deployment history.
- The application has no backend service, database, or server-side progress backup.
- Vercel project settings and GitHub integration credentials remain external to this repository.
