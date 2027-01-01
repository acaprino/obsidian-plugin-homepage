import { describe, it, expect, vi } from 'vitest';
import { GridStack } from 'gridstack';
import { AUTO_HEIGHT_ATTR, AutoHeightManager, type AutoHeightHost } from '../../src/grid/AutoHeight';
import { Phase } from '../../src/grid/phase';
import type { Scheduler } from '../../src/utils/Scheduler';
import type { BlockInstance } from '../../src/types';

describe('AutoHeightManager keeps view mode static (M120)', () => {
  it('measures all cards before resizing any and commits a single batch', () => {
    const gridStack = new GridStack(document.body.createDiv(), { staticGrid: true, column: 3, cellHeight: 80, margin: 8 });
    const items = ['a', 'b'].map((id, x) => gridStack.addWidget({ id, x, y: 0, w: 1, h: 1 }));
    const readHeights: number[] = [];
    let frame: () => void;
    const persist = vi.fn();
    const manager = new AutoHeightManager({
      scheduler: { raf: (_key: string, fn: () => void) => { frame = fn; } } as unknown as Scheduler,
      phase: Phase.Ready,
      gridStack,
      effectiveColumns: 3,
      repackGridNodes: () => {},
      persistLayoutDebounced: persist,
    });
    items.forEach((el, x) => {
      const wrapper = el.createDiv({ cls: 'homepage-block-wrapper' });
      wrapper.style.padding = '12px';
      wrapper.createDiv({ cls: 'block-header-zone' });
      const content = wrapper.createDiv({ cls: 'block-content' }).createDiv();
      content.setAttribute(AUTO_HEIGHT_ATTR, '');
      Object.defineProperty(content, 'offsetHeight', { get: () => {
        readHeights.push(items[0].gridstackNode!.h!);
        return 200;
      } });
      manager.request(el, { id: el.getAttribute('gs-id')!, type: 'clock', x, y: 0, w: 1, h: 1, config: {} });
    });
    const batch = vi.spyOn(gridStack, 'batchUpdate');
    frame!();
    expect(readHeights).toEqual([1, 1]);
    expect(items.map(el => el.gridstackNode!.h)).toEqual([4, 4]);
    expect(items.map(el => el.getAttribute('gs-h'))).toEqual(['4', '4']);
    expect(batch.mock.calls).toEqual([[], [false]]);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(gridStack.el.querySelector('.hp-auto-rows, .hp-no-transition')).toBeNull();
    gridStack.destroy();
  });

  it('restores transitions and keeps the grid static even when a measurement throws', () => {
    const grid = new GridStack(document.body.createDiv(), { staticGrid: true, column: 3, cellHeight: 80 });
    let thrown: unknown = null;
    // Runs the batch at once; the throw is what a real frame would report.
    const scheduler = { raf: (_key: string, fn: () => void) => { try { fn(); } catch (e) { thrown = e; } } } as unknown as Scheduler;
    const host: AutoHeightHost = {
      scheduler,
      phase: Phase.Ready,
      gridStack: grid,
      effectiveColumns: 3,
      repackGridNodes: () => {},
      persistLayoutDebounced: () => {},
    };
    const el = grid.addWidget({ id: 'a', x: 0, y: 0, w: 1, h: 3 });
    el.createDiv({ cls: 'block-header-zone' });
    const content = el.createDiv({ cls: 'block-content' }).createDiv();
    content.setAttribute(AUTO_HEIGHT_ATTR, '');
    Object.defineProperty(content, 'offsetHeight', { get: () => { throw new Error('measurement failed'); } });
    const instance: BlockInstance = { id: 'a', type: 'clock', x: 0, y: 0, w: 1, h: 3, config: {} };

    new AutoHeightManager(host).request(el, instance);

    expect(thrown).toEqual(new Error('measurement failed'));
    expect(grid.opts.staticGrid).toBe(true);
    expect(grid.el.querySelector('.hp-auto-rows, .hp-no-transition')).toBeNull();
    grid.destroy();
  });

  it('resizes and repacks the blocks of a static grid without lifting it', () => {
    const gridStack = new GridStack(document.body.createDiv(), { staticGrid: true, column: 3, cellHeight: 80, margin: 8 });
    const el = gridStack.addWidget({ id: 'a', x: 0, y: 0, w: 1, h: 1 });
    const below = gridStack.addWidget({ id: 'b', x: 0, y: 1, w: 1, h: 1 });
    // happy-dom lays nothing out: give the measured elements their heights.
    const wrapper = el.querySelector<HTMLElement>('.grid-stack-item-content')!.createDiv({ cls: 'homepage-block-wrapper' });
    wrapper.style.paddingTop = '12px';
    wrapper.style.paddingBottom = '12px';
    const header = wrapper.createDiv({ cls: 'block-header-zone' });
    const content = wrapper.createDiv({ cls: 'block-content' }).createDiv();
    content.setAttribute(AUTO_HEIGHT_ATTR, '');
    Object.defineProperty(header, 'offsetHeight', { configurable: true, value: 24 });
    Object.defineProperty(content, 'offsetHeight', { configurable: true, value: 200 });
    const setStatic = vi.spyOn(gridStack, 'setStatic');
    const host: AutoHeightHost = {
      scheduler: { raf: (_key: string, fn: () => void) => fn() } as unknown as Scheduler,
      phase: Phase.Ready,
      gridStack,
      effectiveColumns: 3,
      repackGridNodes: () => { gridStack.update(below, { y: 4 }); },
      persistLayoutDebounced: () => {},
    };

    new AutoHeightManager(host).request(el, { id: 'a', type: 'clock', x: 0, y: 0, w: 1, h: 1, config: {} });

    expect(el.gridstackNode?.h).toBe(4); // (24 + 12 + 12 + 200 + 2 * 8 + 4) / 80, rounded up
    expect(below.gridstackNode?.y).toBe(4);
    expect(gridStack.opts.staticGrid).toBe(true);
    expect(setStatic).not.toHaveBeenCalled();
    gridStack.destroy();
  });
});
