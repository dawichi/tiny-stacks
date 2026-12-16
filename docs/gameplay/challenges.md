# Challenge Goals and Calibration

Challenge definitions in `src/app/core/challenges/challenge-definitions.ts` are the source of truth for starting boards, traffic, outages, palettes, requirements, SLOs, and budgets. The decision behind this scoring model is recorded in [ADR 0001](../adr/0001-outcome-based-challenge-scoring.md). Runs use a fixed seed per level, so a retry repeats the same traffic and routing choices.

## Stars

Every level uses the same three star tiers. Only the SLO and budget change between levels.

| Stars | Name | Condition |
|-------|------|-----------|
| ★1 | It works | Error rate below 5%. |
| ★2 | Meets the SLO | Error rate below 1% and P95 latency below the level's SLO. |
| ★3 | Within budget | ★2, plus total run cost at or below the level's budget. |

- Requirements are checked before stars. A level with a failed requirement scores 0 stars, whatever the metrics say. Requirements are rare and only state what the story demands, such as "all traffic enters via the Gateway" or "no acknowledged write is lost". They never describe the solution's shape.
- SLOs come from a fixed set: 500, 800, 1000, or 1500 ms. The 1500 ms SLO is reserved for levels where clients retry, because a retried request carries the latency of its earlier attempts.
- Cost is the infrastructure bill for the run (per-second service costs) plus Database operations. Cache sizes cost more as they grow.
- The first level is open immediately. Each later level unlocks after earning at least one star on the previous one.
- Pre-placed services are locked in place, but their settings (Cache size, rate limit) and connections can be edited.
- Palettes are budget-driven: services are unlimited, except the service a level introduces, which is limited so the lesson stays focused: to one, or to one more than the intended board needs (three Read Replicas, two extra Databases) so an overbuilt answer is possible.

## Progression

Thirteen levels in eight chapters. Each level introduces at most one concept. The capstone of a chapter combines what the player already knows. Chapters 7 and 8 come after Launch Day: they add mechanics the first six chapters do not use (see [ADR 0002](../adr/0002-data-and-elastic-chapters.md)).

| # | Level | Chapter | Teaches | SLO | Budget | Pressure | Intended answer |
|---|-------|---------|---------|-----|--------|----------|-----------------|
| 1 | Hot Reads | Find the bottleneck | Cache | 800 ms | $215 | A 30 req/s peak of repeated reads drowns the Database. | Put a Cache in front of the Database and remove the bypass. |
| 2 | Long Tail | Find the bottleneck | Cache sizing | 800 ms | $255 | The catalog has about 200 popular keys and the pre-placed small Cache holds 50. | Upgrade the Cache to medium. Large also works but blows the budget. |
| 3 | Scale Out | Scale and survive | Scale out | 800 ms | $290 | A 60 req/s front-page peak saturates one REST backend. | Add a second REST service. |
| 4 | Unreliable Hosts | Scale and survive | Load balancing | 800 ms | $330 | Both REST services crash at different times during the run. | A Load Balancer in front of both, so failed hosts are ejected and requests retried on the healthy one. |
| 5 | Order Rush | Writes | Async writes | 800 ms | $265 | A write-heavy order rush overloads the Database. No write may be lost. | Send writes through a Message Queue, keep reads on the Database path. |
| 6 | Flash Sale | Writes | (combination) | 800 ms | $275 | Browsing and buying peak together. A queue or a Cache alone is not enough. | Cache for reads and Queue for writes. |
| 7 | Scrapers | The edge | Gateway auth | 800 ms | $330 | 40% of traffic is bots crawling 3000 keys, which wrecks the Cache. Requirement: all traffic enters via the Gateway. | A Gateway as the only entry point blocks the bots. |
| 8 | Checkout | The edge | Path rules | 800 ms | $375 | Orders may be queued, but payments are confirmed synchronously and fail at a Queue. No write may be lost. | Path rules: orders go to the Queue, payments go straight to the Database. |
| 9 | Retry Storm | Failure under pressure | Rate limiting | 1500 ms | $460 | A 1.5 s TV-ad surge triggers client timeouts and retries that keep the system overloaded long after the surge. | A Gateway rate limit sheds the surge quickly so the system recovers. |
| 10 | Launch Day | Launch | (combination) | 1000 ms | $470 | Greenfield board, 56 req/s peak, a backend outage, client retries, payments and orders. Requirements: Gateway entry and no lost writes. | Gateway, Load Balancer over two REST services, sized Cache, Queue for orders, path rules for payments. |
| 11 | Catalog Browse | Data at scale | Read Replicas | 1000 ms | $380 | A 34 req/s browsing peak spread over thousands of products: even a large Cache misses most reads, and the Database falls over. | Two Read Replicas behind GET-only rules, writes only to the Database. A third replica blows the budget. |
| 12 | Write Wall | Data at scale | Splitting writes | 1000 ms | $400 | A 32 req/s peak that is almost all confirmed writes. Requirement: each record lives in one Database. | A second Database, with path rules giving orders one home and payments and users the other. |
| 13 | Lunch Rush | Elastic capacity | Autoscaling | 500 ms | $335 | Quiet for 20 s, then a 100 req/s lunch rush, then quiet again. | Turn on autoscaling on the REST Service. Three fixed REST Services meet the SLO but pay for the rush all day. |

