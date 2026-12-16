import { TestBed } from '@angular/core/testing';
import { TICK_MS, TickEngineService } from '../game/tick-engine.service';
import { CHALLENGE_PROGRESS_VERSION, StorageKeys } from '../storage/storage.service';
import { SLO_VALUES } from './challenge.model';
import { ChallengeService } from './challenge.service';
import { deployLevel } from './challenge-fixtures';
import {
    DAILY_EPOCH,
    DAILY_HISTORY,
    dailyDateOf,
    dailyId,
    dailyLabel,
    dailyReference,
    generateDaily,
    todayLocal,
} from './daily';

function datesFrom(start: string, count: number): string[] {
    const first = new Date(`${start}T12:00:00Z`).getTime();
    return Array.from({ length: count }, (_, i) => new Date(first + i * 86_400_000).toISOString().slice(0, 10));
}

describe('daily deploy generator', () => {
    it('gives every player the same level for a date, and a different one the next day', () => {
        const today = generateDaily('2026-12-16');
        expect(JSON.parse(JSON.stringify(today))).toEqual(JSON.parse(JSON.stringify(generateDaily('2026-12-16'))));
        expect(generateDaily('2026-12-17').briefing).not.toBe(today.briefing);
        expect(today.id).toBe('daily-2026-12-16');
    });

    it('is fair every day: the reference earns three stars and the starting board does not', () => {
        for (const date of datesFrom(DAILY_EPOCH, 30)) {
            const def = generateDaily(date);
            const reference = deployLevel(def, dailyReference(date));
            const start = deployLevel(def);
            expect({ date, reference: reference.stars, start: start.stars <= 1 }).toEqual({
                date,
                reference: 3,
                start: true,
            });
            expect(SLO_VALUES).toContain(def.sloP95Ms);
            expect(reference.summary.cost).toBeLessThanOrEqual(def.budget * 0.9);
        }
    });

    it('only accepts real dates from the first daily up to today', () => {
        expect(dailyDateOf('daily-2026-12-16', '2026-12-16')).toBe('2026-12-16');
        expect(dailyDateOf(`daily-${DAILY_EPOCH}`, '2026-12-16')).toBe(DAILY_EPOCH);
        expect(dailyDateOf('daily-2026-12-17', '2026-12-16')).toBeNull();
        expect(dailyDateOf('daily-2026-11-30', '2026-12-16')).toBeNull();
        expect(dailyDateOf('daily-2026-02-30', '2027-01-01')).toBeNull();
        expect(dailyDateOf('daily-2026-12-1', '2026-12-16')).toBeNull();
        expect(dailyDateOf('hot-reads', '2026-12-16')).toBeNull();
    });

    it('formats dates for the player', () => {
        expect(todayLocal(new Date(2026, 11, 6))).toBe('2026-12-06');
        expect(dailyLabel('2026-12-16')).toBe('Wednesday, December 16');
    });
});

describe('daily deploy in the app', () => {
    let challenges: ChallengeService;

    function boot(levels: Record<string, unknown>): void {
        localStorage.setItem(
            StorageKeys.CHALLENGE_PROGRESS,
            JSON.stringify({ version: CHALLENGE_PROGRESS_VERSION, levels }),
        );
        TestBed.configureTestingModule({});
        challenges = TestBed.inject(ChallengeService);
    }

    afterEach(() => {
        challenges.unloadChallenge();
        TestBed.resetTestingModule();
        localStorage.clear();
    });

    it('unlocks with a star on Launch Day, and never for a future date', () => {
        const today = dailyId(todayLocal());
        boot({});
        expect(challenges.isUnlocked(today)).toBe(false);
        TestBed.resetTestingModule();
        boot({ 'launch-day': { starsEarned: 1 } });
        expect(challenges.isUnlocked(today)).toBe(true);
        expect(challenges.getDefinition(today)?.name).toBe('Daily deploy');
        expect(challenges.getDefinition(dailyId('2999-01-01'))).toBeUndefined();
    });

    it('keeps only the newest daily results', () => {
        const old = Object.fromEntries(
            datesFrom(DAILY_EPOCH, DAILY_HISTORY + 5).map((date) => [dailyId(date), { starsEarned: 1 }]),
        );
        boot({ 'launch-day': { starsEarned: 1 }, ...old });
        const id = dailyId(DAILY_EPOCH);
        expect(challenges.loadChallenge(id)).toBe(true);
        challenges.deploy();
        const engine = TestBed.inject(TickEngineService);
        for (let i = 0; i < 60 * 120 && challenges.phase() === 'deploying'; i++) engine.tickOnce(TICK_MS);
        const kept = Object.keys(challenges.progress()).filter((key) => key.startsWith('daily-'));
        expect(kept).toHaveLength(DAILY_HISTORY);
        expect(kept).not.toContain(id);
        expect(challenges.progress()['launch-day']?.starsEarned).toBe(1);
    });
});
