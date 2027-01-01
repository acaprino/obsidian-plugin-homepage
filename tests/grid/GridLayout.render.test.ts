import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Notice, type App } from 'obsidian';
import { GridLayout } from '../../src/GridLayout';
import { BaseBlock } from '../../src/blocks/BaseBlock';
import { Phase } from '../../src/grid/phase';
import { AUTO_HEIGHT_ATTR } from '../../src/grid/AutoHeight';
import { RemoveBlockConfirmModal } from '../../src/modals/RemoveBlockConfirmModal';
import { MAX_BLOCKS, getDefaultLayout } from '../../src/validation';
import { BlockRegistry } from '../../src/BlockRegistry';
import { ClockBlock } from '../../src/blocks/ClockBlock';
import { SpacerBlock } from '../../src/blocks/SpacerBlock';
import type { IHomepagePlugin, LayoutConfig, BlockInstance } from '../../src/types';

/**
 * Render-level tests for GridLayout. They exercise the real GridStack-driven
 * DOM build (which works under happy-dom), so they form the regression net that
 * lets the wrapper/placeholder DOM be refactored out of GridLayout safely.
 */

function registerTestBlocks(): void {
  BlockRegistry.clear();
  BlockRegistry.register({
    type: 'clock', displayName: 'Clock', defaultConfig: {}, defaultSize: { w: 1, h: 3 },
    create: (app, instance, plugin) => new ClockBlock(app, instance, plugin),
  });
  BlockRegistry.register({
    type: 'spacer', displayName: 'Spacer', defaultConfig: {}, defaultSize: { w: 1, h: 2 },
    create: (app, instance, plugin) => new SpacerBlock(app, instance, plugin),
  });
}

function makePlugin(over: Partial<LayoutConfig> = {}, mobileActive = false): IHomepagePlugin {
  const layout: LayoutConfig = { ...getDefaultLayout(), blocks: [], ...over };
  const plugin: IHomepagePlugin = {
    app: {} as App,
    layout,
    saveLayout: async (l) => { plugin.layout = l; return 'saved'; },
    saveActiveBlocks: async (b) => { plugin.layout = { ...plugin.layout, blocks: b }; },
    updateBlockConfig: async () => {},
    isMobileActive: () => mobileActive,
    activeBlocks: () => (mobileActive ? plugin.layout.mobileBlocks : plugin.layout.blocks),
    activeColumns: () => (mobileActive ? plugin.layout.mobileColumns : plugin.layout.columns),
    activeLayoutPriority: () => 'row',
  };
  return plugin;
}

/**
 * happy-dom lays nothing out, so every pane measures 0px, which ResponsiveColumns
 * reads as "hidden, width unknown". Give the view a real narrow width instead.
 */
function narrowPane(el: HTMLElement, width = 300): void {
  Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => width });
}

function clock(id: string, over: Partial<BlockInstance> = {}): BlockInstance {
  return { id, type: 'clock', x: 0, y: 0, w: 1, h: 3, config: {}, ...over };
}

let host: HTMLElement;

beforeEach(() => {
  registerTestBlocks();
  document.body.empty();
  host = document.body.createDiv({ cls: 'homepage-view' });
});

it('mounts blocks and observes a narrow pane even when its DOM has another HTMLElement constructor', () => {
  const plugin = makePlugin({ blocks: [clock('a')] });
  narrowPane(host);
  const grid = new GridLayout(host, plugin.app, plugin, () => {});
  vi.stubGlobal('HTMLElement', class extends HTMLElement {});
  try {
    grid.render(plugin.layout.blocks, 3);
    expect(host.querySelector('.homepage-block-wrapper')).toBeTruthy();
    expect(grid.effectiveColumns).toBe(1);
  } finally {
    vi.unstubAllGlobals();
    grid.destroy();
  }
});

describe('GridLayout — empty state', () => {
  it('renders the empty-state hint in view mode (no CTA)', () => {
    const plugin = makePlugin({ blocks: [] });
    const grid = new GridLayout(host, plugin.app, plugin, () => {});
    grid.render([], 3);

    const empty = host.querySelector('.homepage-empty-state');
    expect(empty).toBeTruthy();
    expect(host.querySelector('.homepage-empty-title')?.textContent).toBe('Your homepage is empty');
    expect(host.querySelector('.homepage-empty-cta')).toBeNull();
    // The toolbar is hidden in view mode: the hint names the pencil button (N1).
    expect(host.querySelector('.homepage-empty-desc')?.textContent).toMatch(/pencil button/i);
  });

  it('shows an "Add your first block" CTA in edit mode that calls onRequestAddBlock', () => {
    const plugin = makePlugin({ blocks: [] });
    const grid = new GridLayout(host, plugin.app, plugin, () => {});
    let ctaClicked = 0;
    grid.onRequestAddBlock = () => { ctaClicked++; };
    grid.render([], 3); // initialise (phase Ready) before toggling edit mode
    grid.setEditMode(true); // renders empty state in edit mode

    const cta = host.querySelector('.homepage-empty-cta') as HTMLButtonElement | null;
    expect(cta).toBeTruthy();
    cta!.click();
    expect(ctaClicked).toBe(1);
  });
});

