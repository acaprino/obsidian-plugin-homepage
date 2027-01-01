import { GridStack, GridStackNode } from 'gridstack';
import { BlockInstance, IHomepagePlugin, LayoutConfig } from '../types';
import { blockTitle } from '../blockMeta';

/**
 * Subset of GridLayout state used by the collapse toggle. Read at every event
 * so the handler sees current edit-mode state (collapse must be a no-op while
 * in edit mode -- click would otherwise race the drag-handle bar).
 */
export interface CollapseToggleHost {
  readonly editMode: boolean;
  readonly gridStack: GridStack | null;
  readonly plugin: IHomepagePlugin;
  shouldAutoHeight(instance: BlockInstance): boolean;
  requestAutoHeight(gsEl: HTMLElement, instance: BlockInstance): void;
  buildLayoutUpdate(blocks: BlockInstance[], extra?: { columns?: number }): LayoutConfig;
}

/**
 * True when `instance` is drawn collapsed: it is stored collapsed and has a
 * header to expand it again. Clock, Greeting and Spacer draw none, so one stored
 * collapsed (by the zero-height toggle of M49) could never be expanded.
 */
export function isCollapsible(instance: BlockInstance): boolean {
  return !!instance.collapsed && blockTitle(instance.type) !== '';
}

/**
 * Rows a block is drawn at in view mode. Collapsing saves `collapsed` and
 * `_expandedH` but leaves `h` at the expanded height (and auto-height never
 * rewrites it), so a collapsed block is one row whatever `h` holds. A collapsed
 * block whose title is hidden has no header to reopen it and renders expanded,
 * at `_expandedH` when that is a positive number.
 */
export function viewModeHeight(instance: BlockInstance): number {
  if (!instance.collapsed) return instance.h;
  if (isCollapsible(instance) && instance.config._showTitle !== false) return 1;
  const expandedH = instance._expandedH;
  return typeof expandedH === 'number' && expandedH > 0 ? expandedH : instance.h;
}

/**
 * Wires the click + Enter/Space handler on a block's header zone to toggle
 * its collapsed state. Mutates the wrapper's CSS class, asks GridStack to
 * resize the cell to either 1 row (collapsed) or _expandedH rows (restored),
 * and persists the new state via plugin.saveLayout.
 *
 * Persists rather than calling onLayoutChange directly because collapse is a
 * user-driven mutation that should land on disk independently of the dragstop
 * persist cycle (a drag at the same time wouldn't include the collapsed
 * field in its position-only update).
 */
export function attachCollapseToggle(
  host: CollapseToggleHost,
  gsEl: HTMLElement,
  instance: BlockInstance,
  headerZone: HTMLElement,
): void {
  const wrapper = gsEl.querySelector('.homepage-block-wrapper') as HTMLElement;
  const chevron = headerZone.querySelector<HTMLElement>('.block-collapse-chevron');
  if (!wrapper) return;

  const toggleCollapse = (e: Event) => {
    e.stopPropagation();
    // A block with no header is never collapsed: nothing would show to expand it (M49).
    if (host.editMode || headerZone.getAttribute('role') !== 'button') return;
    const isNowCollapsed = !wrapper.hasClass('block-collapsed');
    wrapper.toggleClass('block-collapsed', isNowCollapsed);
    chevron?.toggleClass('is-collapsed', isNowCollapsed);
    headerZone.setAttribute('aria-expanded', String(!isNowCollapsed));

    // Tell GridStack to resize the cell so the grid reflows, and persist the height
    const gsNode = (gsEl as HTMLElement & { gridstackNode?: GridStackNode }).gridstackNode;
    let newBlocks: BlockInstance[];

    if (isNowCollapsed) {
      // Read live height from GridStack (accounts for user resizes since render)
      const liveH = gsNode?.h ?? instance.h;
      if (host.gridStack) host.gridStack.update(gsEl, { h: 1 });
      newBlocks = host.plugin.activeBlocks().map(b =>
        b.id === instance.id ? { ...b, collapsed: true, _expandedH: liveH } : b,
      );
    } else {
      // Restore the saved expanded height
      const currentBlock = host.plugin.activeBlocks().find(b => b.id === instance.id);
      if (!currentBlock) return;
      const stored = currentBlock._expandedH;
      const origH = typeof stored === 'number' && stored >= 1 ? stored : currentBlock.h;
      if (host.gridStack) host.gridStack.update(gsEl, { h: origH });
      // Automatic heights depend on content and width, both of which may have changed while folded.
      const auto = host.shouldAutoHeight(currentBlock);
      const expanded = { ...currentBlock, collapsed: false, h: auto ? currentBlock.h : origH };
      if (auto) host.requestAutoHeight(gsEl, expanded);
      newBlocks = host.plugin.activeBlocks().map(b => b.id === instance.id ? expanded : b);
    }

    void host.plugin.saveLayout(host.buildLayoutUpdate(newBlocks));
  };

  headerZone.addEventListener('click', toggleCollapse);
  headerZone.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleCollapse(e); }
  });
}
