import { GridStack, GridStackNode } from 'gridstack';
import { BlockInstance } from '../types';
import { Scheduler } from '../utils/Scheduler';
import { Phase } from './phase';

/**
 * Marker attribute for the in-block element whose offsetHeight should drive
 * GridStack row count. Blocks that opt into auto-height set this on a single
 * descendant; AutoHeightManager queries by this attribute. Exporting the
 * constant prevents a typo on either side from silently disabling auto-height
 * (the querySelector would just return null and the manager would no-op).
 */
export const AUTO_HEIGHT_ATTR = 'data-auto-height-content';

/**
 * The subset of GridLayout state that AutoHeightManager needs. GridLayout holds the
 * real state and the helper borrows it via this narrow view — this keeps the helper
 * testable in isolation and prevents it from reaching into unrelated grid internals.
 */
export interface AutoHeightHost {
  readonly scheduler: Scheduler;
  readonly phase: Phase;
  readonly gridStack: GridStack | null;
  readonly effectiveColumns: number;
  repackGridNodes(): void;
  persistLayoutDebounced(): void;
}

/**
 * Coalesces simultaneous "block X needs to grow to fit its content" requests into a
 * single rAF-scheduled batch, then measures the natural content height of every
 * requested block and updates the GridStack row count.
 *
 * GridStack's built-in resizeToContent() measures the `.homepage-block-wrapper` which
 * stretches to 100% of the cell — so it never grows. We look for a block-provided
 * `[data-auto-height-content]` child (height:auto) and use its offsetHeight instead.
 */
export class AutoHeightManager {
  private pending = new Map<string, { gsEl: HTMLElement; instance: BlockInstance }>();

  /**
   * `host` is kept as a live reference — AutoHeightManager re-reads `phase`, `gridStack`
   * and `effectiveColumns` every time the rAF fires so it sees current state, not the
   * values at construction time.
   */
  constructor(private host: AutoHeightHost) {}

  /** Clear any queued measurements without scheduling a run. Called from teardown. */
  clearPending(): void {
    this.pending.clear();
  }

  /** Queue a block for measurement in the next animation frame. */
  request(gsEl: HTMLElement, instance: BlockInstance): void {
    this.pending.set(instance.id, { gsEl, instance });
    this.host.scheduler.raf('autoHeight', () => this.runBatch());
  }

  private runBatch(): void {
    const { phase, gridStack, effectiveColumns } = this.host;
    if (phase === Phase.Destroyed || !gridStack) return;

    // Single-column flex mode: CSS height:auto handles all sizing. GridStack row
    // calculations (80px cells) are meaningless here and cause infinite resize
    // oscillation as content reflows.
    if (effectiveColumns === 1) {
      this.pending.clear();
      return;
    }

    const batch = Array.from(this.pending.values());
    this.pending.clear();

    const cards = [];
    for (const { gsEl, instance } of batch) {
      if (!gsEl.isConnected) continue;
      const wrapper = gsEl.querySelector<HTMLElement>('.homepage-block-wrapper');
      if (wrapper?.classList.contains('block-collapsed')) continue;
      const content = gsEl.querySelector<HTMLElement>(`[${AUTO_HEIGHT_ATTR}]`);
      const header = gsEl.querySelector<HTMLElement>('.block-header-zone');
      if (!content || !header) continue;
      const body = gsEl.querySelector<HTMLElement>('.block-content');
      cards.push({ gsEl, instance, wrapper, content, header, body });
    }
    if (!cards.length) return;

    // Measure all cards at their natural height before any GridStack writes.
    const changes = [];
    for (const { body } of cards) body?.classList.add('hp-no-transition', 'hp-auto-rows');
    try {
      for (const { gsEl, instance, wrapper, content, header } of cards) {
        const contentH = content.offsetHeight;
        if (contentH <= 0) continue;
        const rows = this.rowsFor(gridStack, wrapper, contentH, header.offsetHeight);
        const node = (gsEl as HTMLElement & { gridstackNode?: GridStackNode }).gridstackNode;
        if (rows !== (node?.h ?? instance.h)) changes.push({ gsEl, rows });
      }
    } finally {
      for (const { body } of cards) body?.classList.remove('hp-auto-rows');
      // One shared reflow commits the restored rows before transitions resume.
      void gridStack.el.offsetHeight;
      for (const { body } of cards) body?.classList.remove('hp-no-transition');
    }
    if (!changes.length) return;
    gridStack.batchUpdate();
    try {
      for (const { gsEl, rows } of changes) gridStack.update(gsEl, { h: rows });
      this.host.repackGridNodes();
    } finally {
      gridStack.batchUpdate(false);
    }
    this.host.persistLayoutDebounced();
  }

  private rowsFor(gridStack: GridStack, wrapper: HTMLElement | null, contentH: number, headerH: number): number {
    const wrapperStyle = wrapper?.win.getComputedStyle(wrapper);
    const pad = wrapperStyle
      ? (parseFloat(wrapperStyle.paddingTop) || 0) + (parseFloat(wrapperStyle.paddingBottom) || 0)
      : 24;
    const gap = wrapperStyle ? parseFloat(wrapperStyle.gap) || 0 : 0;
    // Count gaps: header-zone + optional divider + block-content = 2-3 children
    const divider = wrapper?.querySelector('.block-header-divider');
    const gapCount = divider ? 2 : 1;
    const margin = typeof gridStack.opts.margin === 'number' ? gridStack.opts.margin : 8;
    // 4px safety buffer absorbs sub-pixel rounding and late-reflow growth so
    // `.block-content > *` (overflow: hidden) never crops the last row by a
    // hair -- seen with the button-grid's 5th implicit row.
    const SAFETY_BUFFER = 4;
    const totalH = headerH + pad + contentH + (gap * gapCount) + margin * 2 + SAFETY_BUFFER;
    const cell = gridStack.getCellHeight();
    return Math.max(1, Math.ceil(totalH / cell));
  }
}
