import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ArrowLeft, Lock, LucideAngularModule, Star } from 'lucide-angular';
import { ChallengeService } from '../../core/challenges/challenge.service';
import { CHAPTERS } from '../../core/challenges/challenge-definitions';
import { dailyId, dailyLabel, todayLocal } from '../../core/challenges/daily';

@Component({
    selector: 'app-challenges-page',
    standalone: true,
    imports: [RouterLink, LucideAngularModule],
    template: `
    <main class="min-h-screen bg-gradient-to-br from-slate-50 to-slate-200 p-8">
      <header class="max-w-4xl mx-auto mb-8 flex items-center gap-4">
        <a routerLink="/" class="text-slate-600 hover:text-slate-700 transition-colors" aria-label="Back to home">
          <lucide-icon [img]="ArrowLeftIcon" [size]="20" />
        </a>
        <div>
          <h1 class="text-3xl font-bold text-slate-800">Challenges</h1>
          <p class="text-slate-600">Thirteen architecture puzzles and a new one every day. Meet the SLO, then do it within budget.</p>
        </div>
      </header>

      <div class="max-w-4xl mx-auto flex flex-col gap-8">
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-6">
        <section aria-labelledby="daily-heading">
          <h2 id="daily-heading" class="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-600">Daily deploy</h2>
          <div class="grid grid-cols-1">
            @if (daily().unlocked) {
              <a [routerLink]="['/challenges', daily().id]" class="challenge-card unlocked">
                <div class="flex items-center justify-between mb-3">
                  <span class="text-sm font-medium text-slate-700">{{ daily().label }}</span>
                  <div class="flex gap-0.5">
                    @for (i of [0, 1, 2]; track i) {
                      <lucide-icon
                        [img]="StarIcon"
                        [size]="14"
                        [class]="i < daily().starsEarned ? 'star-filled text-amber-400' : 'text-slate-300'"
                        aria-hidden="true"
                      />
                    }
                    <span class="sr-only">{{ daily().starsEarned }} of 3 stars earned</span>
                  </div>
                </div>
                <p class="text-sm text-slate-600">A new system to scale every day, the same for everyone. Share your board when you beat it.</p>
              </a>
            } @else {
              <div class="challenge-card locked">
                <div class="flex items-center justify-between mb-3">
                  <span class="text-sm font-medium text-slate-700">{{ daily().label }}</span>
                  <lucide-icon [img]="LockIcon" [size]="16" class="text-slate-500" aria-hidden="true" />
                  <span class="sr-only">Locked: earn a star on Launch Day</span>
                </div>
                <p class="text-sm text-slate-600">A new generated level every day. Earn a star on Launch Day to unlock it.</p>
              </div>
            }
          </div>
        </section>

        <section aria-labelledby="editor-heading">
          <h2 id="editor-heading" class="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-600">Your own level</h2>
          <a routerLink="/editor" class="challenge-card unlocked">
            <div class="flex items-center justify-between mb-3">
              <span class="text-sm font-medium text-slate-700">Level editor</span>
            </div>
            <p class="text-sm text-slate-600">Draw a system, set its traffic, solve it, and share the link with a friend.</p>
          </a>
        </section>
        </div>

        @for (chapter of chapters(); track chapter.number) {
          <section [attr.aria-labelledby]="'chapter-' + chapter.number">
            <h2 [id]="'chapter-' + chapter.number" class="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-600">
              Chapter {{ chapter.number }} · {{ chapter.name }}
            </h2>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-6">
              @for (level of chapter.levels; track level.id) {
                @if (level.unlocked) {
                  <a [routerLink]="['/challenges', level.id]" class="challenge-card unlocked">
                    <div class="flex items-center justify-between mb-3">
                      <span class="text-sm font-medium text-slate-700">{{ level.name }}</span>
                      <div class="flex gap-0.5">
                        @for (i of [0, 1, 2]; track i) {
                          <lucide-icon
                            [img]="StarIcon"
                            [size]="14"
                            [class]="i < level.starsEarned ? 'star-filled text-amber-400' : 'text-slate-300'"
                            aria-hidden="true"
                          />
                        }
                        <span class="sr-only">{{ level.starsEarned }} of 3 stars earned</span>
                      </div>
                    </div>
                    <p class="text-sm text-slate-600">{{ level.description }}</p>
                    <p class="mt-3 text-[11px] text-slate-600">
                      SLO {{ level.slo }} ms · Budget \${{ level.budget }}
                      @if (level.bestCost !== undefined) {
                        · Best \${{ level.bestCost }}
                      }
                    </p>
                  </a>
                } @else {
                  <div class="challenge-card locked">
                    <div class="flex items-center justify-between mb-3">
                      <span class="text-sm font-medium text-slate-700">{{ level.name }}</span>
                      <lucide-icon [img]="LockIcon" [size]="16" class="text-slate-500" aria-hidden="true" />
                      <span class="sr-only">Locked: earn a star on the previous level</span>
                    </div>
                    <p class="text-sm text-slate-600">{{ level.description }}</p>
                  </div>
                }
              }
            </div>
          </section>
        }
      </div>
    </main>
  `,
    styles: [
        `
    .challenge-card {
      display: block;
      padding: 1.5rem;
      border-radius: 1rem;
      background: rgba(255, 255, 255, 0.6);
      backdrop-filter: blur(12px);
      border: 1px solid rgba(255, 255, 255, 0.8);
      box-shadow: 0 4px 24px rgba(0, 0, 0, 0.06);
      transition: transform 200ms ease, box-shadow 200ms ease;
      text-decoration: none;
    }
    .challenge-card.unlocked {
      cursor: pointer;
    }
    .challenge-card.unlocked:hover {
      transform: translateY(-2px);
      box-shadow: 0 8px 32px rgba(0, 0, 0, 0.1);
    }
    .challenge-card.locked {
      cursor: not-allowed;
    }
  `,
    ],
})
export class ChallengesPageComponent {
    // ── Injected Services ──────────────────────────────────────────────
    private readonly challengeService = inject(ChallengeService);

    // ── Icon references ────────────────────────────────────────────────
    protected readonly ArrowLeftIcon = ArrowLeft;
    protected readonly LockIcon = Lock;
    protected readonly StarIcon = Star;

    // ── Computed ────────────────────────────────────────────────────────
    protected readonly daily = computed(() => {
        const date = todayLocal();
        const id = dailyId(date);
        return {
            id,
            label: dailyLabel(date),
            unlocked: this.challengeService.isUnlocked(id),
            starsEarned: this.challengeService.progress()[id]?.starsEarned ?? 0,
        };
    });
    protected readonly chapters = computed(() => {
        const defs = this.challengeService.getDefinitions();
        const progress = this.challengeService.progress();

        return CHAPTERS.map((chapter) => ({
            ...chapter,
            levels: defs
                .filter((def) => def.chapter === chapter.number)
                .map((def) => {
                    const entry = progress[def.id];
                    return {
                        id: def.id,
                        name: def.name,
                        description: def.description,
                        slo: def.sloP95Ms,
                        budget: def.budget,
                        unlocked: this.challengeService.isUnlocked(def.id),
                        starsEarned: entry?.starsEarned ?? 0,
                        bestCost: entry?.bestCost === undefined ? undefined : Math.round(entry.bestCost),
                    };
                }),
        })).filter((chapter) => chapter.levels.length > 0);
    });
}
