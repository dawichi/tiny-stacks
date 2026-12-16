# ADR 0002: Read Replicas, split writes and autoscaling as two advanced chapters

- Status: Accepted
- Date: 2026-12-16

## Context

The first ten levels cover caching, scaling out, load balancing, queues, the edge and retry storms. Three common scaling tools were missing, and each needs something the engine could not express:

- **Read replicas.** Caches only help when reads repeat. When reads are spread over thousands of keys, the real-world answer is more copies of the data for reads. The board had no read-only store, and a second Database accepted writes too.
- **Splitting writes.** Caches, replicas and queues do not help when the load is confirmed writes. The answer is to split the data so each record has one home. A second Database could be wired in, but nothing stopped the same record from being written to both.
- **Autoscaling.** Scaling out was static: capacity for the peak is paid for all day. Real platforms add and remove instances with load, with a warm-up delay.

A circuit breaker was also considered.

## Decision

1. **Read Replica service** (`ServiceType.READ_REPLICA`): a 2×2 terminal service with one input. It answers GETs like a Database (about 20 req/s, variable processing time), costs $3/s and has no per-operation charge. Any write that reaches it fails with the `readOnly` cause. It does not model replication lag.
2. **Split writes are checked as a requirement, not simulated as data.** The `writesPartitioned` topology condition (`partitioned(...)` in `challenge-conditions.ts`) follows every connection a write to a resource can take, from every Origin, and requires it to reach at most one Database. Path rules give each resource its home. Without the requirement, two Databases behind an unfiltered connection would split records at random and still score well.
3. **Autoscaling is a REST Service setting** (`settings.autoscale`), using target tracking (`AUTOSCALE` in `service-types.config.ts`). Once a second, it measures demand (busy workers plus queued requests) and asks for enough instances to bring it to 70% busy, from one to four. New instances bill from the moment they are requested and take requests 3 s later. It drops one instance at a time after 5 s of lower demand. Every instance has the service's workers, queue and cost. The policy draws no random numbers, so runs stay deterministic.
4. **The setting is only offered where it is taught.** `GameStateService.autoscaleAvailable` is true in the Sandbox and in levels that teach or use `autoscaling`. Fixtures and share links that turn it on elsewhere are refused (`fitBoardToLevel` reports `setting`). Otherwise it would trivialize Scale Out and the levels after it.
5. **New chapters come after Launch Day**: chapter 7, "Data at scale" (Catalog Browse, Write Wall), and chapter 8, "Elastic capacity" (Lunch Rush). Launch Day stays the capstone of the core path, and these are advanced levels with the same star rules and balance harness.
6. **No circuit breaker level.** The fail-fast lessons it would teach are already covered: the Load Balancer ejects and retries around failed targets, and the Gateway rate limit sheds load early. A breaker trades errors for latency, and every error still costs stars, so a level built on it would mostly teach the scoring rules rather than the pattern.

## Alternatives considered

- **Replicas as a Database setting** (a replica count). Rejected: the lesson is routing reads and writes differently, which needs a separate box on the board and the existing GET-only rules.
- **Hash-based sharding by key.** Rejected for now: the board routes by resource family, so partitioning by resource (functional partitioning) is expressible with path rules the player already knows. Key-range sharding would need a new kind of rule.
- **An autoscaling group service** holding several REST instances. Rejected: a setting keeps the board readable and shows instances as a badge on the service.

## Consequences

- `RunReport` service stats gain `cost` (every instance included) and `peakInstances`, and utilization is measured against the capacity at each step. The diagnosis charges autoscaled services their real cost and points a full Database at replicas or a second Database, depending on what the level offers.
- The Sandbox palette gains the Read Replica, and its REST Services can autoscale.
- Levels 1 to 10 and their scores are unchanged: the new mechanics only apply to boards that use them.
