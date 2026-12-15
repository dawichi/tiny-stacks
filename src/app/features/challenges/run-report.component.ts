import { DecimalPipe } from '@angular/common';
import { Component, computed, input, signal } from '@angular/core';
import { CircleCheck, CircleX, LucideAngularModule, TriangleAlert } from 'lucide-angular';
import type { RunFinding } from '../../core/challenges/run-diagnosis';
import type { RunTimelinePoint } from '../../core/game/sim-types';

/** Chart geometry (SVG user units; the dialog shows it at about 1:1) */
const WIDTH = 480;
const LEFT = 34;
const RIGHT = 6;
const PLOT_W = WIDTH - LEFT - RIGHT;
const BAR_H = 64;
const LINE_H = 56;
const GAP = 2;

interface PhaseBand {
    x: number;
    width: number;
    label: string;
    shaded: boolean;
}

/**
 * Post-deploy report: what went wrong and what to try next, plus the run as a per-second timeline.
 * Two charts on one time axis (never two scales on one chart): requests answered and failed, then P95 against the SLO.
 */
@Component({
    selector: 'app-run-report',
    standalone: true,
    imports: [DecimalPipe, LucideAngularModule],
    template: `
    @if (findings().length > 0) {
      <h3 class="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-600">Diagnosis</h3>
      <ul class="mb-4 flex flex-col gap-2" aria-label="Diagnosis">
        @for (finding of findings(); track finding.title) {
          <li class="flex gap-2 rounded-lg border p-2.5" [class]="toneClass(finding)">
            <lucide-icon [img]="toneIcon(finding)" [size]="14" class="mt-0.5 shrink-0" aria-hidden="true" />
            <div class="min-w-0">
              <p class="text-xs font-semibold text-slate-800">
                <span class="sr-only">{{ toneLabel(finding) }}: </span>{{ finding.title }}
              </p>
              <p class="text-[11px] leading-snug text-slate-600">{{ finding.detail }}</p>
            </div>
          </li>
        }
      </ul>
    }

    @if (timeline().length > 0) {
      <h3 class="mb-1 text-xs font-semibold uppercase tracking-wider text-slate-600">Timeline</h3>
      <div class="mb-1 flex items-center gap-3 text-[10px] text-slate-600" aria-hidden="true">
        <span class="flex items-center gap-1"><span class="inline-block h-2 w-2 rounded-sm bg-[#3b82f6]"></span>Answered</span>
        <span class="flex items-center gap-1"><span class="inline-block h-2 w-2 rounded-sm bg-[#e11d48]"></span>Failed</span>
        <span class="flex items-center gap-1"><span class="inline-block h-0 w-3 border-t-2 border-dashed border-slate-500"></span>SLO</span>
      </div>
      <div class="relative mb-4" (mouseleave)="hover.set(null)">
        <svg
          class="block w-full"
          [attr.viewBox]="'0 0 ' + width + ' ' + totalHeight"
          role="img"
          [attr.aria-label]="chartLabel()"
          (mousemove)="onHover($event)"
        >
          <!-- Phases -->
          @for (band of phases(); track band.x) {
            @if (band.shaded) {
              <rect [attr.x]="band.x" y="12" [attr.width]="band.width" [attr.height]="totalHeight - 24" class="fill-slate-100" />
            }
            <text [attr.x]="band.x + 3" y="9" class="fill-slate-500 text-[9px]">{{ band.label }}</text>
          }

          <!-- Requests per second -->
          <text x="0" [attr.y]="barTop + 8" class="fill-slate-500 text-[9px]">{{ maxCount() }}/s</text>
          <line [attr.x1]="left" [attr.x2]="width - right" [attr.y1]="barTop + barHeight" [attr.y2]="barTop + barHeight" class="stroke-slate-300" />
          @for (bar of bars(); track $index) {
            @if (bar.okHeight > 0) {
              <rect [attr.x]="bar.x" [attr.y]="bar.okY" [attr.width]="bar.width" [attr.height]="bar.okHeight" rx="1" fill="#3b82f6" />
            }
            @if (bar.failHeight > 0) {
              <rect [attr.x]="bar.x" [attr.y]="bar.failY" [attr.width]="bar.width" [attr.height]="bar.failHeight" rx="1" fill="#e11d48" />
            }
          }

          <!-- P95 latency -->
          <text x="0" [attr.y]="lineTop + 8" class="fill-slate-500 text-[9px]">{{ maxLatency() / 1000 | number: '1.0-1' }}s</text>
          <line [attr.x1]="left" [attr.x2]="width - right" [attr.y1]="lineTop + lineHeight" [attr.y2]="lineTop + lineHeight" class="stroke-slate-300" />
          <line
            [attr.x1]="left"
            [attr.x2]="width - right"
            [attr.y1]="sloY()"
            [attr.y2]="sloY()"
            class="stroke-slate-500"
            stroke-width="1"
            stroke-dasharray="4 3"
          />
          <text [attr.x]="width - right" [attr.y]="sloY() - 3" text-anchor="end" class="fill-slate-600 text-[9px]">SLO {{ slo() }} ms</text>
          <polyline [attr.points]="latencyPoints()" fill="none" stroke="#3b82f6" stroke-width="2" stroke-linejoin="round" />

          <!-- Time axis -->
          @for (tick of ticks(); track tick.x) {
            <text [attr.x]="tick.x" [attr.y]="totalHeight - 2" text-anchor="middle" class="fill-slate-500 text-[9px]">{{ tick.label }}</text>
          }

          @if (hoverBar(); as h) {
            <line [attr.x1]="h.center" [attr.x2]="h.center" y1="12" [attr.y2]="totalHeight - 12" class="stroke-slate-400" stroke-width="1" />
          }
        </svg>
        @if (hoverPoint(); as p) {
          <div
            class="pointer-events-none absolute top-0 z-10 rounded-md bg-slate-800 px-2 py-1 text-[10px] leading-snug text-white shadow"
            [style.left.%]="tooltipLeft()"
            [style.transform]="tooltipShift()"
          >
            <div class="font-semibold">{{ p.atMs / 1000 }}s · {{ p.phase }}</div>
            <div>{{ p.completed }} answered, {{ p.failed }} failed</div>
            <div>P95 {{ p.p95Latency > 0 ? (p.p95Latency | number: '1.0-0') + ' ms' : 'n/a' }}</div>
          </div>
        }
      </div>

      <table class="sr-only">
        <caption>Deploy timeline, one row per second</caption>
        <thead>
          <tr><th scope="col">Second</th><th scope="col">Phase</th><th scope="col">Answered</th><th scope="col">Failed</th><th scope="col">P95 (ms)</th></tr>
        </thead>
        <tbody>
          @for (p of timeline(); track p.atMs) {
            <tr><td>{{ p.atMs / 1000 }}</td><td>{{ p.phase }}</td><td>{{ p.completed }}</td><td>{{ p.failed }}</td><td>{{ p.p95Latency | number: '1.0-0' }}</td></tr>
          }
        </tbody>
      </table>
    }
  `,
})
export class RunReportComponent {
    readonly timeline = input.required<RunTimelinePoint[]>();
    readonly findings = input.required<RunFinding[]>();
    readonly slo = input.required<number>();