describe('GridLayout — block wrapper DOM (extraction safety net)', () => {
  it('builds the canonical wrapper structure for one block', () => {
    const plugin = makePlugin({ blocks: [clock('c1')] });
    const grid = new GridLayout(host, plugin.app, plugin, () => {});
    grid.render([clock('c1')], 3);

    const item = host.querySelector('.grid-stack-item[gs-id="c1"]');
    expect(item).toBeTruthy();
    const wrapper = item!.querySelector('.grid-stack-item-content > .homepage-block-wrapper');
    expect(wrapper).toBeTruthy();
    expect(wrapper!.getAttribute('data-block-id')).toBe('c1');
    // header zone with its chevron; the clock draws no header, so the zone is
    // no Tab stop (M49: a header-less zone was a 0 px button)
    const headerZone = wrapper!.querySelector('.block-header-zone');
    expect(headerZone?.hasAttribute('tabindex')).toBe(false);
    expect(headerZone?.querySelector('.block-collapse-chevron')).toBeTruthy();
    // content zone exists and holds the rendered block
    expect(wrapper!.querySelector('.block-content')).toBeTruthy();
    expect(wrapper!.querySelector('.clock-block')).toBeTruthy();
  });

  it('renders one grid item per block', () => {
    const blocks = [clock('a'), clock('b', { x: 1 }), clock('c', { x: 2 })];
    const plugin = makePlugin({ blocks });
    const grid = new GridLayout(host, plugin.app, plugin, () => {});
    grid.render(blocks, 3);

    expect(host.querySelectorAll('.grid-stack-item').length).toBe(3);
    expect(host.querySelector('[gs-id="a"]')).toBeTruthy();
    expect(host.querySelector('[gs-id="b"]')).toBeTruthy();
    expect(host.querySelector('[gs-id="c"]')).toBeTruthy();
  });

  it('adds .block-collapsed when a block is collapsed (and has a visible title)', () => {
    // A type that draws a header (a header-less one never draws collapsed, M49).
    const block = clock('c1', { type: 'static-text', collapsed: true, _expandedH: 3, h: 1, config: { _titleLabel: 'Notes' } });
    const plugin = makePlugin({ blocks: [block] });
    const grid = new GridLayout(host, plugin.app, plugin, () => {});
    grid.render([block], 3);

    const wrapper = host.querySelector('.homepage-block-wrapper');
    expect(wrapper?.classList.contains('block-collapsed')).toBe(true);
  });
});

describe('GridLayout — collapsed blocks after a reload (M5)', () => {
  const renderedH = (grid: GridLayout): number =>
    (grid.gridStack!.getGridItems()[0] as HTMLElement & { gridstackNode?: { h: number } }).gridstackNode!.h;

  it('reopens a folded fixed-height block at its newly edited height', () => {
    BlockRegistry.register({
      type: 'recent-files', displayName: 'Files', defaultConfig: {}, defaultSize: { w: 1, h: 4 },
      create: (app, instance, plugin) => new (class extends BaseBlock {
        render(el: HTMLElement): void { this.renderHeader(el, 'Files'); }
      })(app, instance, plugin),
    });
    const { grid, plugin } = editingGrid([clock('a', { type: 'recent-files', h: 4, collapsed: true, _expandedH: 4 })]);
    grid.phase = Phase.Ready;
    grid.gridStack!.update(grid.gridStack!.getGridItems()[0], { h: 6 });
    grid.setEditMode(false);
    expect(renderedH(grid)).toBe(1);
    host.querySelector<HTMLElement>('.block-header-zone')!.click();
    expect(renderedH(grid)).toBe(6);
    expect(plugin.activeBlocks()[0].h).toBe(6);
    grid.destroy();
  });

  it('remeasures a reopened automatic block and leaves the stored height unchanged', async () => {
    BlockRegistry.register({
      type: 'static-text', displayName: 'Text', defaultConfig: {}, defaultSize: { w: 1, h: 4 }, autoHeight: true,
      create: (app, instance, plugin) => new (class extends BaseBlock {
        render(el: HTMLElement): void {
          this.renderHeader(el, 'Text');
          el.setAttribute(AUTO_HEIGHT_ATTR, '');
          Object.defineProperty(el, 'offsetHeight', { get: () => 100 });
        }
      })(app, instance, plugin),
    });
    const { grid, plugin } = editingGrid([clock('a', { type: 'static-text', h: 4, collapsed: true, _expandedH: 8 })]);
    grid.phase = Phase.Ready;
    grid.gridStack!.update(grid.gridStack!.getGridItems()[0], { h: 6 });
    grid.setEditMode(false);
    const frame = () => new Promise(resolve => window.requestAnimationFrame(resolve));
    await frame();
    expect(renderedH(grid)).toBe(1);
    host.querySelector<HTMLElement>('.block-header-zone')!.click();
    await frame();
    expect(plugin.activeBlocks()[0].h).toBe(4);
    expect(renderedH(grid)).toBe(2);
    grid.destroy();
  });

  it('draws a collapsed block one row high, although the stored h is the expanded height', () => {
    // What collapsing saves: collapsed + _expandedH, while h keeps the expanded value.
    const block = clock('c1', { type: 'static-text', collapsed: true, _expandedH: 4, h: 4, config: { _titleLabel: 'Notes' } });
    const plugin = makePlugin({ blocks: [block] });
    const grid = new GridLayout(host, plugin.app, plugin, () => {});

    grid.render([block], 3);

    expect(renderedH(grid)).toBe(1);
  });

  it('draws a collapsed block whose title is hidden at its expanded height (no header to reopen it)', () => {
    const block = clock('c1', { type: 'static-text', collapsed: true, _expandedH: 4, h: 1, config: { _showTitle: false } });
    const plugin = makePlugin({ blocks: [block] });
    const grid = new GridLayout(host, plugin.app, plugin, () => {});

    grid.render([block], 3);

    expect(renderedH(grid)).toBe(4);
  });
});

