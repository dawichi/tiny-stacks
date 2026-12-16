import { Component, DestroyRef, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { Check, Link, LucideAngularModule } from 'lucide-angular';
import { BOARD_QUERY_PARAM } from '../../core/sharing/board-link';

/**
 * Copies a link that opens `path` with a packed board (or another packed code, see `param`). When the clipboard is not available,
 * it shows the link in a selected text field so the player can copy it by hand.
 */
@Component({
    selector: 'app-share-link-button',
    standalone: true,
    imports: [LucideAngularModule],
    template: `
    <button type="button" [class]="buttonClass()" [attr.aria-label]="status() === 'copied' ? null : ariaLabel()" (click)="copy()">
      <lucide-icon [img]="status() === 'copied' ? CheckIcon : LinkIcon" [size]="14" aria-hidden="true" />
      {{ status() === 'copied' ? 'Link copied' : label() }}
    </button>
    @if (status() === 'manual') {
      <label class="mt-1.5 block text-[10px] text-slate-600">
        Copy this link:
        <input
          #manualField
          readonly
          class="mt-0.5 w-full rounded border border-slate-300 bg-white px-1.5 py-1 font-mono text-[10px] text-slate-700"
          [value]="url()"
          (focus)="manualField.select()"
        />
      </label>
    }
    <span class="sr-only" aria-live="polite">{{ status() === 'copied' ? 'Share link copied to the clipboard' : '' }}</span>
  `,
})
export class ShareLinkButtonComponent {
    private readonly router = inject(Router);
    private readonly manualField = viewChild<ElementRef<HTMLInputElement>>('manualField');

    /** Route the link opens, e.g. ['/sandbox'] */
    readonly path = input.required<string[]>();
    /** Packed board (see `encodeBoard`), or the code `param` names */
    readonly code = input.required<string>();
    /** Query parameter that carries the code */
    readonly param = input(BOARD_QUERY_PARAM);
    /** Other query parameters the link needs, e.g. the custom level a board belongs to */
    readonly extraParams = input<Record<string, string>>({});
    readonly label = input('Copy share link');
    /** Accessible name when the visible label is short; it must contain the label */
    readonly ariaLabel = input<string | null>(null);
    readonly buttonClass = input(
        'flex items-center justify-center gap-1.5 rounded-lg bg-white/70 px-3 py-2 text-xs font-semibold text-slate-600 shadow-sm hover:bg-white',
    );

    protected readonly LinkIcon = Link;
    protected readonly CheckIcon = Check;
    protected readonly status = signal<'idle' | 'copied' | 'manual'>('idle');
    protected readonly url = signal('');

    private resetTimer: ReturnType<typeof setTimeout> | undefined;

    constructor() {
        inject(DestroyRef).onDestroy(() => clearTimeout(this.resetTimer));
    }

    protected async copy(): Promise<void> {
        const tree = this.router.createUrlTree(this.path(), {
            queryParams: { ...this.extraParams(), [this.param()]: this.code() },
        });
        const url = `${location.origin}${this.router.serializeUrl(tree)}`;
        this.url.set(url);
        clearTimeout(this.resetTimer);
        try {
            await navigator.clipboard.writeText(url);
            this.status.set('copied');
            this.resetTimer = setTimeout(() => this.status.set('idle'), 2500);
        } catch {
            this.status.set('manual');
            queueMicrotask(() => this.manualField()?.nativeElement.focus());
        }
    }
}
