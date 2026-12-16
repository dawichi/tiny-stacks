import { computed, Injectable, inject, signal } from '@angular/core';
import { type Board, GameStateService } from '../game/game-state.service';
import type { ServiceType } from '../game/service-types.config';
import { seedFromString } from '../game/sim-random';
import type { RunReport, SimOutage } from '../game/sim-types';
import { TickEngineService } from '../game/tick-engine.service';
import { decodeBoard, encodeBoard } from '../sharing/board-link';
import { CHALLENGE_PROGRESS_VERSION, StorageKeys, StorageService } from '../storage/storage.service';
import { sanitizeProgress } from '../storage/storage-schema';
import type {
    ChallengeDefinition,
    ChallengeProgress,
    ChallengeProgressEntry,
    DeployResult,
    RequirementResult,
} from './challenge.model';
import { CHALLENGE_DEFINITIONS } from './challenge-definitions';
import {
    buildChallengeSetup,
    isBetterRun,
    offersAutoscale,
    scoreDeploy,
    topologyRequirements,
} from './challenge-evaluation';
import { CUSTOM_LEVEL_ID, type CustomLevel, customDefinition } from './custom-level';
import { DAILY_HISTORY, DAILY_UNLOCK_LEVEL, dailyDateOf, generateDaily, isDailyId } from './daily';
import { type FitProblem, fitBoardToLevel } from './shared-board';

/** Build: the player edits the board under baseline traffic. Deploying: scripted run, board locked. */
export type ChallengePhase = 'build' | 'deploying' | 'results';

@Injectable({ providedIn: 'root' })
export class ChallengeService {
    // ── Injected Services ──────────────────────────────────────────────
    private readonly gameState = inject(GameStateService);
    private readonly tickEngine = inject(TickEngineService);
    private readonly storage = inject(StorageService);

    // ── Signals ────────────────────────────────────────────────────────
    readonly activeChallenge = signal<ChallengeDefinition | null>(null);
    readonly phase = signal<ChallengePhase>('build');
    readonly lastResult = signal<DeployResult | null>(null);
    /** Timeline and per-service details of the last deploy, for the results report */
    readonly lastReport = signal<RunReport | null>(null);
    readonly progress = signal<ChallengeProgress>(this.loadProgress());
    /** The custom level behind `/challenges/custom`, from its link. Custom levels keep no progress. */
    readonly customLevel = signal<CustomLevel | null>(null);

    /** Live status of the level's board-shape requirements. Deploy checks them again with the metric ones. */
    readonly liveRequirements = computed<RequirementResult[]>(() => {
        const challenge = this.activeChallenge();
        if (!challenge) return [];
        return topologyRequirements(challenge, {
            services: this.gameState.services(),
            connections: this.gameState.connections(),
        });
    });

    /** What the palette offers in the active level: its palette, with limits where the level sets them */
    readonly availableResources = computed<{ type: ServiceType; count: number }[] | null>(() => {
        const challenge = this.activeChallenge();
        if (!challenge) return null;
        return challenge.palette.map((type) => ({
            type,
            count: challenge.limits?.[type] ?? Number.POSITIVE_INFINITY,
        }));
    });

    // ── Private State ──────────────────────────────────────────────────
    private outages: SimOutage[] = [];
    private unsubscribeTick: (() => void) | null = null;

    // ── Public Methods ─────────────────────────────────────────────────

    getDefinitions(): ChallengeDefinition[] {
        return CHALLENGE_DEFINITIONS;
    }

    /** A campaign level, the daily deploy of a date that has come (`daily-YYYY-MM-DD`), or the custom level */
    getDefinition(id: string): ChallengeDefinition | undefined {
        if (id === CUSTOM_LEVEL_ID) {
            const custom = this.customLevel();
            return custom ? customDefinition(custom) : undefined;
        }
        const date = dailyDateOf(id);
        if (date) return generateDaily(date);
        return CHALLENGE_DEFINITIONS.find((c) => c.id === id);
    }

    /**
     * First level always unlocked, the rest need at least one star on the previous level.
     * The daily deploy opens with a star on the last core level. Custom levels are always open.
     */
    isUnlocked(id: string): boolean {
        if (id === CUSTOM_LEVEL_ID) return true;
        if (isDailyId(id)) return (this.progress()[DAILY_UNLOCK_LEVEL]?.starsEarned ?? 0) >= 1;
        const index = CHALLENGE_DEFINITIONS.findIndex((c) => c.id === id);
        if (index <= 0) return true;
        const previous = CHALLENGE_DEFINITIONS[index - 1];
        if (!previous) return true;
        const prevId = previous.id;
        return (this.progress()[prevId]?.starsEarned ?? 0) >= 1;
    }

    /** Load a challenge: set up the board (no undo history, pre-placed services locked) and its traffic */
    loadChallenge(id: string): boolean {
        const def = this.getDefinition(id);
        if (!def) return false;

        this.tickEngine.stop();
        this.detachTick();

        const setup = buildChallengeSetup(def);
        this.gameState.loadBoard(setup.board, setup.serviceIds);
        this.gameState.autoscaleAvailable.set(offersAutoscale(def));
        this.tickEngine.trafficOverrides.set(setup.traffic);
        this.tickEngine.seed(seedFromString(def.id));
        this.outages = setup.outages;

        this.activeChallenge.set(def);
        this.phase.set('build');
        this.lastResult.set(null);
        this.lastReport.set(null);
        this.unsubscribeTick = this.tickEngine.onTick(() => this.checkDeploy());
        return true;
    }

