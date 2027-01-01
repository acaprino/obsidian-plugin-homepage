import { GridStack } from 'gridstack';
import { BlockInstance, IHomepagePlugin, LayoutConfig, LayoutPriority } from '../types';
import { Scheduler } from '../utils/Scheduler';
import { Phase } from './phase';

/**
 * Subset of GridLayout state that LayoutPersister borrows. Mirrors the
 * AutoHeightHost / ResponsiveColumnsHost pattern: the manager re-reads these
 * fields at call time so it sees current state, not values at construction.
 */
export interface LayoutPersisterHost {
  readonly gridStack: GridStack | null;
  readonly phase: Phase;
  readonly plugin: IHomepagePlugin;
  readonly effectiveColumns: number;
  readonly canonicalColumns: number;
  /** Edit mode draws a collapsed block at its stored height (see nodeShowsStoredHeight). */
  readonly editMode: boolean;
  readonly scheduler: Scheduler;
  shouldAutoHeight(instance: BlockInstance): boolean;
  buildLayoutUpdate(blocks: BlockInstance[], extra?: { columns?: number }): LayoutConfig;
  emitLayout(layout: LayoutConfig): void;
}

/**
 * Whether the GridStack node of `b` is drawn at the block's stored `h`. A
 * collapsed block is drawn at viewModeHeight (one row, or `_expandedH` with a
 * hidden title) except in edit mode with a visible title, so outside that case
 * its node height must never be written back over `h` (R2).
 */
function nodeShowsStoredHeight(b: BlockInstance, editMode: boolean): boolean {
  if (!b.collapsed) return true;
  return editMode && b.config._showTitle !== false;
}

/**
 * Pure layout-write logic extracted from GridLayout. Reads positions from the
 * live GridStack DOM, compares them to the persisted blocks, builds a new
 * layout via the host's buildLayoutUpdate, and emits it through onLayoutChange.
 *
 * Responsibilities:
 *   - readGridPositions(): merge live geometry into saved blocks, also after removal
 *   - persist(): one-shot write, called from dragstop/resizestop/teardown
 *   - persistDebounced(): coalesces rapid auto-height resize saves into one write
 *   - repackGridNodes(): collision-free reflow after auto-height changes shrink
 *     a block, so blocks below shift up to fill gaps
 *
 * Skips the disk write under two conditions, matching the prior in-class
 * behaviour:
 *   - "Responsive + every block is auto-height" (no canonical positions to
 *     persist, no h to persist either since auto-height blocks derive h)
 *   - "Nothing changed" (compares posMap to current blocks before writing)
 */
export class LayoutPersister {
  constructor(private host: LayoutPersisterHost) {}

  /** Read positions from GridStack, diff against the persisted layout, write if changed. */
  persist(): void {
    if (!this.host.gridStack || this.host.phase !== Phase.Ready) return;
    const blocks = this.host.plugin.activeBlocks();
    const updated = this.readGridPositions(blocks);
    if (updated !== blocks) this.host.emitLayout(this.host.buildLayoutUpdate(updated));
  }

