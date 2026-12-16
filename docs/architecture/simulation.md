# Simulation Model

`src/app/core/game/simulation.ts` is the framework-independent simulation engine. `TickEngineService` supplies the active board and traffic settings, advances the engine, and publishes immutable Angular signal snapshots. The reasons behind the mechanics introduced for the level progression are recorded in [ADR 0001](../adr/0001-outcome-based-challenge-scoring.md) and, for Read Replicas, split writes and autoscaling, [ADR 0002](../adr/0002-data-and-elastic-chapters.md).

## Time and runs

- The normal engine advances at 60 ticks per second.
- Speed controls run 1, 2, or 4 simulation steps per real tick. They change simulation speed without changing the model's per-step behavior.
- Simulation time drives traffic phases, outages, queue processing, cache expiry, retries, and metrics. Results do not depend on wall-clock time.
- Challenge runs seed routing, traffic, keys, and processing times from the challenge ID. Retrying the same level uses the same seed.
- A scripted run issues traffic for its phases, then drains for up to `RUN_DRAIN_MS` (10 s) while open client requests, pending retries, and queued writes finish. Writes still queued after the drain count as lost.
- A deployment summary is measured for the scripted run. Sandbox metrics are rolling live metrics and are separate from challenge scoring.

## Traffic

- Each Origin has a traffic pattern: a request rate, optional phases with their own rates, and a weighted distribution of entries.
- An entry names a method and a resource family (`products`, `orders`, ...). Entries can also set:
  - `keys` and `skew`: the request picks a key with Zipf popularity, so a few keys are hot and the rest form a long tail.
  - `bot`: the request comes from a scraper. Bots load the system but never count in player metrics. A Gateway blocks them.
  - `sync`: the client waits for confirmation that the write landed. A sync write fails at a Message Queue.
- A pattern can set client behavior: `timeoutMs`, `retries`, and `backoffMs`. A client that times out abandons its attempt and retries after an exponential backoff with 0.5x to 1.5x jitter. The abandoned attempt keeps using capacity until it finishes, so retries add load. A retried request's latency includes its earlier attempts.

## Request flow

Requests move through the board's directed service graph and return along the recorded route. Service queues, processing capacity, hop latency, outages, and service-specific behavior affect completion and latency.

- REST and Database processing times vary (Erlang-2 distribution, capped at 4x the base time), so P95 latency reflects real tail behavior, not just queue depth. Other services use constant times.
- If a service has outgoing connections but none accepts the request, the request fails. A connection accepts a request when its method rule and its path rule (resource families) both allow it. Empty rules allow everything. REST and Database services with no downstream connection act as terminal services.
- **Cache**: an LRU cache keyed by resource and key. Hits return quickly; misses go to the backing route and the response is cached. Entries expire after a 60 s TTL, and writes that reach the associated Database invalidate the key. Sizes: small (50 keys, $1/s), medium (200 keys, $2/s), large (1000 keys, $4/s).
- **Message Queue**: acknowledges asynchronous writes right away and delivers them in the background. GET requests and sync writes fail at a Queue, because nobody can answer them there. Write lag (time from acknowledgement to landing) is measured.
- **Load Balancer**: sends each request to the least busy healthy target. When a target fails a request, the balancer ejects it for 2 s (passive health check) and retries the request once on another target.
- **Read Replica**: a read-only copy of the Database. It answers GETs at about 20 req/s ($3/s, no per-operation charge); a write that reaches it fails (`readOnly`). Replication lag is not modeled.
- **Autoscaling** (REST Service setting): target tracking with the `AUTOSCALE` policy. Each second it measures demand (busy workers plus queued requests) and asks for enough instances to bring it to 70% busy, from 1 to 4. New instances bill at once and take requests 3 s later; one instance is removed at a time after 5 s of lower demand. Each instance has the service's workers, queue, and running cost. Load Balancers weigh an autoscaled target by its current capacity.
- **API Gateway**: blocks bot traffic. With a rate limit set (5 to 200 req/s), it admits requests through a token bucket with a 0.25 s burst and rejects the rest immediately.
- Other services select among eligible outgoing connections using configured weights.
- Outages either take a service down (requests to it fail) or slow it down by a factor.

## Metrics

Live metrics include completions, failures, active requests, average and P95 latency, throughput, error rate, estimated cost, queue state, bots blocked, and rate-limited requests. Challenge deployment results include run duration, completed and failed client requests, latency, throughput, total cost, Database operations, lost writes, and P95 write lag.

Cost is the sum of each service's per-second cost over the run, plus a fixed cost per Database operation.

A finished run also produces a `RunReport`, used only by the results dialog, never by scoring:

- **Timeline**: one point per second of the run, drain included, with requests answered, requests failed for good (after retries), P95 latency of that second's answers, and the traffic phase.
- **Per-service stats**: client attempts that failed there by cause (`overloaded`, `down`, `noRoute`, `rateLimited`, `needsAnswer`, `readOnly`, `backlogFull`, `timeout`, `unfinished`), time client requests spent there, peak load (queue plus workers in use), average worker utilization against the capacity at each step, running cost while traffic ran (every instance included), and the most instances it ran at once.

Collecting the report and the autoscaling policy draw no random numbers, so it never changes a run's results. `run-diagnosis.ts` turns the report into findings, as described in [Challenge Goals and Calibration](../gameplay/challenges.md#results-report).

Challenge scoring and level calibration are documented in [Challenge Goals and Calibration](../gameplay/challenges.md). Recheck `simulation.spec.ts`, the balance harness, and the fixtures when changing routing, capacity, time, or metrics.
