<p align="center">
  <img src="public/logo.svg" alt="tiny-stacks logo" width="120" />
</p>

<h1 align="center">tiny-stacks</h1>

<p align="center">
  A browser game for building microservice architectures and seeing how traffic moves through them.
</p>

<p align="center">
  <a href="https://tiny-stacks.dawichi.dev">Play it live</a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#how-to-play">How to play</a>
</p>

[![CI](https://github.com/dawichi/tiny-stacks/actions/workflows/ci.yml/badge.svg)](https://github.com/dawichi/tiny-stacks/actions/workflows/ci.yml)

---

## What is this?

tiny-stacks turns backend architecture into a visual puzzle. Place REST services, databases, caches, load balancers,
message queues, and gateways on a grid. Connect their ports, then watch animated requests reveal how the system handles
normal traffic, a peak, or a service outage.

The game runs entirely in your browser. It has no backend; boards and progress are saved in local storage.

## Screenshots

<p align="center">
  <img src="public/screenshots/tiny-stacks-demo.gif" alt="Sandbox demo showing a healthy 30 req/s baseline followed by a 5× traffic spike and REST Service overload" width="640" />
</p>

<p align="center">
  <a href="https://tiny-stacks.dawichi.dev/screenshots/tiny-stacks-demo.mp4">Watch the 9-second MP4</a>
</p>

<p align="center">
  <img src="public/screenshots/home-page.png" alt="Home page with the optional tutorial, Sandbox, and Challenges" width="720" />
</p>

<p align="center">
  <img src="public/screenshots/challenges.png" alt="Challenge list with today's daily deploy, the level editor, and chapters of levels with stars and personal bests" width="720" />
</p>

<p align="center">
  <img src="public/screenshots/results.png" alt="Deploy results naming the Database as the bottleneck, with a timeline of answered and failed requests against the latency SLO" width="720" />
</p>

<p align="center">
  <img src="public/screenshots/editor.png" alt="Level editor with a starting board of Origin, REST Service, and Database" width="720" />
</p>

## How to play

**Core loop:** Place → Connect → Watch → Optimize

- **Place** services from the palette onto the grid.
- **Connect** an output port to an input port.
- **Configure** route rules to send selected HTTP methods or paths down each connection, and tune services such as Cache size or the Gateway rate limit.
- Select and delete a service or connection to remove it.

### Game modes

| Mode | Description |
|------|-------------|
| **Tutorial** | Recommended, optional walkthrough of the core mechanics. |
| **Sandbox** | An editable example system, live metrics, adjustable Origin traffic, and no goals. |
| **Challenges** | Thirteen levels in eight chapters. Earn a star when it works, two when it meets the latency SLO, three when it also stays within budget. Later levels unlock as you earn stars, and after Launch Day a new generated level waits every day, the same for everyone. |
| **Level editor** | Draw a starting board, set its traffic and rules, then solve it yourself: your run sets the SLO and budget, and you get a link anyone can play. |

### Services

| Service | What it does |
|---------|-------------|
| **Origin** | Generates HTTP requests. In Sandbox, select an Origin to set its rate from 1 to 200 requests per second or trigger a temporary 5× spike. |
| **API Gateway** | The front door. Blocks bot traffic and can rate-limit requests so a surge is shed instead of piling up. |
| **REST Service** | Runs application logic and becomes a bottleneck under load. In later levels and the Sandbox it can autoscale: it adds instances as it gets busy, after a short warm-up. |
| **Database** | Stores data with limited concurrency and a cost per operation. |
| **Cache** | Serves repeated reads quickly and invalidates entries after writes reach its backing database. Comes in small, medium, and large sizes: bigger holds more keys and costs more. |
| **Message Queue** | Acknowledges writes, then delivers them asynchronously. Reads and writes that need confirmation fail at a queue, because it cannot answer them. |
| **Load Balancer** | Routes requests to the least busy healthy backend, ejects a backend that fails, and retries the request on another one. |
| **Read Replica** | A read-only copy of the Database for spreading reads. Writes sent to it fail. |

## Repository structure

- `src/app/core/` contains board rules, simulation, storage, tutorial, and challenge logic.
- `src/app/features/` contains the routed screens and game UI.
- `docs/` contains architecture, gameplay, design, operating, and agent handoff documentation.

See the [project documentation index](docs/README.md) for the source of truth on architecture, simulation, challenge calibration, UI layout, and deployment.

## Tech stack

- Angular 21 with Signals, standalone components, and the new control flow syntax
- TailwindCSS v4
- SVG connections, packets, and animations
- Bun, Biome, and Vitest

## Running locally

```sh
bun install
bun start
```

The dev server runs at `http://localhost:4200`.

```sh
bun run build
bun run check
bun run test
```

The production site is [tiny-stacks.dawichi.dev](https://tiny-stacks.dawichi.dev). See
[Development and Deployment](docs/operations/deployment.md) for CI, deployment, and recovery details.

## License

[MIT](LICENSE)