    protected readonly width = WIDTH;
    protected readonly left = LEFT;
    protected readonly right = RIGHT;
    protected readonly barTop = 14;
    protected readonly barHeight = BAR_H;
    protected readonly lineTop = 14 + BAR_H + 10;
    protected readonly lineHeight = LINE_H;
    protected readonly totalHeight = 14 + BAR_H + 10 + LINE_H + 14;

    protected readonly hover = signal<number | null>(null);

    private readonly step = computed(() => PLOT_W / Math.max(1, this.timeline().length));
    protected readonly maxCount = computed(() => Math.max(1, ...this.timeline().map((p) => p.completed + p.failed)));
    /** Latency scale: room for the SLO line even when every second stayed well under it */
    protected readonly maxLatency = computed(() =>
        Math.max(this.slo() * 1.25, ...this.timeline().map((p) => p.p95Latency)),
    );

    protected readonly bars = computed(() => {
        const step = this.step();
        const scale = BAR_H / this.maxCount();
        const bottom = this.barTop + BAR_H;
        return this.timeline().map((p, i) => {
            const okHeight = p.completed * scale;
            const failHeight = p.failed * scale;
            // A 2px surface gap between the stacked segments when both exist
            const gap = okHeight > 0 && failHeight > 0 ? GAP : 0;
            return {
                x: LEFT + i * step + GAP / 2,
                width: Math.max(1, step - GAP),
                okY: bottom - okHeight,
                okHeight,
                failY: bottom - okHeight - failHeight - gap,
                failHeight,
            };
        });
    });