describe('GridLayout — edit-mode placeholders', () => {
  it('renders compact symbolic placeholders instead of full content', () => {
    const block = clock('c1', { config: { _titleLabel: 'My clock' } });
    const plugin = makePlugin({ blocks: [block] });
    const grid = new GridLayout(host, plugin.app, plugin, () => {});
    grid.render([block], 3); // initialise before toggling edit mode
    grid.setEditMode(true);

    const info = host.querySelector('.block-compact-info');
    expect(info).toBeTruthy();
    expect(info!.querySelector('.block-compact-type')?.textContent).toBe('clock');
    expect(info!.querySelector('.block-compact-size')?.textContent).toBe('1×3');
    // header shows the configured label, not the live clock face
    expect(host.querySelector('.block-content .clock-time')).toBeNull();
  });
});

describe('GridLayout — teardown', () => {
  it('destroy() removes the grid element and clears items', () => {
    const plugin = makePlugin({ blocks: [clock('c1')] });
    const grid = new GridLayout(host, plugin.app, plugin, () => {});
    grid.render([clock('c1')], 3);
    expect(host.querySelector('.grid-stack-item')).toBeTruthy();

    grid.destroy();
    expect(host.querySelector('.homepage-grid')).toBeNull();
    expect(grid.gridStack).toBeNull();
    expect(grid.phase).toBe(Phase.Destroyed);
  });
});

describe('GridLayout — buildLayoutUpdate routing', () => {
  it('routes to blocks/columns on desktop', () => {
    const plugin = makePlugin({ blocks: [clock('c1')] });
    const grid = new GridLayout(host, plugin.app, plugin, () => {});
    const next = grid.buildLayoutUpdate([clock('c2')], { columns: 4 });
    expect(next.blocks.map(b => b.id)).toEqual(['c2']);
    expect(next.columns).toBe(4);
  });

  it('routes to mobileBlocks/mobileColumns when mobile-active', () => {
    const plugin = makePlugin({ blocks: [clock('c1')] }, /* mobileActive */ true);
    const grid = new GridLayout(host, plugin.app, plugin, () => {});
    const next = grid.buildLayoutUpdate([clock('m1')], { columns: 2 });
    expect(next.mobileBlocks.map(b => b.id)).toEqual(['m1']);
    expect(next.mobileColumns).toBe(2);
    // desktop blocks untouched
    expect(next.blocks.map(b => b.id)).toEqual(['c1']);
  });
});

describe('GridLayout — a block whose render throws (RF-R6)', () => {
  it('still mounts the blocks after it and lets the grid settle', async () => {
    class ThrowingBlock extends BaseBlock {
      render(): void { throw new TypeError('items is not iterable'); }
    }
    BlockRegistry.register({
      type: 'spacer', displayName: 'Spacer', defaultConfig: {}, defaultSize: { w: 1, h: 2 },
      create: (app, instance, plugin) => new ThrowingBlock(app, instance, plugin),
    });
    const blocks: BlockInstance[] = [
      { id: 'bad', type: 'spacer', x: 0, y: 0, w: 1, h: 2, config: {} },
      clock('ok', { x: 1 }),
    ];
    const plugin = makePlugin({ blocks });
    const grid = new GridLayout(host, plugin.app, plugin, () => {});
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(() => grid.render(blocks, 3)).not.toThrow();
      await new Promise(resolve => window.requestAnimationFrame(() => resolve(undefined)));
    } finally {
      errorLog.mockRestore();
    }

    expect(host.querySelector('[gs-id="ok"] .clock-block')).toBeTruthy();
    expect(host.querySelector('[gs-id="bad"] .block-content')?.textContent).toContain('Error rendering block');
    expect(grid.phase).toBe(Phase.Ready);
  });
});

describe('GridLayout — a view-mode persist still pending when edit mode starts (AP-1)', () => {
  it('does not save the narrow pane\'s packed positions as the canonical layout', () => {
    const blocks = [clock('a'), clock('b', { x: 1 }), clock('c', { x: 2 })];
    const plugin = makePlugin({ blocks });
    narrowPane(host);
    const grid = new GridLayout(host, plugin.app, plugin, (l) => { plugin.layout = l; });
    grid.render(blocks, 3);
    grid.phase = Phase.Ready; // simulate the post-init "settled" state
    // On a 300px pane view mode shows the responsive single column, and the live
    // GridStack nodes hold its packed positions.
    expect(grid.effectiveColumns).toBe(1);
    grid.gridStack!.getGridItems().forEach((el, i) => {
      const node = (el as HTMLElement & { gridstackNode?: { x: number; y: number } }).gridstackNode!;
      node.x = 0;
      node.y = i * 3;
    });
    grid.persistLayoutDebounced(); // queued by an auto-height resize, say

    grid.setEditMode(true);

    expect(plugin.layout.blocks.map(b => b.x)).toEqual([0, 1, 2]);
  });
});