## Balance harness

`src/app/core/challenges/balance.spec.ts` checks every level against reference boards in `challenge-fixtures.ts`. The fixtures play by the same palette and limit rules as the player. A level only ships if all of these hold:

- **Starting board** earns at most ★1. Long Tail's starting board earns ★1 because a small Cache already works, just not fast enough; every other starting board earns 0★.
- **Without the lesson**: every board that solves the level without its new concept (for example a large Cache instead of a second backend) earns at most ★1.
- **Intended** earns ★3 with margins: cost at most 95% of budget, P95 at most 90% of the SLO, and error rate at most 0.5%. It must also earn ★3 on the robustness seeds 11, 23, 37, 41, and 59, so the answer does not depend on one lucky seed.
- **Overbuilt** (the intended board plus extra capacity) earns exactly ★2 and costs more than the budget. Spending your way out works, but it is not the best answer.
- **Progression** checks: concepts are introduced in order and only after their service is unlocked, limits only apply to the newly introduced service, SLOs come from the fixed set, and budgets never decrease within a chapter.

Run `bun run balance:report` to print the current measurements as a Markdown table. Recheck the harness whenever the simulation, traffic, or a level changes. The report at the time of writing:

| Level | Teaches | SLO | Budget | Starting board | Best without the lesson | Intended | Overbuilt | Budget headroom |
|-------|---------|-----|--------|----------------|-------------------------|----------|-----------|-----------------|
| **1. Find the bottleneck** | | | | | | | | |
| Hot Reads | cache | 800 ms | $215 | 0★ · 19.3% · 1458 ms · $199 | 0★ · 19.3% · 1458 ms · $199 | 3★ · 0.0% · 347 ms · $198 | 2★ · 0.0% · 347 ms · $276 | 8% |
| Long Tail | cache-sizing | 800 ms | $255 | 1★ · 3.5% · 1484 ms · $221 | 1★ · 3.5% · 1484 ms · $221 | 3★ · 0.0% · 634 ms · $232 | 2★ · 0.0% · 634 ms · $284 | 9% |
| **2. Scale and survive** | | | | | | | | |
| Scale Out | scale-out | 800 ms | $290 | 0★ · 23.2% · 736 ms · $206 | 0★ · 23.2% · 736 ms · $254 | 3★ · 0.0% · 329 ms · $257 | 2★ · 0.0% · 280 ms · $305 | 11% |
| Unreliable Hosts | load-balancing | 800 ms | $330 | 0★ · 18.8% · 313 ms · $274 | 0★ · 13.2% · 369 ms · $328 | 3★ · 0.0% · 332 ms · $302 | 2★ · 0.1% · 362 ms · $354 | 8% |
| **3. Writes** | | | | | | | | |
| Order Rush | async-writes | 800 ms | $265 | 0★ · 15.1% · 1339 ms · $210 | 1★ · 2.6% · 1269 ms · $234 | 3★ · 0.0% · 382 ms · $246 | 2★ · 0.0% · 253 ms · $349 | 7% |
| Flash Sale | combination | 800 ms | $275 | 0★ · 22.1% · 1417 ms · $204 | 1★ · 0.6% · 1126 ms · $243 | 3★ · 0.0% · 293 ms · $252 | 2★ · 0.0% · 293 ms · $330 | 8% |
| **4. The edge** | | | | | | | | |
| Scrapers | gateway-auth | 800 ms | $330 | 0★ · 13.7% · 1556 ms · $252, 1 req. failed | 0★ · 2.1% · 1144 ms · $356, 1 req. failed | 3★ · 0.0% · 373 ms · $302 | 2★ · 0.0% · 373 ms · $353 | 9% |
| Checkout | path-rules | 800 ms | $375 | 0★ · 27.4% · 1422 ms · $301 | 0★ · 10.1% · 440 ms · $345 | 3★ · 0.0% · 419 ms · $350 | 2★ · 0.0% · 422 ms · $433 | 7% |
| **5. Failure under pressure** | | | | | | | | |
| Retry Storm | rate-limiting | 1500 ms | $460 | 0★ · 45.5% · 4563 ms · $443 | 0★ · 45.5% · 4563 ms · $443 | 3★ · 0.0% · 1148 ms · $433 | 2★ · 0.0% · 401 ms · $491 | 6% |
| **6. Launch** | | | | | | | | |
| Launch Day | combination | 1000 ms | $470 | 0★ · 100.0% · 0 ms · $208, 1 req. failed | 1★ · 1.3% · 891 ms · $401 | 3★ · 0.0% · 787 ms · $427 | 2★ · 0.0% · 877 ms · $531 | 9% |
| **7. Data at scale** | | | | | | | | |
| Catalog Browse | read-replicas | 1000 ms | $380 | 0★ · 29.4% · 1489 ms · $218 | 0★ · 25.0% · 1577 ms · $330 | 3★ · 0.0% · 554 ms · $344 | 2★ · 0.0% · 368 ms · $429 | 10% |
| Write Wall | sharding | 1000 ms | $400 | 0★ · 28.4% · 1510 ms · $215 | 0★ · 0.0% · 480 ms · $346, 1 req. failed | 3★ · 0.0% · 643 ms · $346 | 2★ · 0.0% · 507 ms · $458 | 14% |
| **8. Elastic capacity** | | | | | | | | |
| Lunch Rush | autoscaling | 500 ms | $335 | 0★ · 41.5% · 703 ms · $120 | 0★ · 12.1% · 644 ms · $240 | 3★ · 0.0% · 177 ms · $308 | 2★ · 0.0% · 305 ms · $360 | 8% |

