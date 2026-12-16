import { DecimalPipe } from '@angular/common';
import { Component, computed, DestroyRef, ElementRef, effect, inject, OnInit, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { ArrowLeft, Check, Clock, LucideAngularModule, Play, RotateCcw, Star, X } from 'lucide-angular';
import type { RunMetric } from '../../core/challenges/challenge.model';
import { ChallengeService } from '../../core/challenges/challenge.service';
import { SLO_ERROR_RATE, starTiers, WORKS_ERROR_RATE } from '../../core/challenges/challenge-conditions';
import { CHAPTERS, CONCEPT_LABELS } from '../../core/challenges/challenge-definitions';
import {
    CALIBRATION_PROBLEM_MESSAGES,
    CUSTOM_LEVEL_ID,
    calibrateLevel,
    customDefinition,
    decodeLevel,
    encodeLevel,
    LEVEL_QUERY_PARAM,
} from '../../core/challenges/custom-level';
import { dailyDateOf, dailyLabel } from '../../core/challenges/daily';
import { diagnoseRun } from '../../core/challenges/run-diagnosis';
import { FIT_PROBLEM_MESSAGES } from '../../core/challenges/shared-board';
import { GameStateService } from '../../core/game/game-state.service';
import { autoscales, DB_OPERATION_COST, serviceCostPerSecond } from '../../core/game/service-types.config';
import { SIM_SPEEDS, TickEngineService } from '../../core/game/tick-engine.service';
import { BOARD_QUERY_PARAM, encodeBoard } from '../../core/sharing/board-link';
import { GameBoardComponent } from '../board/game-board.component';
import { ServiceInspectorComponent } from '../inspector/service-inspector.component';
import { ServicePaletteComponent } from '../palette/service-palette.component';
import { ScreenGuardComponent } from '../screen-guard/screen-guard.component';
import { ShareLinkButtonComponent } from '../sharing/share-link-button.component';
import { RunReportComponent } from './run-report.component';

@Component({
    selector: 'app-challenge-page',
    standalone: true,
    imports: [
        DecimalPipe,
        LucideAngularModule,
        GameBoardComponent,
        ServicePaletteComponent,
        ServiceInspectorComponent,
        ScreenGuardComponent,
        RunReportComponent,
        ShareLinkButtonComponent,
    ],
    templateUrl: './challenge-page.component.html',
    styles: [
        `
    :host { display: block; }
    @keyframes panel-in {
      from { opacity: 0; transform: translateY(8px); }
      to { opacity: 1; transform: translateY(0); }
    }
    .panel-in { animation: panel-in 200ms ease-out; }
  `,
    ],
})
export class ChallengePageComponent implements OnInit {
    private readonly route = inject(ActivatedRoute);
    private readonly router = inject(Router);
    private readonly destroyRef = inject(DestroyRef);
    private readonly challengeService = inject(ChallengeService);
    private readonly tickEngine = inject(TickEngineService);
    protected readonly gameState = inject(GameStateService);
    private readonly gameBoard = viewChild(GameBoardComponent);
    private readonly briefingPrimaryAction = viewChild<ElementRef<HTMLButtonElement>>('briefingPrimaryAction');
    private readonly resultsPrimaryAction = viewChild<ElementRef<HTMLButtonElement>>('resultsPrimaryAction');

    protected readonly ArrowLeftIcon = ArrowLeft;
    protected readonly PlayIcon = Play;
    protected readonly RetryIcon = RotateCcw;
    protected readonly StarIcon = Star;
    protected readonly CheckIcon = Check;
    protected readonly XIcon = X;
    protected readonly ClockIcon = Clock;
    protected readonly dbOperationCost = DB_OPERATION_COST;

    protected readonly challenge = this.challengeService.activeChallenge;
    protected readonly phase = this.challengeService.phase;
    protected readonly lastResult = this.challengeService.lastResult;
    protected readonly results = computed(() => (this.phase() === 'results' ? this.lastResult() : null));
    protected readonly lastReport = this.challengeService.lastReport;
    protected readonly diagnosis = computed(() => {
        const challenge = this.scoringLevel();
        const result = this.lastResult();
        const report = this.lastReport();
        if (!challenge || !result || !report) return [];
        const board = { services: this.gameState.services(), connections: this.gameState.connections() };
        return diagnoseRun(challenge, board, result, report);
    });
    protected readonly run = this.tickEngine.run;
    protected readonly metrics = this.tickEngine.metrics;
    protected readonly speed = this.tickEngine.speed;
    protected readonly showBriefing = signal(true);
    /** Outcome of the last board loaded from a link or the personal best, shown to the player */
    protected readonly boardNotice = signal<{ tone: 'info' | 'problem'; text: string } | null>(null);
    protected readonly shareCode = computed(() =>
        encodeBoard({ services: this.gameState.services(), connections: this.gameState.connections() }),
    );
    protected readonly sharePath = computed(() => ['/challenges', this.challenge()?.id ?? '']);
    protected readonly levelParam = LEVEL_QUERY_PARAM;
    /** A level from the editor: no progress, no personal best, no chapter */
    protected readonly isCustom = computed(() => this.challenge()?.id === CUSTOM_LEVEL_ID);
    /** The creator solving their own draft: the run sets the SLO and budget instead of earning stars */
    protected readonly isTestRun = computed(() => this.isCustom() && !this.challengeService.customLevel()?.calibration);
    /** A shared board of a custom level must also carry the level */
    protected readonly boardShareParams = computed((): Record<string, string> => {
        const custom = this.isCustom() ? this.challengeService.customLevel() : null;
        return custom ? { [LEVEL_QUERY_PARAM]: encodeLevel(custom) } : {};
    });
    /** After a test run: the level's SLO, budget, and link, or why the run cannot set them */
    protected readonly calibration = computed(() => {
        const level = this.challengeService.customLevel();
        const result = this.results();
        if (!this.isTestRun() || !level || !result) return null;
        const calibration = calibrateLevel(level, result);
        if (!calibration.ok) return { ok: false as const, text: CALIBRATION_PROBLEM_MESSAGES[calibration.problem] };
        return {
            ok: true as const,
            def: customDefinition(calibration.level),
            slo: calibration.slo,
            budget: calibration.budget,
            startingStars: calibration.startingStars,
            code: encodeLevel(calibration.level),
        };
    });
    /** The level a run is judged against: after a test run that calibrates, the level as it will be shared */
    protected readonly scoringLevel = computed(() => {
        const calibration = this.calibration();
        return calibration?.ok ? calibration.def : this.challenge();
    });
    /** A test run that could not set an SLO and budget has none to compare against */
    protected readonly hasTargets = computed(() => !this.isTestRun() || this.calibration()?.ok === true);
    protected readonly backLabel = computed(() => (this.isTestRun() ? 'Back to the editor' : 'Back to challenges'));
    protected readonly personalBest = computed(() => {
        const challenge = this.challenge();
        const entry = challenge ? this.challengeService.progress()[challenge.id] : undefined;
        if (!entry?.bestBoard || entry.bestCost === undefined || entry.bestP95 === undefined) return null;
        return { stars: entry.starsEarned, cost: entry.bestCost, p95: entry.bestP95, code: entry.bestBoard };
    });

    protected readonly allowedResources = this.challengeService.availableResources;
    protected readonly liveRequirements = this.challengeService.liveRequirements;
    protected readonly starStatus = computed(() => {
        const challenge = this.challenge();
        if (!challenge) return [false, false, false] as const;
        const earned = this.challengeService.progress()[challenge.id]?.starsEarned ?? 0;
        return [earned >= 1, earned >= 2, earned >= 3] as const;
    });
    protected readonly bestStarsLabel = computed(
        () => `${this.starStatus().filter((earned) => earned).length} of 3 best stars earned`,
    );
    protected readonly starDetails = computed(() => {
        const challenge = this.challenge();
        const result = this.lastResult();
        if (!challenge) return [];
        const rules = [
            `< ${WORKS_ERROR_RATE}% errors`,
            `< ${SLO_ERROR_RATE}%, P95 < ${challenge.sloP95Ms} ms`,
            `≤ $${challenge.budget}`,
        ];
        return starTiers(challenge.sloP95Ms, challenge.budget).map((tier, index) => ({
            label: tier.label,
            description: tier.description,
            rule: rules[index] ?? '',
            earned: result?.tiers[index]?.earned ?? this.starStatus()[index] ?? false,
        }));
    });
    protected readonly hasNextLevel = computed(() => {
        const current = this.challenge();
        const definitions = this.challengeService.getDefinitions();
        const index = current ? definitions.findIndex((d) => d.id === current.id) : -1;
        return index >= 0 && index < definitions.length - 1;
    });
    protected readonly nextLevelUnlocked = computed(() => {
        const current = this.challenge();
        const definitions = this.challengeService.getDefinitions();
        if (!current) return false;
        const next = definitions[definitions.findIndex((d) => d.id === current.id) + 1];
        this.challengeService.progress();
        return next !== undefined && this.challengeService.isUnlocked(next.id);
    });
    /** "Chapter 3 · Writes", or the date of a daily deploy */
    protected readonly chapterLine = computed(() => {
        const challenge = this.challenge();
        if (!challenge) return '';
        if (this.isCustom()) return this.isTestRun() ? 'Custom level · Test run' : 'Custom level';
        const date = dailyDateOf(challenge.id);
        if (date) return `Daily deploy · ${dailyLabel(date)}`;
        const name = CHAPTERS.find((c) => c.number === challenge.chapter)?.name ?? '';
        return `Chapter ${challenge.chapter} · ${name}`;
    });
    protected readonly newConcept = computed(() => {
        const concept = this.challenge()?.teaches[0];
        return concept ? CONCEPT_LABELS[concept] : null;
    });
    /** Requirements with their live status: board-shape ones are checked as you build, metric ones on deploy */
    protected readonly requirementRows = computed(() => {
        const challenge = this.challenge();
        if (!challenge) return [];
        const live = new Map(this.challengeService.liveRequirements().map((r) => [r.label, r.passed]));
        return challenge.requirements.map((req) => ({
            label: req.label,
            status: req.kind === 'metric' ? 'deploy' : live.get(req.label) ? 'pass' : 'fail',
        }));
    });
    /** An autoscaled service costs more than the estimate counts: one instance each */
    protected readonly hasAutoscaling = computed(() =>
        this.gameState.services().some((s) => autoscales(s.type, s.settings)),
    );
    /** Running cost of the services on the board over the scripted run (Database operations come on top) */
    protected readonly infrastructureEstimate = computed(() => {
        const challenge = this.challenge();
        if (!challenge) return 0;
        const durationMs = Math.max(
            0,
            ...challenge.traffic.map((t) => (t.pattern.phases ?? []).reduce((sum, p) => sum + p.durationMs, 0)),
        );
        const perSecond = this.gameState
            .services()
            .reduce((sum, svc) => sum + serviceCostPerSecond(svc.type, svc.settings), 0);
        return (perSecond * durationMs) / 1000;
    });
    protected readonly resultStats = computed(() => {
        const result = this.lastResult();
        const challenge = this.scoringLevel();
        const targets = this.hasTargets();
        if (!result || !challenge) return [];
        const s = result.summary;
        const neutral = 'text-slate-700';
        const tone = (ok: boolean) => (ok ? 'text-emerald-700' : 'text-rose-700');
        const cost = this.formatMetric('cost', s.cost);
        const stats = [
            { label: 'Completed', value: `${s.completed}`, tone: neutral },
            { label: 'Error rate', value: this.formatMetric('errorRate', s.errorRate), tone: tone(s.errorRate < 1) },
            {
                label: 'P95 latency',
                value: this.formatMetric('p95Latency', s.p95Latency),
                tone: targets ? tone(s.p95Latency < challenge.sloP95Ms) : neutral,
            },
            {
                label: 'Deploy cost',
                value: targets ? `${cost} / $${challenge.budget}` : cost,
                tone: targets ? tone(s.cost <= challenge.budget) : neutral,
            },
            { label: 'Throughput', value: this.formatMetric('throughput', s.throughput), tone: neutral },
            { label: 'DB operations', value: `${s.dbOperations}`, tone: neutral },
        ];
        if (s.writeLagP95 > 0 || s.lostWrites > 0) {
            stats.push(
                { label: 'Write lag (P95)', value: this.formatMetric('writeLagP95', s.writeLagP95), tone: neutral },
                { label: 'Lost writes', value: `${s.lostWrites}`, tone: tone(s.lostWrites === 0) },
            );
        }
        if (s.botsBlocked > 0) stats.push({ label: 'Bots blocked', value: `${s.botsBlocked}`, tone: neutral });
        return stats;
    });
    protected readonly starsEarned = computed(() => this.lastResult()?.stars ?? 0);
    protected readonly runProgress = computed(() => {
        const current = this.run();
        if (!current || current.durationMs <= 0) return 0;
        return Math.min(100, (current.elapsedMs / current.durationMs) * 100);
    });

    constructor() {
        effect(() => {
            const showBriefing = this.showBriefing();
            const showResults = this.results() !== null;
            queueMicrotask(() => {
                if (showBriefing && this.showBriefing()) this.briefingPrimaryAction()?.nativeElement.focus();
                else if (showResults && this.results()) this.resultsPrimaryAction()?.nativeElement.focus();
            });
        });
    }

    ngOnInit(): void {
        this.route.paramMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((params) => {
            const id = params.get('id');
            if (id === CUSTOM_LEVEL_ID) {
                this.challengeService.customLevel.set(
                    decodeLevel(this.route.snapshot.queryParamMap.get(LEVEL_QUERY_PARAM)),
                );
            }
            if (!id || !this.challengeService.isUnlocked(id) || !this.challengeService.loadChallenge(id)) {
                this.router.navigate(['/challenges']);
                return;
            }
            this.showBriefing.set(true);
            this.boardNotice.set(null);
            this.tickEngine.speed.set(1);

            const code = this.route.snapshot.queryParamMap.get(BOARD_QUERY_PARAM);
            if (code !== null) {
                this.router.navigate([], {
                    relativeTo: this.route,
                    queryParams: { [BOARD_QUERY_PARAM]: null },
                    replaceUrl: true,
                });
                this.applyBoardCode(
                    code,
                    false,
                    'This level opens with a shared board. Deploy it to see how it scores.',
                );
            }
        });

        this.destroyRef.onDestroy(() => this.challengeService.unloadChallenge());
    }

    protected onStart(): void {
        this.showBriefing.set(false);
        this.tickEngine.start();
        queueMicrotask(() => this.gameBoard()?.focusBoard());
    }

    protected onDeploy(): void {
        this.challengeService.deploy();
        this.tickEngine.start();
    }

    protected onKeepBuilding(): void {
        this.challengeService.keepBuilding();
        this.tickEngine.start();
        queueMicrotask(() => this.gameBoard()?.focusBoard());
    }

    protected onRetry(): void {
        const current = this.challenge();
        if (current && this.challengeService.loadChallenge(current.id)) {
            this.boardNotice.set(null);
            this.showBriefing.set(true);
        }
    }

    /** Put the personal-best board back on the level (undoable) */
    protected onLoadBest(): void {
        const best = this.personalBest();
        if (best) this.applyBoardCode(best.code, true, 'Loaded your best board. Undo brings yours back.');
    }

    private applyBoardCode(code: string, undoable: boolean, loadedText: string): void {
        const problem = this.challengeService.applyBoardCode(code, undoable);
        if (problem === null) this.boardNotice.set({ tone: 'info', text: loadedText });
        else if (problem === 'invalid') {
            this.boardNotice.set({ tone: 'problem', text: 'That board link is broken, so the level starts as usual.' });
        } else this.boardNotice.set({ tone: 'problem', text: FIT_PROBLEM_MESSAGES[problem] });
    }

    protected onNextLevel(): void {
        const definitions = this.challengeService.getDefinitions();
        const current = this.challenge();
        if (!current) return;
        const index = definitions.findIndex((d) => d.id === current.id);
        if (index >= 0 && index < definitions.length - 1) {
            const next = definitions[index + 1];
            if (next) this.router.navigate(['/challenges', next.id]);
        }
    }

    protected onBack(): void {
        this.router.navigate([this.isTestRun() ? '/editor' : '/challenges']);
    }

    protected onDialogKeydown(event: KeyboardEvent): void {
        if (event.key === 'Escape') {
            event.preventDefault();
            if (this.showBriefing()) this.onBack();
            else this.onKeepBuilding();
            return;
        }
        if (event.key !== 'Tab') return;

        const dialog = event.currentTarget as HTMLElement;
        const focusable = [
            ...dialog.querySelectorAll<HTMLElement>(
                'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
            ),
        ];
        const first = focusable[0];
        const last = focusable.at(-1);
        if (!first || !last) {
            event.preventDefault();
            dialog.focus();
        } else if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    }

    protected cycleSpeed(): void {
        const index = SIM_SPEEDS.indexOf(this.speed());
        const next = SIM_SPEEDS[(index + 1) % SIM_SPEEDS.length];
        if (next !== undefined) this.tickEngine.speed.set(next);
    }

    protected formatMetric(metric: RunMetric, value: number): string {
        switch (metric) {
            case 'errorRate':
                return `${value.toFixed(1)}%`;
            case 'avgLatency':
            case 'p95Latency':
                return `${Math.round(value)} ms`;
            case 'throughput':
                return `${value.toFixed(1)}/s`;
            case 'cost':
                return `$${value.toFixed(0)}`;
            case 'dbOperations':
                return `${Math.round(value)} ops`;
            case 'lostWrites':
                return `${Math.round(value)}`;
            case 'writeLagP95':
                return `${(value / 1000).toFixed(1)} s`;
        }
    }

    protected metricLabel(metric: RunMetric): string {
        switch (metric) {
            case 'errorRate':
                return 'Error rate';
            case 'avgLatency':
                return 'Average latency';
            case 'p95Latency':
                return 'P95 latency';
            case 'throughput':
                return 'Throughput';
            case 'cost':
                return 'Deploy cost';
            case 'dbOperations':
                return 'Database operations';
            case 'lostWrites':
                return 'Lost writes';
            case 'writeLagP95':
                return 'Write lag (P95)';
        }
    }
}