describe('GridLayout — REG-1: Discard must not re-persist edited positions', () => {
  function setupEditingWithDrag(): { grid: GridLayout; emits: LayoutConfig[] } {
    const block = clock('c1');
    const plugin = makePlugin({ blocks: [block] });
    const emits: LayoutConfig[] = [];
    // A 300px pane, narrower than every column breakpoint, so these tests also
    // cover edit mode on a narrow pane (RF-R2): the grid must keep its canonical
    // 3 columns there, or persist() drops x/y/w changes.
    narrowPane(host);
    const grid = new GridLayout(host, plugin.app, plugin, (l) => emits.push(l));
    grid.render([block], 3);
    grid.setEditMode(true);
    grid.phase = Phase.Ready; // simulate the post-init "settled" state
    // Simulate an in-flight drag: move the live GridStack node away from x=0.
    // (gridStack.update() is a no-op without a real layout engine, so write the
    // node position directly — persist() reads node.x off gridstackNode.)
    const el = grid.gridStack!.getGridItems()[0] as HTMLElement & { gridstackNode?: { x: number } };
    expect(el.gridstackNode).toBeTruthy();
    el.gridstackNode!.x = 2;
    emits.length = 0; // ignore anything emitted up to here
    return { grid, emits };
  }

  it('flushInFlight=false (Discard path) does NOT emit the edited position', () => {
    const { grid, emits } = setupEditingWithDrag();
    grid.setEditMode(false, /* skipRepack */ true, /* flushInFlight */ false);
    expect(emits.length).toBe(0);
  });

  it('flushInFlight=true (normal exit) DOES persist the edited position', () => {
    const { grid, emits } = setupEditingWithDrag();
    grid.setEditMode(false, /* skipRepack */ true, /* flushInFlight */ true);
    expect(emits.length).toBeGreaterThan(0);
    expect(emits[emits.length - 1].blocks[0].x).toBe(2);
  });
});

describe('GridLayout.addBlock while a block holds unsaved input (N3)', () => {
  it('draws the new block anyway', () => {
    class BusyBlock extends BaseBlock {
      render(): void {}
      hasUnsavedInlineState(): boolean { return true; }
    }
    registerTestBlocks();
    BlockRegistry.register({
      type: 'spacer', displayName: 'Spacer', defaultConfig: {}, defaultSize: { w: 1, h: 2 },
      create: (app, instance, plugin) => new BusyBlock(app, instance, plugin),
    });
    const busy: BlockInstance = { id: 'busy', type: 'spacer', x: 0, y: 0, w: 1, h: 2, config: {} };
    const plugin = makePlugin({ blocks: [busy] });
    const grid = new GridLayout(host, {} as App, plugin, (l) => { plugin.layout = l; });
    grid.render(plugin.activeBlocks(), 3);

    grid.addBlock(clock('new'));

    expect(host.querySelector('[gs-id="new"]')).toBeTruthy();
  });
});

describe('GridLayout block limit (M8)', () => {
  it('adds no block past MAX_BLOCKS, which the next load would delete', () => {
    const blocks = Array.from({ length: MAX_BLOCKS }, (_, i) => clock('c' + i, { y: i * 3 }));
    const plugin = makePlugin({ blocks });
    const grid = new GridLayout(host, {} as App, plugin, (l) => { plugin.layout = l; });
    grid.render(plugin.activeBlocks(), 3);

    grid.addBlock(clock('one-too-many'));

    expect(plugin.layout.blocks).toHaveLength(MAX_BLOCKS);
  });
});

/** A grid in edit mode on `host`, with the plugin it reads and writes. */
function editingGrid(blocks: BlockInstance[], columns = 3) {
  const plugin = makePlugin({ blocks, columns });
  const grid = new GridLayout(host, plugin.app, plugin, (l) => { plugin.layout = l; });
  grid.render(plugin.activeBlocks(), columns);
  grid.setEditMode(true);
  return { plugin, grid, gridEl: grid.getElement() };
}