## Results report

After a deploy, the results dialog explains the run instead of only scoring it:

- **Diagnosis**: up to four findings from `run-diagnosis.ts`, each with a next step. Failures name the service and cause that turned away the most attempts (any source with at least 15% of them gets its own finding). A missed SLO names the service where client requests spent the most time, and the second when latency peaked. A ★2 run over budget lists the biggest costs, then flags a Cache sized above what the level pre-placed, or replicas whose combined work would fit in one fewer at under 70% busy. Lost writes get their own finding. A clean ★3 run says how much SLO and budget it had to spare.
- **Timeline**: two charts on the same time axis, never one chart with two scales. The first shows requests answered and failed per second, the second shows P95 per second against a dashed SLO line. Traffic phases are shaded bands. Hovering a second shows its numbers, and a screen-reader table lists every second.

Hints are written per cause and service type, and capacity hints use what the level offers: a full Database points at a Cache or a queue, at Read Replicas, or at a second Database with path rules; a full REST Service points at replicas, at autoscaling, or (when it already autoscales) at its warm-up. A new service type or failure cause needs its own wording. `run-diagnosis.spec.ts` deploys every level's reference boards and checks the findings: intended boards report no bottleneck, every overbuilt board explains its extra spend, and the starting boards point at the level's lesson.

## Daily deploy

