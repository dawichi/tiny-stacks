import { DecimalPipe } from '@angular/common';
import { Component, computed, effect, inject, OnDestroy, OnInit, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ArrowLeft, LucideAngularModule, RotateCcw } from 'lucide-angular';
import type { Board, Connection } from '../../core/game/game-state.service';
import { createConnectionId, createServiceId, GameStateService } from '../../core/game/game-state.service';
import { ServiceType } from '../../core/game/service-types.config';
import { RequestMethod, type TrafficPattern, WRITE_METHODS } from '../../core/game/sim-types';
import { DEFAULT_TRAFFIC, SIM_SPEEDS, TickEngineService } from '../../core/game/tick-engine.service';
import { BOARD_QUERY_PARAM, decodeBoard, encodeBoard } from '../../core/sharing/board-link';
import { SANDBOX_STATE_VERSION, StorageKeys, StorageService } from '../../core/storage/storage.service';
import { sanitizeSandboxState } from '../../core/storage/storage-schema';
import { GameBoardComponent } from '../board/game-board.component';
import { ServiceInspectorComponent } from '../inspector/service-inspector.component';
import { ServicePaletteComponent } from '../palette/service-palette.component';
import { ScreenGuardComponent } from '../screen-guard/screen-guard.component';
import { ShareLinkButtonComponent } from '../sharing/share-link-button.component';