describe('GridLayout — free placement', () => {
  it.each([false, true])('removing a card respects compactLayout=%s and saves the remaining resize', compactLayout => {
    const blocks = [clock('a'), clock('b', { type: 'static-text', y: 7, h: 4, collapsed: true, _expandedH: 4 })];
    const plugin = makePlugin({ blocks, compactLayout });
    const grid = new GridLayout(host, plugin.app, plugin, l => { plugin.layout = l; });
    grid.render(blocks, 3);
    grid.setEditMode(true);
    grid.gridStack!.update(grid.gridStack!.getGridItems()[1], { h: 6 });
    const open = vi.spyOn(RemoveBlockConfirmModal.prototype, 'open').mockImplementationOnce(function (this: RemoveBlockConfirmModal) {
      this.onOpen();
      this.contentEl.querySelector<HTMLButtonElement>('.mod-warning')!.click();
    });
    host.querySelector<HTMLButtonElement>('[gs-id="a"] .block-remove-btn')!.click();
    open.mockRestore();
    expect(plugin.activeBlocks()).toMatchObject([{ id: 'b', y: compactLayout ? 0 : 7, h: 6, _expandedH: 6 }]);
    grid.destroy();
  });

  it('preserves a deliberate gap on entering and leaving edit mode', () => {
    const blocks = [clock('a', { h: 2 }), clock('b', { y: 7 })];
    const plugin = makePlugin({ blocks, compactLayout: false });
    const grid = new GridLayout(host, plugin.app, plugin, l => { plugin.layout = l; });
    grid.render(blocks, 3);
    grid.setEditMode(true);
    const editY = grid.gridStack!.getGridItems().map(el => el.gridstackNode!.y);
    grid.phase = Phase.Ready;
    grid.setEditMode(false);
    expect(plugin.activeBlocks().map(b => b.y)).toEqual([0, 7]);
    expect(editY).toEqual([0, 7]);
    grid.destroy();
  });

  it('keeps free space when a block shrinks, and moves only blocks that collide when it grows', async () => {
    let height = 100;
    class Resizing extends BaseBlock {
      render(el: HTMLElement): void {
        el.closest<HTMLElement>('.homepage-block-wrapper')!.style.padding = '12px';
        el.setAttribute(AUTO_HEIGHT_ATTR, '');
        Object.defineProperty(el, 'offsetHeight', { get: () => height });
      }
    }
    BlockRegistry.register({
      type: 'static-text', displayName: 'Text', defaultConfig: {}, defaultSize: { w: 1, h: 4 }, autoHeight: true,
      create: (app, instance, plugin) => new Resizing(app, instance, plugin),
    });
    const blocks = [clock('a', { type: 'static-text', h: 4 }), clock('b', { y: 7 }), clock('c', { x: 1, y: 7 })];
    const plugin = makePlugin({ blocks, compactLayout: false });
    const grid = new GridLayout(host, plugin.app, plugin, l => { plugin.layout = l; });
    grid.render(blocks, 3);
    const [a, b, c] = grid.gridStack!.getGridItems();
    const frame = () => new Promise(resolve => window.requestAnimationFrame(resolve));
    await frame();
    expect(a.gridstackNode!.h).toBe(2);
    expect(b.gridstackNode!.y).toBe(7);
    height = 600;
    grid.requestAutoHeight(a, blocks[0]);
    await frame();
    expect(a.gridstackNode!.h).toBe(9);
    expect(b.gridstackNode!.y).toBe(9);
    expect(c.gridstackNode!.y).toBe(7);
    grid.destroy();
  });
});

describe('GridLayout — swapping unequal neighbors', () => {
  it.each(['up', 'down'])('preserves both outer edges and the gap when moving %s', direction => {
    const { grid, plugin, gridEl } = editingGrid([clock('a'), clock('b', { x: 2, w: 2 })], 4);
    const id = direction === 'up' ? 'b' : 'a';
    gridEl.querySelector<HTMLButtonElement>(`[gs-id="${id}"] .block-move-${direction}-btn`)!.click();
    expect(plugin.activeBlocks().map(b => [b.x, b.y])).toEqual([[3, 0], [0, 0]]);
    grid.destroy();
  });

  it('keeps the narrow neighbor after the wider one on the same row', () => {
    const { grid, plugin, gridEl } = editingGrid([clock('a'), clock('b', { x: 1, w: 2 })]);
    gridEl.querySelector<HTMLButtonElement>('[gs-id="a"] .block-move-down-btn')!.click();
    expect(plugin.activeBlocks().map(b => [b.x, b.y])).toEqual([[2, 0], [0, 0]]);
    expect(grid.gridStack!.getGridItems().every(el => el.gridstackNode!.y === 0)).toBe(true);
    grid.destroy();
  });

  it('moves a block below a taller neighbor when a swap would overlap it', () => {
    const { grid, plugin, gridEl } = editingGrid([clock('a', { h: 1 }), clock('b', { x: 1, w: 2 }), clock('c', { y: 1 })]);
    gridEl.querySelector<HTMLButtonElement>('[gs-id="a"] .block-move-down-btn')!.click();
    expect(plugin.activeBlocks().map(b => [b.x, b.y])).toEqual([[2, 0], [0, 0], [0, 3]]);
    grid.destroy();
  });
});

describe('GridLayout — single-column edit mode (M25)', () => {
  it('positions blocks with GridStack while editing, so a drag lands where it is dropped', () => {
    const plugin = makePlugin({ blocks: [clock('a'), clock('b', { y: 3 })], columns: 1 } as Partial<LayoutConfig>);
    const grid = new GridLayout(host, plugin.app, plugin, (l) => { plugin.layout = l; });
    grid.render(plugin.activeBlocks(), 1);
    expect(grid.getElement().classList.contains('hp-single-column')).toBe(true);

    grid.setEditMode(true);
    expect(grid.getElement().classList.contains('hp-single-column')).toBe(false);

    grid.setEditMode(false);
    expect(grid.getElement().classList.contains('hp-single-column')).toBe(true);
  });
});