After a star on Launch Day, the list offers one generated level per calendar date (`/challenges/daily-YYYY-MM-DD`, in the player's time zone). `daily.ts` builds it from the date alone, so every player gets the same level that day:

- The date seeds the traffic: a peak of 34 to 58 req/s, the read share, how many popular products the reads spread over (about 40, 200, or 1000), how many writes are payments, whether scrapers show up, and whether a REST Service crashes during the peak. The briefing describes that traffic in words.
- Every daily starts from the same board: Origin, one REST Service, one Database. The palette is Cache, REST Service, Load Balancer, Message Queue, and API Gateway, and no acknowledged write may be lost.
- A reference board is built for the traffic from moves the levels teach (a Gateway against scrapers, a Cache sized to the products, a Queue for orders with payments kept synchronous, a second REST Service and a Load Balancer when needed). It is deployed, and the SLO is the smallest one its P95 stays under with 15% to spare. The budget is its cost plus 15%, rounded up to $5.
- A date whose reference fails more than 0.5% of requests, or whose starting board earns more than one star, is rerolled from the same seed, so each daily has a known three-star answer and none is free.

Generation runs a few deploys, takes under 100 ms, and is cached per date. Only dates from 2026-12-01 up to today are playable; a future date redirects to the list. Progress keeps the 30 most recent dailies, and personal bests and share links work as on any level. `daily.spec.ts` checks determinism, date validation, and fairness on a range of dates.

## Custom levels

The level editor (`/editor`, linked from the list) lets a player make a level and share it as a link. `custom-level.ts` owns the format; the editor and the challenge page only use it.

- **Starting board.** The Origin is fixed at the usual spot. The creator places, connects, and configures services; players get them locked in place, like any level's pre-placed services. The first three columns must stay clear for the level panels.
- **Traffic and rules.** Traffic uses the same profile as the daily deploy (`traffic-profile.ts`): peak, read share, popular products, payments, scrapers, and an optional crash of one starting service during the peak. The creator picks up to six service types players can place (unlimited counts, so the palette never covers the Origin), and which rules apply: no lost writes, Gateway entry, and autoscaling.
- **Test run.** **Test your level** opens the draft as `/challenges/custom?level=…`. A test run has no SLO or budget yet. When the creator's deploy has no failed requirement and fails under 1% of requests, its P95 and cost set the SLO and budget with the daily's rule (15% margin each), and the results offer **Copy level link**. The results warn when the starting board would already earn two stars.
- **Playing a link.** A link carries the calibrated level, so everyone scores against the creator's run and sees the same briefing. Custom levels are not saved to progress and have no personal best; board share links still work on them.

Level codes are untrusted input: `decodeLevel` caps the length, sanitizes the board and text, clamps every number to the editor's ranges, and rejects a level with problems (`levelProblems`). Only a code with a valid SLO and budget plays as a finished level; anything else opens as a test run. The editor keeps an unfinished draft in local storage. `custom-level.spec.ts` covers the format, the checks, and calibration; `e2e/editor.e2e.ts` covers the whole path from the editor to another player's three stars.

## Personal best and share links

Each level keeps one personal-best run: the run with the most stars, then the lowest cost, then the lowest P95 (`isBetterRun`). Its P95, error rate, cost, and board are saved together, so they always describe the same run. The challenge header shows the best P95 and cost during the build phase, with **Load** (puts that board back, undoably) and **Share**.

A share link is the level route with a packed board: `/challenges/hot-reads?board=…`. The results dialog can share the board just deployed, and the Sandbox header can share the Sandbox board (with its Origin rates). Opening a link:

- respects progression: a link to a locked level redirects to the list like any other visit;
- must keep every pre-placed service where the level puts it, and use only the level's palette within its limits (`fitBoardToLevel`); otherwise the briefing says why and the level starts as usual;
- scores exactly as it did for the sender, because deploys are seeded per level (`shared-board.spec.ts` checks this on every level's intended board).

In the Sandbox, a shared board is shown with a **Shared board** panel and is not saved until the player chooses **Keep it**; **My board** goes back to their own.

## Progress storage

Challenge progress is stored as `{ version: 2, levels }`. Progress from the previous eight-level design (unversioned) is discarded on load, because its levels and stars no longer mean the same thing.

Shared routing, queue, cache, retry, and metric behavior is described in the [Simulation Model](../architecture/simulation.md).