    unloadChallenge(): void {
        this.tickEngine.stop();
        this.detachTick();
        this.tickEngine.trafficOverrides.set(new Map());
        this.activeChallenge.set(null);
        this.phase.set('build');
        this.lastResult.set(null);
        this.lastReport.set(null);
        this.outages = [];
        this.customLevel.set(null);
        this.gameState.reset();
        this.gameState.autoscaleAvailable.set(false);
    }

    /** Lock the board and run the level's scripted traffic from an empty system */
    deploy(): void {
        const challenge = this.activeChallenge();
        if (!challenge || this.phase() !== 'build') return;
        this.gameState.selectService(null);
        this.gameState.selectedConnectionId.set(null);
        this.gameState.editable.set(false);
        this.tickEngine.seed(seedFromString(challenge.id));
        this.tickEngine.startRun(this.outages);
        this.lastResult.set(null);
        this.lastReport.set(null);
        this.phase.set('deploying');
    }

    /** Leave the results and go back to editing under baseline traffic */
    keepBuilding(): void {
        if (this.phase() === 'build') return;
        this.tickEngine.endRun();
        this.gameState.editable.set(true);
        this.lastResult.set(null);
        this.lastReport.set(null);
        this.phase.set('build');
    }

    /**
     * Put a packed board (from a share link or the personal best) on the active level, while building.
     * The level's pre-placed services must be in it, unmoved. Returns why it could not load, or null.
     * `undoable` records history so the player can undo back to their own board.
     */
    applyBoardCode(code: string, undoable: boolean): FitProblem | 'invalid' | null {
        const challenge = this.activeChallenge();
        if (!challenge || this.phase() !== 'build') return 'invalid';
        const decoded = decodeBoard(code);
        if (!decoded) return 'invalid';
        const locked = this.gameState.lockedServiceIds();
        const presets = this.gameState.services().filter((s) => locked.has(s.id));
        const fit = fitBoardToLevel(challenge, presets, decoded.board);
        if (!fit.ok) return fit.problem;
        if (undoable) this.gameState.replaceBoard(fit.board);
        else this.gameState.loadBoard(fit.board, locked);
        return null;
    }

    /** Packed board of the player's best run on a level, if any */
    bestBoardCode(id: string): string | null {
        return this.progress()[id]?.bestBoard ?? null;
    }

    // ── Private Methods ────────────────────────────────────────────────

    private checkDeploy(): void {
        if (this.phase() !== 'deploying') return;
        const run = this.tickEngine.run();
        const challenge = this.activeChallenge();
        if (!run?.finished || !run.summary || !challenge) return;

        const board = { services: this.gameState.services(), connections: this.gameState.connections() };
        const result = scoreDeploy(challenge, board, run.summary);
        this.lastResult.set(result);
        this.lastReport.set(run.report);
        this.phase.set('results');
        this.tickEngine.pause();
        if (challenge.id !== CUSTOM_LEVEL_ID) this.saveProgress(challenge.id, result, board);
    }

    /** Keep the best star count, and replace the personal best when this run beats it (see `isBetterRun`) */
    private saveProgress(id: string, result: DeployResult, board: Board): void {
        const current = this.progress();
        const prev = current[id];
        const { summary, stars } = result;
        const candidate = { stars, cost: summary.cost, p95: summary.p95Latency };
        const best = prev && { stars: prev.starsEarned, cost: prev.bestCost, p95: prev.bestP95 };
        const entry: ChallengeProgressEntry = isBetterRun(candidate, best)
            ? {
                  starsEarned: stars,
                  bestP95: summary.p95Latency,
                  bestErrorRate: summary.errorRate,
                  bestCost: summary.cost,
                  bestBoard: encodeBoard(board),
              }
            : { ...prev, starsEarned: Math.max(stars, prev?.starsEarned ?? 0) };
        const updated = pruneDailies({ ...current, [id]: entry });
        this.progress.set(updated);
        this.storage.setItem(StorageKeys.CHALLENGE_PROGRESS, { version: CHALLENGE_PROGRESS_VERSION, levels: updated });
    }

    private detachTick(): void {
        this.unsubscribeTick?.();
        this.unsubscribeTick = null;
    }

    private loadProgress(): ChallengeProgress {
        return sanitizeProgress(this.storage.getItem(StorageKeys.CHALLENGE_PROGRESS));
    }
}

/** Keep the newest daily results only, so progress does not grow forever */
function pruneDailies(progress: ChallengeProgress): ChallengeProgress {
    const dailies = Object.keys(progress).filter(isDailyId).sort().reverse();
    if (dailies.length <= DAILY_HISTORY) return progress;
    const kept = { ...progress };
    for (const id of dailies.slice(DAILY_HISTORY)) delete kept[id];
    return kept;
}
