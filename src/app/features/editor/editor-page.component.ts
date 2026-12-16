import { Component, computed, effect, inject, OnDestroy, OnInit, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ArrowLeft, FlaskConical, LucideAngularModule } from 'lucide-angular';
import {
    CUSTOM_LEVEL_ID,
    type CustomLevel,
    type CustomRules,
    type CustomTraffic,
    DESCRIPTION_MAX_LENGTH,
    decodeLevel,
    defaultCustomLevel,
    encodeLevel,
    FIRST_FREE_COLUMN,
    inPaletteOrder,
    LEVEL_PROBLEM_MESSAGES,
    LEVEL_QUERY_PARAM,
    levelProblems,
    MAX_PALETTE_SIZE,
    NAME_MAX_LENGTH,
    ORIGIN_SPOT,
    outageCandidates,
    PLACEABLE_TYPES,
    serviceLabel,
    TRAFFIC_LIMITS,
    trafficProfile,
} from '../../core/challenges/custom-level';
import { PRODUCT_KEYS, type ProductKeys, profileTraffic } from '../../core/challenges/traffic-profile';
import { GameStateService } from '../../core/game/game-state.service';
import { getServiceConfig, ServiceType } from '../../core/game/service-types.config';
import { TickEngineService } from '../../core/game/tick-engine.service';
import { StorageKeys, StorageService } from '../../core/storage/storage.service';
import { GameBoardComponent } from '../board/game-board.component';
import { ServiceInspectorComponent } from '../inspector/service-inspector.component';
import { ServicePaletteComponent } from '../palette/service-palette.component';
import { ScreenGuardComponent } from '../screen-guard/screen-guard.component';

type EditorTab = 'board' | 'rules';

const PRODUCT_LABELS: Record<ProductKeys, string> = {
    40: 'A handful (about 40): a small Cache holds them',
    200: 'A couple of hundred: a medium Cache holds them',
    1000: 'About a thousand: only a large Cache holds them',
};

/**
 * The level editor: draw the starting board, set the traffic and rules, then test the level in the
 * challenge page. The test run sets the SLO and budget and gives the link to share.
 * The draft is saved locally as you go.
 */