describe('GridLayout — edit-mode re-renders keep the scroll position (M27)', () => {
  it('restores the scroll position of the view after Move down', () => {
    // A browser clamps scrollTop to 0 when the grid is emptied for the re-render.
    let scrolled = 0;
    Object.defineProperty(host, 'scrollTop', { configurable: true, get: () => scrolled, set: (v: number) => { scrolled = v; } });
    const { gridEl } = editingGrid([clock('a'), clock('b', { y: 3 })]);
    const empty = gridEl.empty.bind(gridEl);
    gridEl.empty = () => { empty(); scrolled = 0; };
    scrolled = 300;

    (gridEl.querySelector('[gs-id="a"] .block-move-down-btn') as HTMLButtonElement).click();

    expect(scrolled).toBe(300);
  });
});

describe('GridLayout — focus after an edit-mode action (M73)', () => {
  it('returns the focus to the same control of the same block', () => {
    const { gridEl } = editingGrid([clock('a'), clock('b', { y: 3 })]);
    const btn = gridEl.querySelector('[gs-id="a"] .block-move-down-btn') as HTMLButtonElement;
    btn.focus();

    btn.click();

    const focused = document.activeElement as HTMLElement | null;
    expect(focused?.classList.contains('block-move-down-btn')).toBe(true);
    expect(focused?.closest('[gs-id]')?.getAttribute('gs-id')).toBe('a');
  });
});

describe('GridLayout — zoom across edit-mode re-renders (M71)', () => {
  it('keeps the zoom the toolbar shows', () => {
    const { grid, gridEl } = editingGrid([clock('a')]);
    grid.setZoom(0.8);

    grid.setColumns(2);

    expect(gridEl.classList.contains('hp-zoomed')).toBe(true);
    expect(gridEl.style.getPropertyValue('--hp-grid-transform')).toBe('scale(0.8)');
  });

  it('drops it when edit mode ends', () => {
    const { grid, gridEl } = editingGrid([clock('a')]);
    grid.setZoom(0.8);
    grid.setEditMode(false);
    grid.setColumns(2);
    expect(gridEl.classList.contains('hp-zoomed')).toBe(false);
  });
});

describe('GridLayout — fit zoom (M72)', () => {
  function tall(gridEl: HTMLElement): void {
    Object.defineProperty(gridEl.parentElement!, 'clientHeight', { configurable: true, get: () => 400 });
    Object.defineProperty(gridEl, 'scrollHeight', { configurable: true, get: () => 500 });
  }

  it('zooms out a multi-column editor to fit, but not a single column', () => {
    const multi = editingGrid([clock('a')], 3);
    tall(multi.gridEl);
    expect(multi.grid.computeFitZoom()).toBeLessThan(1);

    document.body.empty();
    host = document.body.createDiv({ cls: 'homepage-view' });
    const single = editingGrid([clock('a')], 1);
    tall(single.gridEl);
    expect(single.grid.computeFitZoom()).toBe(1);
  });
});

describe('GridLayout — dragging while zoomed (M26)', () => {
  it('holds the wheel scroll during a drag, which would pull the block off the pointer', () => {
    const { grid, gridEl } = editingGrid([clock('a')]);
    grid.setZoom(0.8);

    // GridStack calls its drag handlers itself; there is no DOM event to dispatch.
    const handlers = (grid as unknown as { gridStack: { _gsEventHandler: Record<string, (e: Event) => void> } }).gridStack._gsEventHandler;
    handlers.dragstart(new Event('dragstart'));
    const during = new WheelEvent('wheel', { cancelable: true, bubbles: true });
    gridEl.dispatchEvent(during);
    handlers.dragstop(new Event('dragstop'));
    const after = new WheelEvent('wheel', { cancelable: true, bubbles: true });
    gridEl.dispatchEvent(after);

    expect(during.defaultPrevented).toBe(true);
    expect(after.defaultPrevented).toBe(false);
  });
});

describe('GridLayout — GridStack and the DOM order (M78)', () => {
  it('moves no item when a layout change alters the visual order: a move reloads the iframes inside', async () => {
    const blocks = [clock('a', { h: 1 }), clock('b', { x: 1, h: 1 }), clock('c', { y: 1, h: 1 })];
    const plugin = makePlugin({ blocks });
    const grid = new GridLayout(host, plugin.app, plugin, () => {});
    grid.render(blocks, 3);
    const gridStack = grid.gridStack!;
    const item = (id: string) => host.querySelector(`[gs-id="${id}"]`) as HTMLElement & { gridstackNode?: { y: number } };
    const before = [...grid.gridEl.children];
    const detached: Node[] = [];
    const observer = new MutationObserver((records) => { for (const r of records) detached.push(...r.removedNodes); });
    observer.observe(grid.gridEl, { childList: true });

    gridStack.batchUpdate();
    gridStack.update(item('c'), { y: 0 });
    gridStack.update(item('a'), { y: 2 });
    gridStack.batchUpdate(false);
    await Promise.resolve();
    observer.disconnect();

    expect(item('c').gridstackNode?.y).toBe(0);
    expect(item('a').gridstackNode?.y).toBe(2);
    expect(detached).toEqual([]);
    expect([...grid.gridEl.children]).toEqual(before);
  });
});

