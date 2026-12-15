# ADR 0001: Outcome-based challenge scoring and a redesigned progression

- Status: Accepted
- Date: 2026-12-15

## Context

Version 1 challenges awarded each star for matching a prescribed board shape, with loose metric thresholds attached. Measured against the reference solutions, the shape did almost all of the work:

- Level 1's one-star board already met the three-star thresholds, with a lower P95 than the two-star board.
- Level 3's three tiers performed within 30 ms of each other under one shared threshold, so two stars rewarded route rules that changed nothing.
- Level 5's first two stars were identical in performance to the untouched starting board.
- Cost was measured, displayed and persisted, but no level used it. Every level supplied exactly the parts it needed.
- The model hid several trade-offs: two cache keys per resource made every Cache hit about 96% of the time, constant processing times made P95 reflect only queue depth, and acknowledged queue messages that never reached the Database were not scored.

Patching levels individually against new rules would leave the set inconsistent, so the engine changes and the level set were redesigned together.

## Decision

1. **Stars mean the same thing in every level.** ★1: error rate below 5%. ★2: error rate below 1% and P95 below the level SLO (500, 800 or 1000 ms). ★3: ★2 within the level budget (total run cost).
2. **Board-shape checks are hard requirements, not stars.** A level only declares one when the lesson is the rule itself (for example, all traffic enters through the Gateway, or no acknowledged write is lost). A failed requirement scores zero stars and the results explain why.
3. **Each level introduces at most one concept** (`teaches`), may only rely on concepts introduced earlier (`uses`), and the concept must be necessary.
4. **The intended solution is the cheapest three-star board.** A balance harness proves it for every level (see `src/app/core/challenges/balance.spec.ts`).
5. **A budget replaces fixed part counts**, except in the level that introduces a service.
6. **The simulation gains the mechanics the progression needs:** resources with many keys and Zipf popularity, Cache sizes with LRU eviction, seeded processing-time variance, passive Load Balancer health checks (eject and retry once on another target), write tracking (write lag and lost writes), traffic classes with Gateway authentication, path route rules with sync writes that a queue cannot accept, and client timeouts and retries with Gateway rate limiting.
7. **Version 1 progress is discarded** rather than mapped, because v1 stars measured something different.

## Alternatives considered

- **Keep topology stars and tighten thresholds.** Rejected: it still rewards one prescribed shape and leaves cost unused.
- **A health-check detection delay on the Load Balancer.** Rejected during calibration: a least-busy balancer sends most traffic to a crashed, empty backend during the delay, which makes the Load Balancer look worse than a random split. Passive ejection with one retry matches common proxies and keeps the lesson clear.
- **A bulkhead level using slow request classes.** Rejected: with two backends, splitting by path often raised read P95 because each pool ran hotter, so it could not be the cheapest correct answer. Sync writes that a queue cannot accept make path rules necessary in a way players can reason about.
- **Map v1 stars onto v2 levels.** Rejected: the levels and star meanings changed.

## Consequences

- Level tuning is data work in `challenge-definitions.ts`, checked by the balance harness and its generated report.
- Players can solve levels in more than one way; any board that meets the outcomes and requirements earns the stars.
- Existing players start Challenges again from Level 1. Sandbox boards are migrated.