  /** Return the original array when no stored geometry changes. */
  readGridPositions(blocks: BlockInstance[]): BlockInstance[] {
    const { gridStack, effectiveColumns, editMode } = this.host;
    if (!gridStack || !blocks.length) return blocks;

    // When responsive columns are active (effectiveColumns < canonicalColumns),
    // GridStack nodes hold transient positions adapted for the narrow viewport.
    // Persisting x/y/w from the responsive layout would destroy the canonical
    // (desktop) layout. Only persist height changes in this case.
    // Note: dragstop/resizestop callers are gated by editMode in GridLayout, and
    // edit mode always keeps effective == canonical (GridLayout.setEditMode and
    // ResponsiveColumnsManager.setup), so isResponsive is always false for manual
    // user interactions; this guard protects auto-height-driven persists in view mode.
    const isResponsive = this.isResponsive();

    // Fast path: when every block is auto-height and we are in responsive mode,
    // there is nothing to persist — skip the GridStack DOM traversal entirely.
    if (isResponsive && blocks.every(b => this.host.shouldAutoHeight(b))) {
      return blocks;
    }

    const nodes = gridStack.getGridItems();
    const posMap = new Map<string, { x: number; y: number; w: number; h: number }>();

    for (const el of nodes) {
      const node = el.gridstackNode;
      const id = el.getAttribute('gs-id');
      if (id && node) {
        const w = Math.min(node.w ?? 1, effectiveColumns);
        posMap.set(id, {
          x: Math.min(node.x ?? 0, Math.max(0, effectiveColumns - w)),
          y: node.y ?? 0,
          w,
          h: node.h ?? 1,
        });
      }
    }

    // Skip save if nothing actually changed.
    // Blocks whose node does not show the stored h only compare x/y/w: an
    // auto-height block's h is derived from content (persisting it would
    // corrupt y-positions on next open), and a collapsed block's node shows a
    // display height. Other blocks persist all four fields.
    // In responsive mode, only h changes matter — x/y/w are transient.
    const changed = blocks.some(b => {
      const pos = posMap.get(b.id);
      if (!pos) return false;
      const keepH = this.host.shouldAutoHeight(b) || !nodeShowsStoredHeight(b, editMode);
      if (isResponsive) return !keepH && b.h !== pos.h;
      if (keepH) return b.x !== pos.x || b.y !== pos.y || b.w !== pos.w;
      return b.x !== pos.x || b.y !== pos.y || b.w !== pos.w || b.h !== pos.h;
    });
    if (!changed) return blocks;

    return blocks.map(b => {
      const pos = posMap.get(b.id);
      if (!pos) return b;
      const keepH = this.host.shouldAutoHeight(b) || !nodeShowsStoredHeight(b, editMode);
      if (isResponsive) {
        // Only persist height for blocks drawn at their stored height; x/y/w stay canonical.
        return keepH ? b : { ...b, h: pos.h };
      }
      if (keepH) return { ...b, x: pos.x, y: pos.y, w: pos.w };
      // Reopening a folded block restores _expandedH, so a resize must update both.
      if (b.collapsed && b.h !== pos.h) return { ...b, ...pos, _expandedH: pos.h };
      return { ...b, ...pos };
    });
  }

  /**
   * Debounced persist — coalesces rapid auto-height resize saves into one
   * write. The 50ms window is short enough not to feel laggy on Save buttons,
   * long enough to coalesce a 60fps ResizeObserver storm into a single save.
   */
  persistDebounced(): void {
    this.host.scheduler.timeout('sync', 50, () => {
      if (this.host.phase !== Phase.Destroyed) this.persist();
    });
  }

  /** True when the grid is showing a responsive (narrowed) layout. */
  isResponsive(): boolean {
    return this.host.effectiveColumns !== this.host.canonicalColumns;
  }

  /**
   * Repack all GridStack nodes so blocks shift up to fill vertical gaps left
   * by auto-height shrinks. Runs inside AutoHeightManager's GridStack batch.
   */
  repackGridNodes(packRows: <T extends { x?: number; y?: number; w?: number; h?: number }>(items: T[], columns: number, priority: LayoutPriority) => void): void {
    const { gridStack, plugin, effectiveColumns } = this.host;
    if (!gridStack) return;
    const nodeItems = [];
    for (const gsEl of gridStack.getGridItems()) {
      const node = gsEl.gridstackNode;
      if (!node) continue;
      nodeItems.push({ el: gsEl, x: node.x ?? 0, y: node.y ?? 0, w: node.w ?? 1, h: node.h ?? 1 });
    }
    packRows(nodeItems, effectiveColumns, plugin.activeLayoutPriority());
    for (const item of nodeItems) {
      if (item.el.gridstackNode?.y !== item.y) gridStack.update(item.el, { y: item.y });
    }
  }
}