describe('GridLayout — the drag handle', () => {
  type Draggable = HTMLElement & { ddElement?: { ddDraggable?: { dragEls: HTMLElement[] } } };

  it('installs resize handles only on the editor, never on the retiring view', () => {
    const plugin = makePlugin({ blocks: [clock('a')] });
    const grid = new GridLayout(host, plugin.app, plugin, l => { plugin.layout = l; });
    grid.render(plugin.activeBlocks(), 3);
    const retired = grid.gridStack!.getGridItems()[0];
    const observer = new MutationObserver(() => {});
    observer.observe(retired, { childList: true });
    grid.setEditMode(true);
    const added = observer.takeRecords().flatMap(r => [...r.addedNodes]);
    observer.disconnect();
    expect(added.filter(el => el instanceof HTMLElement && el.matches('.ui-resizable-handle'))).toHaveLength(0);
    expect(host.querySelectorAll('.ui-resizable-handle')).toHaveLength(3);
    grid.destroy();
  });

  it('is the only part of a block that drags in edit mode', () => {
    const { gridEl } = editingGrid([clock('a')]);
    const item = gridEl.querySelector<Draggable>('[gs-id="a"]')!;

    // GridStack names no event for which part started a drag, so this reads the
    // elements it listens on; a change in its internals fails here, to be re-checked.
    expect(item.ddElement?.ddDraggable?.dragEls).toEqual([item.querySelector('.block-move-handle')]);
  });
});

describe('GridLayout — popout windows (M29)', () => {
  it('keeps the grid static in edit mode there, and says to use the arrow buttons', () => {
    Notice.messages = [];
    const plugin = makePlugin({ blocks: [clock('a')] });
    const grid = new GridLayout(host, plugin.app, plugin, (l) => { plugin.layout = l; });
    Object.defineProperty(grid.getElement(), 'win', { configurable: true, value: {} });
    grid.render(plugin.activeBlocks(), 3);

    grid.setEditMode(true);

    expect(grid.getElement().classList.contains('grid-stack-static')).toBe(true);
    expect(Notice.messages.some(m => /arrow buttons/.test(m))).toBe(true);
  });
});

describe('GridLayout — animations (M74, M75)', () => {
  it('ends the entry animation when the grid re-renders within its 500 ms', () => {
    const plugin = makePlugin({ blocks: [clock('a')] });
    const grid = new GridLayout(host, plugin.app, plugin, (l) => { plugin.layout = l; });
    grid.render(plugin.activeBlocks(), 3, true);
    grid.render(plugin.activeBlocks(), 3);
    expect(grid.getElement().classList.contains('homepage-grid--animating')).toBe(false);
  });

  it('plays the new-block highlight once', () => {
    const { grid, gridEl } = editingGrid([clock('a')]);
    grid.addBlock(clock('n'));
    const wrapper = gridEl.querySelector('[gs-id="n"] .homepage-block-wrapper') as HTMLElement;
    expect(wrapper.classList.contains('block-just-added')).toBe(true);

    wrapper.dispatchEvent(new Event('animationend'));

    expect(wrapper.classList.contains('block-just-added')).toBe(false);
  });
});

describe('GridLayout — loading skeleton (M77)', () => {
  it('comes off once the block has drawn, even while its content still loads', async () => {
    BlockRegistry.register({
      type: 'embedded-note', displayName: 'Embedded note', defaultConfig: {}, defaultSize: { w: 1, h: 3 },
      create: (app, instance, plugin) => new (class extends BaseBlock {
        render(el: HTMLElement): Promise<void> { el.setText('drawn'); return new Promise(() => {}); } // an image host that never answers
      })(app, instance, plugin),
    });
    const plugin = makePlugin({ blocks: [{ id: 'e', type: 'embedded-note', x: 0, y: 0, w: 1, h: 3, config: {} }] });
    const grid = new GridLayout(host, plugin.app, plugin, () => {});
    grid.render(plugin.activeBlocks(), 3, true);
    expect(host.querySelector('.hp-skeleton-overlay')).toBeTruthy();

    await new Promise(resolve => setTimeout(resolve, 600));

    expect(host.querySelector('.hp-skeleton-overlay')).toBeNull();
  });
});