@Component({
    selector: 'app-editor-page',
    standalone: true,
    imports: [
        RouterLink,
        LucideAngularModule,
        GameBoardComponent,
        ServicePaletteComponent,
        ServiceInspectorComponent,
        ScreenGuardComponent,
    ],
    template: `
    <main class="min-h-screen bg-gradient-to-br from-slate-50 to-slate-200 p-8">
      <header class="max-w-5xl mx-auto mb-6 flex items-center gap-4">
        <a routerLink="/challenges" class="text-slate-600 hover:text-slate-700 transition-colors" aria-label="Back to challenges">
          <lucide-icon [img]="ArrowLeftIcon" [size]="20" />
        </a>
        <div class="flex-1">
          <h1 class="text-3xl font-bold text-slate-800">Level editor</h1>
          <p class="text-slate-600">Draw a system, set its traffic, solve it, and share the link.</p>
        </div>
        <nav class="flex rounded-lg bg-white/70 p-1 shadow-sm" aria-label="Editor steps">
          <button
            type="button"
            class="rounded-md px-3 py-1.5 text-xs font-semibold"
            [class]="tab() === 'board' ? 'bg-blue-700 text-white' : 'text-slate-600 hover:bg-white'"
            [attr.aria-current]="tab() === 'board' ? 'step' : null"
            (click)="tab.set('board')"
          >
            1. Starting board
          </button>
          <button
            type="button"
            class="rounded-md px-3 py-1.5 text-xs font-semibold"
            [class]="tab() === 'rules' ? 'bg-blue-700 text-white' : 'text-slate-600 hover:bg-white'"
            [attr.aria-current]="tab() === 'rules' ? 'step' : null"
            (click)="tab.set('rules')"
          >
            2. Traffic and rules
          </button>
        </nav>
        <button
          type="button"
          class="flex items-center gap-2 rounded-lg bg-blue-700 px-3 py-2 text-xs font-semibold text-white shadow-sm hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-50"
          [disabled]="problems().length > 0"
          [attr.title]="problems().length > 0 ? 'Fix the problems listed first' : null"
          (click)="testLevel()"
        >
          <lucide-icon [img]="TestIcon" [size]="14" aria-hidden="true" />
          3. Test your level
        </button>
      </header>

      @if (tab() === 'board') {
        <!-- The editor palette lists every service, so it is taller than a level's: the board sits right of both panels -->
        <div class="flex justify-center pl-48">
          <app-game-board [availableResources]="boardResources" />
        </div>
        <app-service-palette [availableResources]="boardResources" />
        <app-service-inspector />

        <aside class="fixed left-6 top-28 z-40 w-56 rounded-xl border border-white/50 bg-white/75 p-3 shadow-lg backdrop-blur-md" aria-labelledby="board-help-title">
          <h2 id="board-help-title" class="mb-1 text-xs font-semibold text-slate-800">Starting board</h2>
          <p class="text-[11px] leading-snug text-slate-600">
            Players start here, with every service locked in place. Keep the first {{ firstFreeColumn }} columns clear for the level panels.
          </p>
          @if (problems()[0]; as first) {
            <p class="mt-2 rounded-md border border-rose-200 bg-rose-50 p-1.5 text-[11px] leading-snug text-rose-800">
              {{ problemText(first) }}
              @if (problems().length > 1) {
                <span>(+{{ problems().length - 1 }} more)</span>
              }
            </p>
          }
        </aside>
      } @else {
        <form class="mx-auto flex max-w-3xl flex-col gap-5 rounded-2xl border border-white/60 bg-white/80 p-6 shadow-lg" (submit)="$event.preventDefault()">
          <fieldset class="grid grid-cols-1 gap-3">
            <legend class="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-600">Level</legend>
            <label class="flex flex-col gap-1 text-sm text-slate-700">
              Name
              <input
                class="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                [maxLength]="nameMax"
                [value]="name()"
                (input)="name.set(textOf($event))"
              />
            </label>
            <label class="flex flex-col gap-1 text-sm text-slate-700">
              Briefing (optional)
              <textarea
                class="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                rows="2"
                [maxLength]="descriptionMax"
                [value]="description()"
                (input)="description.set(textOf($event))"
              ></textarea>
              <span class="text-[11px] text-slate-600">The traffic is described for players automatically.</span>
            </label>
          </fieldset>

          <fieldset class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <legend class="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-600">Traffic</legend>
            <label class="flex flex-col gap-1 text-sm text-slate-700">
              <span>Peak: <strong>{{ traffic().peak }} requests per second</strong></span>
              <input type="range" [min]="limits.peak.min" [max]="limits.peak.max" [step]="limits.peak.step" [value]="traffic().peak" (input)="setTraffic('peak', $event)" />
            </label>
            <label class="flex flex-col gap-1 text-sm text-slate-700">
              <span>Reads: <strong>{{ traffic().readPercent }}%</strong> of real requests</span>
              <input type="range" [min]="limits.readPercent.min" [max]="limits.readPercent.max" [step]="limits.readPercent.step" [value]="traffic().readPercent" (input)="setTraffic('readPercent', $event)" />
            </label>
            <label class="flex flex-col gap-1 text-sm text-slate-700">
              <span>Payments: <strong>{{ traffic().paymentPercent }}%</strong> of writes need a confirmed answer</span>
              <input type="range" [min]="limits.paymentPercent.min" [max]="limits.paymentPercent.max" [step]="limits.paymentPercent.step" [value]="traffic().paymentPercent" (input)="setTraffic('paymentPercent', $event)" />
            </label>
            <label class="flex flex-col gap-1 text-sm text-slate-700">
              <span>Scrapers: <strong>{{ traffic().botPercent }}%</strong> of the traffic</span>
              <input type="range" [min]="limits.botPercent.min" [max]="limits.botPercent.max" [step]="limits.botPercent.step" [value]="traffic().botPercent" (input)="setTraffic('botPercent', $event)" />
            </label>
            <label class="flex flex-col gap-1 text-sm text-slate-700">
              Popular products
              <select class="rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm" (change)="setProductKeys($event)">
                @for (keys of productKeys; track keys) {
                  <option [value]="keys" [selected]="traffic().productKeys === keys">{{ productLabel(keys) }}</option>
                }
              </select>
            </label>
            <label class="flex flex-col gap-1 text-sm text-slate-700">
              Crash during the peak
              <select class="rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm" (change)="setOutage($event)">
                <option value="" [selected]="outageServiceId() === null">Nothing crashes</option>
                @for (service of crashable(); track service.id) {
                  <option [value]="service.id" [selected]="outageServiceId() === service.id">{{ label(service) }}</option>
                }
              </select>
            </label>
          </fieldset>

          <fieldset>
            <legend class="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-600">Players can place</legend>
            <p class="mb-2 text-[11px] text-slate-600">As many as they like of each, up to {{ maxPalette }} kinds.</p>
            <div class="grid grid-cols-2 gap-2 sm:grid-cols-4">
              @for (type of placeable; track type) {
                <label class="flex items-center gap-2 text-sm text-slate-700">
                  <input type="checkbox" [checked]="palette().includes(type)" (change)="togglePalette(type, $event)" />
                  {{ typeName(type) }}
                </label>
              }
            </div>
          </fieldset>

          <fieldset class="flex flex-col gap-2">
            <legend class="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-600">Rules</legend>
            <label class="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" [checked]="rules().noLostWrites" (change)="setRule('noLostWrites', $event)" />
              Required: no acknowledged write is lost
            </label>
            <label class="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" [checked]="rules().gatewayEntry" (change)="setRule('gatewayEntry', $event)" />
              Required: all traffic enters via the Gateway
            </label>
            <label class="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" [checked]="rules().autoscale" (change)="setRule('autoscale', $event)" />
              REST Services can autoscale
            </label>
          </fieldset>

          <div class="flex items-center justify-between gap-3 border-t border-slate-200 pt-4">
            @if (confirmingReset()) {
              <p class="flex items-center gap-2 text-xs text-slate-700">
                Discard this level and start over?
                <button type="button" class="rounded-md bg-rose-700 px-2 py-1 font-semibold text-white hover:bg-rose-800" (click)="startOver()">Discard</button>
                <button type="button" class="rounded-md bg-slate-100 px-2 py-1 font-semibold text-slate-700 hover:bg-slate-200" (click)="confirmingReset.set(false)">Keep it</button>
              </p>
            } @else {
              <button type="button" class="text-xs font-semibold text-slate-600 hover:text-slate-800" (click)="confirmingReset.set(true)">Start over</button>
            }
          </div>
        </form>
      }

      @if (tab() === 'rules' && problems().length > 0) {
        <section class="mx-auto mt-4 max-w-3xl rounded-xl border border-rose-200 bg-rose-50 p-4" aria-labelledby="problems-title">
          <h2 id="problems-title" class="mb-1 text-xs font-semibold text-rose-900">Before you can test</h2>
          <ul class="list-disc pl-5 text-xs text-rose-800">
            @for (problem of problems(); track problem) {
              <li>{{ problemText(problem) }}</li>
            }
          </ul>
        </section>
      }
      <span class="sr-only" role="status">{{ problems().length > 0 ? problems().length + ' problems before you can test' : 'Ready to test' }}</span>
      <app-screen-guard />
    </main>
  `,
})
export class EditorPageComponent implements OnInit, OnDestroy {
    private readonly gameState = inject(GameStateService);
    private readonly tickEngine = inject(TickEngineService);
    private readonly storage = inject(StorageService);
    private readonly router = inject(Router);
    private readonly ready = signal(false);