    protected readonly latencyPoints = computed(() => {
        const step = this.step();
        const max = this.maxLatency();
        const bottom = this.lineTop + LINE_H;
        return this.timeline()
            .map((p, i) => ({ p, i }))
            .filter(({ p }) => p.p95Latency > 0)
            .map(({ p, i }) => `${LEFT + (i + 0.5) * step},${bottom - (p.p95Latency / max) * LINE_H}`)
            .join(' ');
    });

    protected readonly sloY = computed(() => this.lineTop + LINE_H - (this.slo() / this.maxLatency()) * LINE_H);

    protected readonly phases = computed<PhaseBand[]>(() => {
        const step = this.step();
        const bands: PhaseBand[] = [];
        this.timeline().forEach((p, i) => {
            const last = bands.at(-1);
            if (last && last.label === p.phase) last.width += step;
            else bands.push({ x: LEFT + i * step, width: step, label: p.phase, shaded: bands.length % 2 === 1 });
        });
        // Labels need room: drop the text of bands too narrow for it
        return bands.map((b) => ({ ...b, label: b.width >= b.label.length * 5 + 6 ? b.label : '' }));
    });

    protected readonly ticks = computed(() => {
        const step = this.step();
        const seconds = this.timeline().length;
        const every = seconds > 30 ? 10 : 5;
        const ticks: { x: number; label: string }[] = [];
        for (let s = 0; s <= seconds; s += every) ticks.push({ x: LEFT + s * step, label: `${s}s` });
        return ticks;
    });

    protected readonly hoverPoint = computed(() => {
        const index = this.hover();
        return index === null ? null : (this.timeline()[index] ?? null);
    });
    protected readonly hoverBar = computed(() => {
        const index = this.hover();
        return index === null ? null : { center: LEFT + (index + 0.5) * this.step() };
    });
    protected readonly tooltipLeft = computed(() => {
        const bar = this.hoverBar();
        return bar ? (bar.center / WIDTH) * 100 : 0;
    });
    protected readonly tooltipShift = computed(() => {
        const left = this.tooltipLeft();
        return left > 70 ? 'translateX(calc(-100% - 8px))' : 'translateX(8px)';
    });

    protected readonly chartLabel = computed(() => {
        const timeline = this.timeline();
        const failed = timeline.reduce((sum, p) => sum + p.failed, 0);
        const over = timeline.filter((p) => p.p95Latency >= this.slo()).length;
        return `Deploy timeline over ${timeline.length} seconds: ${failed} failed requests, P95 over the SLO in ${over} of them. A table with every second follows.`;
    });

    protected onHover(event: MouseEvent): void {
        const svg = event.currentTarget as SVGSVGElement;
        const rect = svg.getBoundingClientRect();
        if (rect.width === 0) return;
        const x = ((event.clientX - rect.left) / rect.width) * WIDTH;
        const index = Math.floor((x - LEFT) / this.step());
        this.hover.set(index >= 0 && index < this.timeline().length ? index : null);
    }

    protected toneClass(finding: RunFinding): string {
        switch (finding.tone) {
            case 'problem':
                return 'border-rose-200 bg-rose-50/70 text-rose-700';
            case 'warning':
                return 'border-amber-200 bg-amber-50/70 text-amber-700';
            case 'good':
                return 'border-emerald-200 bg-emerald-50/70 text-emerald-700';
        }
    }

    protected toneIcon(finding: RunFinding) {
        switch (finding.tone) {
            case 'problem':
                return CircleX;
            case 'warning':
                return TriangleAlert;
            case 'good':
                return CircleCheck;
        }
    }

    protected toneLabel(finding: RunFinding): string {
        switch (finding.tone) {
            case 'problem':
                return 'Problem';
            case 'warning':
                return 'Warning';
            case 'good':
                return 'Good';
        }
    }
}