describe('GridLayout — header zone of a block without a title (M49)', () => {
  it('is no Tab stop and cannot collapse the block', () => {
    const plugin = makePlugin({ blocks: [clock('a')] }); // the clock renders no header
    const grid = new GridLayout(host, plugin.app, plugin, (l) => { plugin.layout = l; });
    grid.render(plugin.activeBlocks(), 3);
    const zone = host.querySelector('[gs-id="a"] .block-header-zone') as HTMLElement;

    expect(zone.hasAttribute('tabindex')).toBe(false);
    expect(zone.hasAttribute('role')).toBe(false);
    zone.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(host.querySelector('[gs-id="a"] .homepage-block-wrapper')?.classList.contains('block-collapsed')).toBe(false);
  });

  it('is a named, focusable toggle when the block has a title', () => {
    BlockRegistry.register({
      type: 'recent-files', displayName: 'Recent files', defaultConfig: {}, defaultSize: { w: 1, h: 3 },
      create: (app, instance, plugin) => new (class extends BaseBlock {
        render(el: HTMLElement): void { this.renderHeader(el, 'Recent files'); }
      })(app, instance, plugin),
    });
    const plugin = makePlugin({ blocks: [{ id: 'r', type: 'recent-files', x: 0, y: 0, w: 1, h: 3, config: {} }] });
    const grid = new GridLayout(host, plugin.app, plugin, (l) => { plugin.layout = l; });
    grid.render(plugin.activeBlocks(), 3);
    const zone = host.querySelector('[gs-id="r"] .block-header-zone') as HTMLElement;

    expect(zone.getAttribute('role')).toBe('button');
    expect(zone.getAttribute('tabindex')).toBe('0');
    expect(zone.getAttribute('aria-expanded')).toBe('true');
  });
});

describe('GridLayout rerender guard (M124)', () => {
  function gridWith(busy: boolean) {
    class Block extends BaseBlock {
      render(el: HTMLElement): void { el.createDiv({ cls: 'drawn' }); }
      hasUnsavedInlineState(): boolean { return busy; }
    }
    BlockRegistry.register({
      type: 'spacer', displayName: 'Spacer', defaultConfig: {}, defaultSize: { w: 1, h: 2 },
      create: (app, instance, plugin) => new Block(app, instance, plugin),
    });
    const plugin = makePlugin({ blocks: [{ id: 's', type: 'spacer', x: 0, y: 0, w: 1, h: 2, config: {} }] });
    const grid = new GridLayout(host, {} as App, plugin, (l) => { plugin.layout = l; });
    grid.render(plugin.activeBlocks(), 3);
    return grid;
  }

  it('leaves the grid alone while a block holds unsaved input', () => {
    const grid = gridWith(true);
    const before = host.querySelector('.drawn');
    grid.triggerRerender();
    expect(host.querySelector('.drawn')).toBe(before);
  });

  it('redraws otherwise', () => {
    const grid = gridWith(false);
    const before = host.querySelector('.drawn');
    grid.triggerRerender();
    expect(host.querySelector('.drawn')).not.toBe(before);
  });
});

describe('GridLayout flush and anti-corruption guards (M120)', () => {
  /** An edit-mode grid with block `a` mid-drag at x = 1 (GridStack's node moved, nothing saved). */
  function dragging(editMode = true) {
    const plugin = makePlugin({ blocks: [clock('a')] });
    const emits: LayoutConfig[] = [];
    const grid = new GridLayout(host, plugin.app, plugin, (l) => { plugin.layout = l; emits.push(l); });
    grid.render(plugin.activeBlocks(), 3);
    if (editMode) grid.setEditMode(true);
    grid.phase = Phase.Ready;
    const el = grid.gridStack!.getGridItems()[0] as HTMLElement & { gridstackNode?: { x: number } };
    el.gridstackNode!.x = 1;
    emits.length = 0;
    return { grid, plugin, emits };
  }

  it('a column change keeps the drag in flight', () => {
    const { grid, plugin } = dragging();
    grid.setColumns(2);
    expect(plugin.layout.blocks[0].x).toBe(1);
  });

  it('a teardown runs the persist still debounced', () => {
    const { grid, emits } = dragging();
    grid.persistLayoutDebounced();
    grid.destroy();
    expect(emits.some(l => l.blocks[0].x === 1)).toBe(true);
  });

  it('a drag that ends in view mode saves nothing', () => {
    // A drag still in flight when edit mode ends can fire dragstop in view mode,
    // which must not be saved.
    const { grid, emits } = dragging(false);
    const handlers = (grid as unknown as { gridStack: { _gsEventHandler: Record<string, (e: Event) => void> } }).gridStack._gsEventHandler;
    handlers.dragstop(new Event('dragstop'));
    expect(emits).toEqual([]);
  });
});

describe('GridLayout — a header-less block stored collapsed (M49, after review)', () => {
  it('is drawn expanded, since nothing could expand it', () => {
    const plugin = makePlugin({ blocks: [clock('a', { collapsed: true, _expandedH: 3 })] });
    const grid = new GridLayout(host, plugin.app, plugin, (l) => { plugin.layout = l; });
    grid.render(plugin.activeBlocks(), 3);
    expect(host.querySelector('[gs-id="a"] .homepage-block-wrapper')?.classList.contains('block-collapsed')).toBe(false);
    expect(host.querySelector('[gs-id="a"]')?.getAttribute('gs-h')).toBe('3');
  });
});

describe('GridLayout — zoom after leaving edit mode (minor)', () => {
  it('starts the next session unzoomed', () => {
    const { grid, gridEl } = editingGrid([clock('a')]);
    grid.setZoom(0.8);
    grid.setEditMode(false);

    grid.setEditMode(true);

    expect(gridEl.classList.contains('hp-zoomed')).toBe(false);
  });
});