    protected readonly ArrowLeftIcon = ArrowLeft;
    protected readonly TestIcon = FlaskConical;
    protected readonly limits = TRAFFIC_LIMITS;
    protected readonly nameMax = NAME_MAX_LENGTH;
    protected readonly descriptionMax = DESCRIPTION_MAX_LENGTH;
    protected readonly maxPalette = MAX_PALETTE_SIZE;
    protected readonly firstFreeColumn = FIRST_FREE_COLUMN;
    protected readonly placeable = PLACEABLE_TYPES;
    protected readonly productKeys = PRODUCT_KEYS;
    /** The starting board may use any service but the Origin, which every level places for you */
    protected readonly boardResources = PLACEABLE_TYPES.map((type) => ({ type, count: Number.POSITIVE_INFINITY }));

    protected readonly tab = signal<EditorTab>('board');
    protected readonly confirmingReset = signal(false);
    protected readonly name = signal('');
    protected readonly description = signal('');
    protected readonly traffic = signal<CustomTraffic>(defaultCustomLevel().traffic);
    protected readonly outageServiceId = signal<string | null>(null);
    protected readonly palette = signal<ServiceType[]>([]);
    protected readonly rules = signal<CustomRules>(defaultCustomLevel().rules);

    protected readonly draft = computed<CustomLevel>(() => ({
        name: this.name().trim(),
        description: this.description().trim(),
        board: { services: this.gameState.services(), connections: this.gameState.connections() },
        traffic: this.traffic(),
        outageServiceId: this.outageServiceId(),
        palette: this.palette(),
        rules: this.rules(),
    }));
    protected readonly problems = computed(() => levelProblems(this.draft()));
    protected readonly crashable = computed(() => outageCandidates(this.draft().board));