@Component({
    selector: 'app-sandbox-page',
    standalone: true,
    imports: [
        DecimalPipe,
        RouterLink,
        LucideAngularModule,
        GameBoardComponent,
        ServiceInspectorComponent,
        ServicePaletteComponent,
        ScreenGuardComponent,
        ShareLinkButtonComponent,
    ],
    template: `
    <main class="min-h-screen bg-gradient-to-br from-slate-50 to-slate-200 p-8">
      <header class="max-w-5xl mx-auto mb-6 flex items-center gap-4">
        <a routerLink="/" class="text-slate-600 hover:text-slate-700 transition-colors" aria-label="Back to home">
          <lucide-icon [img]="ArrowLeftIcon" [size]="20" />
        </a>
        <div class="flex-1">
          <h1 class="text-3xl font-bold text-slate-800">tiny-stacks</h1>
          <p class="text-slate-600">Sandbox</p>
        </div>
        <app-share-link-button [path]="['/sandbox']" [code]="shareCode()" />
        <button
          class="flex items-center gap-2 rounded-lg bg-white/70 px-3 py-2 text-xs font-semibold text-slate-600 shadow-sm hover:bg-white"
          (click)="resetToExample()"
        >
          <lucide-icon [img]="ResetIcon" [size]="14" />
          Reset to example
        </button>
        <button
          class="rounded-lg bg-white/70 px-3 py-2 text-xs font-semibold text-slate-600 shadow-sm hover:bg-white"
          aria-label="Change simulation speed"
          (click)="cycleSpeed()"
        >
          {{ speed() }}×
        </button>
      </header>

      <!-- Centred in the space right of the fixed panels, so they never cover the board at any window height -->
      <div class="flex justify-center-safe pl-56">
        <app-game-board />
      </div>

      <app-service-palette />
      <app-service-inspector />
      <app-screen-guard />

      <aside class="fixed left-6 top-28 z-40 w-56 rounded-xl border border-white/50 bg-white/75 p-3 shadow-lg backdrop-blur-md">
        @if (viewingShared()) {
          <section class="mb-3 rounded-lg border border-blue-200 bg-blue-50/80 p-2.5" aria-labelledby="shared-board-title">
            <h2 id="shared-board-title" class="text-xs font-semibold text-blue-900">Shared board</h2>
            <p class="mb-2 text-[11px] leading-snug text-blue-900">
              Someone shared this board. Your own sandbox is safe until you keep this one.
            </p>
            <div class="flex gap-1.5">
              <button
                type="button"
                class="flex-1 rounded-md bg-blue-700 px-2 py-1.5 text-[11px] font-semibold text-white hover:bg-blue-800"
                (click)="keepShared()"
              >
                Keep it
              </button>
              <button
                type="button"
                class="flex-1 rounded-md bg-white px-2 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                (click)="restoreOwnBoard()"
              >
                My board
              </button>
            </div>
          </section>
        }
        @if (brokenLink()) {
          <p class="mb-3 rounded-lg border border-rose-200 bg-rose-50 p-2 text-[11px] leading-snug text-rose-800" role="status">
            That share link is broken, so your own board is shown.
          </p>
        }
        <h2 class="mb-2 text-[10px] font-semibold uppercase tracking-wider text-slate-600">Live system</h2>
        <div class="grid grid-cols-2 gap-x-3 gap-y-2">
          <div>
            <div class="text-sm font-semibold text-slate-700">{{ metrics().throughput | number: '1.0-1' }}/s</div>
            <div class="text-[9px] text-slate-600">Throughput</div>
          </div>
          <div>
            <div class="text-sm font-semibold text-slate-700">{{ metrics().errorRate | number: '1.0-1' }}%</div>
            <div class="text-[9px] text-slate-600">Errors</div>
          </div>
          <div>
            <div class="text-sm font-semibold text-slate-700">{{ metrics().avgLatency | number: '1.0-0' }} ms</div>
            <div class="text-[9px] text-slate-600">Average latency</div>
          </div>
          <div>
            <div class="text-sm font-semibold text-slate-700">{{ metrics().p95Latency | number: '1.0-0' }} ms</div>
            <div class="text-[9px] text-slate-600">P95 latency</div>
          </div>
          <div>
            <div class="text-sm font-semibold text-slate-700">&#36;{{ metrics().costPerSecond | number: '1.0-0' }}/s</div>
            <div class="text-[9px] text-slate-600">Current cost</div>
          </div>
          <div>
            <div class="text-sm font-semibold text-slate-700">{{ metrics().asyncPending }}</div>
            <div class="text-[9px] text-slate-600">Queued messages</div>
          </div>
        </div>
      </aside>
    </main>
  `,
})
export class SandboxPageComponent implements OnInit, OnDestroy {
    private readonly simulation = inject(TickEngineService);
    private readonly gameState = inject(GameStateService);
    private readonly storage = inject(StorageService);
    private readonly route = inject(ActivatedRoute);
    private readonly router = inject(Router);
    private readonly persistenceReady = signal(false);
    /** A board opened from a share link: shown, but not saved over the player's sandbox unless kept */
    protected readonly viewingShared = signal(false);
    protected readonly brokenLink = signal(false);
    protected readonly shareCode = computed(() => {
        const services = this.gameState.services();
        const originRps: Record<string, number> = {};
        for (const service of services) {
            if (service.type === ServiceType.ORIGIN) {
                originRps[service.id] = this.simulation.trafficFor(service.id).requestsPerSecond;
            }
        }
        return encodeBoard({ services, connections: this.gameState.connections() }, originRps);
    });

    protected readonly ArrowLeftIcon = ArrowLeft;
    protected readonly ResetIcon = RotateCcw;
    protected readonly metrics = this.simulation.metrics;
    protected readonly speed = this.simulation.speed;

    constructor() {
        effect(() => {
            if (this.persistenceReady()) this.persistBoard();
        });
    }

    ngOnInit(): void {
        this.simulation.stop();
        this.simulation.sandboxMode.set(true);
        this.gameState.autoscaleAvailable.set(true);

        const code = this.route.snapshot.queryParamMap.get(BOARD_QUERY_PARAM);
        if (code !== null) {
            this.router.navigate([], {
                relativeTo: this.route,
                queryParams: { [BOARD_QUERY_PARAM]: null },
                replaceUrl: true,
            });
            const shared = decodeBoard(code);
            if (shared && shared.board.services.length > 0) {
                this.gameState.loadBoard(shared.board);
                this.restoreTraffic(shared.board, shared.originRps);
                this.viewingShared.set(true);
                this.simulation.start();
                return;
            }
            this.brokenLink.set(true);
        }
        this.loadOwnBoard();
        this.simulation.start();
    }