    constructor() {
        effect(() => {
            const draft = this.draft();
            if (this.ready()) this.storage.setItem(StorageKeys.EDITOR_DRAFT, encodeLevel(draft));
        });
        effect(() => this.gameState.autoscaleAvailable.set(this.rules().autoscale));
        // The Origin shows the level's off-peak rate, as players see it while they build
        effect(() => {
            const origin = this.gameState.services().find((s) => s.type === ServiceType.ORIGIN);
            const { pattern } = profileTraffic(trafficProfile(this.traffic()), 0);
            this.tickEngine.trafficOverrides.set(origin ? new Map([[origin.id, pattern]]) : new Map());
        });
        // A crashing service that was removed from the board no longer crashes
        effect(() => {
            const id = this.outageServiceId();
            if (id !== null && !this.crashable().some((s) => s.id === id)) this.outageServiceId.set(null);
        });
    }

    ngOnInit(): void {
        this.tickEngine.stop();
        const saved = decodeLevel(this.storage.getItem(StorageKeys.EDITOR_DRAFT), { draft: true });
        this.load(saved && hasOriginInPlace(saved) ? saved : defaultCustomLevel());
    }

    ngOnDestroy(): void {
        this.ready.set(false);
        this.gameState.autoscaleAvailable.set(false);
        this.tickEngine.trafficOverrides.set(new Map());
        this.gameState.reset();
    }

    protected testLevel(): void {
        if (this.problems().length > 0) return;
        this.router.navigate(['/challenges', CUSTOM_LEVEL_ID], {
            queryParams: { [LEVEL_QUERY_PARAM]: encodeLevel(this.draft()) },
        });
    }

    protected startOver(): void {
        this.confirmingReset.set(false);
        this.load(defaultCustomLevel());
        this.tab.set('board');
    }

    protected setTraffic(key: Exclude<keyof CustomTraffic, 'productKeys'>, event: Event): void {
        const value = (event.target as HTMLInputElement).valueAsNumber;
        if (Number.isFinite(value)) this.traffic.update((t) => ({ ...t, [key]: value }));
    }

    protected setProductKeys(event: Event): void {
        const value = Number((event.target as HTMLSelectElement).value);
        const keys = PRODUCT_KEYS.find((k) => k === value);
        if (keys) this.traffic.update((t) => ({ ...t, productKeys: keys }));
    }

    protected setOutage(event: Event): void {
        const value = (event.target as HTMLSelectElement).value;
        this.outageServiceId.set(value === '' ? null : value);
    }

    protected togglePalette(type: ServiceType, event: Event): void {
        const checked = (event.target as HTMLInputElement).checked;
        this.palette.update((list) => inPaletteOrder(checked ? [...list, type] : list.filter((t) => t !== type)));
    }

    protected setRule(rule: keyof CustomRules, event: Event): void {
        const checked = (event.target as HTMLInputElement).checked;
        this.rules.update((r) => ({ ...r, [rule]: checked }));
    }

    protected textOf(event: Event): string {
        return (event.target as HTMLInputElement | HTMLTextAreaElement).value;
    }

    protected problemText(problem: keyof typeof LEVEL_PROBLEM_MESSAGES): string {
        return LEVEL_PROBLEM_MESSAGES[problem];
    }

    protected productLabel(keys: ProductKeys): string {
        return PRODUCT_LABELS[keys];
    }

    protected typeName(type: ServiceType): string {
        return getServiceConfig(type).name;
    }

    protected label(service: Parameters<typeof serviceLabel>[0]): string {
        return serviceLabel(service);
    }

    private load(level: CustomLevel): void {
        this.ready.set(false);
        this.name.set(level.name);
        this.description.set(level.description);
        this.traffic.set(level.traffic);
        this.palette.set(level.palette);
        this.rules.set(level.rules);
        const origin = level.board.services.find((s) => s.type === ServiceType.ORIGIN);
        this.gameState.loadBoard(level.board, origin ? [origin.id] : []);
        this.gameState.editable.set(true);
        this.outageServiceId.set(level.outageServiceId);
        this.ready.set(true);
    }
}

/** A saved draft is only reused if its Origin is where every level needs it */
function hasOriginInPlace(level: CustomLevel): boolean {
    return level.board.services.some(
        (s) => s.type === ServiceType.ORIGIN && s.gridX === ORIGIN_SPOT.gridX && s.gridY === ORIGIN_SPOT.gridY,
    );
}