    ngOnDestroy(): void {
        if (!this.viewingShared()) this.persistBoard();
        this.persistenceReady.set(false);
        this.simulation.sandboxMode.set(false);
        this.gameState.autoscaleAvailable.set(false);
        this.simulation.stop();
    }

    /** Save the shared board as the player's sandbox */
    protected keepShared(): void {
        this.viewingShared.set(false);
        this.persistenceReady.set(true);
    }

    /** Drop the shared board and go back to the player's saved sandbox */
    protected restoreOwnBoard(): void {
        this.viewingShared.set(false);
        this.simulation.stop();
        this.loadOwnBoard();
        this.simulation.start();
    }

    protected resetToExample(): void {
        this.viewingShared.set(false);
        this.persistenceReady.set(true);
        const board = this.createExampleBoard();
        this.gameState.loadBoard(board);
        this.restoreTraffic(board, {});
        this.simulation.stop();
        this.simulation.start();
    }

    protected cycleSpeed(): void {
        const index = SIM_SPEEDS.indexOf(this.speed());
        const next = SIM_SPEEDS[(index + 1) % SIM_SPEEDS.length];
        if (next !== undefined) this.simulation.speed.set(next);
    }

    private loadOwnBoard(): void {
        const saved = sanitizeSandboxState(this.storage.getItem(StorageKeys.GAME_STATE));
        const board = saved ?? this.createExampleBoard();
        this.gameState.loadBoard(board);
        this.restoreTraffic(board, saved?.originRps ?? {});
        this.persistenceReady.set(true);
    }

    private restoreTraffic(board: Board, savedRates: Record<string, number>): void {
        const overrides = new Map<string, TrafficPattern>();
        for (const service of board.services) {
            if (service.type !== ServiceType.ORIGIN) continue;
            const requestsPerSecond = savedRates[service.id] ?? DEFAULT_TRAFFIC.requestsPerSecond;
            overrides.set(service.id, { ...DEFAULT_TRAFFIC, requestsPerSecond });
        }
        this.simulation.trafficOverrides.set(overrides);
    }

    private persistBoard(): void {
        const services = this.gameState.services();
        const originRps: Record<string, number> = {};
        for (const service of services) {
            if (service.type === ServiceType.ORIGIN) {
                originRps[service.id] = this.simulation.trafficFor(service.id).requestsPerSecond;
            }
        }
        this.storage.setItem(StorageKeys.GAME_STATE, {
            version: SANDBOX_STATE_VERSION,
            services,
            connections: this.gameState.connections(),
            originRps,
        });
    }

    private createExampleBoard(): Board {
        const origin = { id: createServiceId(), type: ServiceType.ORIGIN, gridX: 2, gridY: 6 };
        const gateway = { id: createServiceId(), type: ServiceType.API_GATEWAY, gridX: 5, gridY: 6 };
        const rest = { id: createServiceId(), type: ServiceType.REST_SERVICE, gridX: 9, gridY: 6 };
        const cache = { id: createServiceId(), type: ServiceType.CACHE, gridX: 12, gridY: 5 };
        const database = { id: createServiceId(), type: ServiceType.DATABASE, gridX: 16, gridY: 5 };
        const connect = (
            sourceId: string,
            sourcePort: number,
            targetId: string,
            targetPort: number,
            methods?: RequestMethod[],
        ): Connection => ({
            id: createConnectionId(),
            source: { serviceId: sourceId, portIndex: sourcePort },
            target: { serviceId: targetId, portIndex: targetPort },
            ...(methods ? { filter: { methods, weight: 100 } } : {}),
        });

        return {
            services: [origin, gateway, rest, cache, database],
            connections: [
                connect(origin.id, 0, gateway.id, 0),
                connect(gateway.id, 1, rest.id, 0),
                connect(rest.id, 1, cache.id, 0, [RequestMethod.GET]),
                connect(cache.id, 1, database.id, 0),
                connect(rest.id, 1, database.id, 0, [...WRITE_METHODS]),
            ],
        };
    }
}
