import { App, Notice, setIcon } from 'obsidian';
import { canAddBlock } from './blockLimit';
import { GridStack } from 'gridstack';
import { BlockInstance, IHomepagePlugin, LayoutConfig } from '../types';
import { BaseBlock } from '../blocks/BaseBlock';
import { BlockRegistry } from '../BlockRegistry';
import { newId } from '../utils/ids';
import { BlockSettingsModal } from '../modals/BlockSettingsModal';
import { RemoveBlockConfirmModal } from '../modals/RemoveBlockConfirmModal';

/**
 * Subset of GridLayout state and capabilities the edit-mode handle bar needs.
 * Mirrors the AutoHeightHost / LayoutPersisterHost pattern. Read at every
 * call so the handlers see live state, not values at construction.
 */
export interface EditHandleBarHost {
  readonly app: App;
  readonly plugin: IHomepagePlugin;
  readonly gridStack: GridStack | null;
  readonly gridEl: HTMLElement;
  /** Per-block render bookkeeping; consulted before opening settings to find the live block instance. */
  readonly blocks: Map<string, { block: BaseBlock | null; wrapper: HTMLElement }>;
  buildLayoutUpdate(blocks: BlockInstance[], extra?: { columns?: number }): LayoutConfig;
  emitLayout(layout: LayoutConfig): void;
  /** Re-render the whole grid (used after duplicate, settings save, swap, remove-empty). */
  triggerRerender(): void;
  /** Hint to scroll-into-view the just-added duplicate when the next render lands. */
  setLastAddedBlockId(id: string): void;
  readGridPositions(blocks: BlockInstance[]): BlockInstance[];
}

/**
 * Build the per-block edit-mode handle bar (drag handle, move up/down, duplicate,
 * settings, remove). Inserted before the block's header zone so the bar floats
 * above the block content and never participates in normal block layout.
 *
 * Duplicate, move and remove read `plugin.activeBlocks()` at click time rather
 * than trusting the render-time `instance` closure, so a block whose position
 * changed between render and click stays consistent on disk.
 */
export function attachEditHandleBar(
  host: EditHandleBarHost,
  wrapper: HTMLElement,
  instance: BlockInstance,
): void {
  const bar = wrapper.createDiv({ cls: 'block-handle-bar' });

  // Drag handle (left)
  const handle = bar.createDiv({ cls: 'block-move-handle' });
  setIcon(handle, 'grip-vertical');
  handle.setAttribute('role', 'img'); // announced with its label
  handle.setAttribute('aria-label', 'Drag to reorder');
  handle.setAttribute('title', 'Drag to reorder');

  // Move up / down (grouped next to drag handle for logical order)
  const moveUpBtn = bar.createEl('button', { cls: 'block-move-up-btn' });
  setIcon(moveUpBtn, 'chevron-up');
  moveUpBtn.setAttribute('aria-label', 'Move block up');
  moveUpBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    swapWithNeighbor(host, instance, 'up');
  });

  const moveDownBtn = bar.createEl('button', { cls: 'block-move-down-btn' });
  setIcon(moveDownBtn, 'chevron-down');
  moveDownBtn.setAttribute('aria-label', 'Move block down');
  moveDownBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    swapWithNeighbor(host, instance, 'down');
  });

  // Duplicate
  const dupBtn = bar.createEl('button', { cls: 'block-duplicate-btn' });
  setIcon(dupBtn, 'copy');
  dupBtn.setAttribute('aria-label', 'Duplicate block');
  dupBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    // Read current state from layout (not stale render-time closure)
    const current = host.plugin.activeBlocks().find(b => b.id === instance.id);
    if (!current || !canAddBlock(host.plugin.activeBlocks())) return;
    const clone: BlockInstance = {
      ...structuredClone(current),
      id: newId(),
      y: current.y + current.h,
    };
    const newBlocks = [...host.plugin.activeBlocks(), clone];
    host.setLastAddedBlockId(clone.id);
    host.emitLayout(host.buildLayoutUpdate(newBlocks));
    host.triggerRerender();
  });

  // Settings (right group)
  const settingsBtn = bar.createEl('button', { cls: 'block-settings-btn' });
  setIcon(settingsBtn, 'settings');
  settingsBtn.setAttribute('aria-label', 'Block settings');
  settingsBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const entry = host.blocks.get(instance.id);
    const opened = host.plugin.activeBlocks().find(b => b.id === instance.id);
    if (!entry || !opened) return;
    const block = entry.block ?? BlockRegistry.get(opened.type)?.create(host.app, opened, host.plugin);
    if (!block) return;
    if (!entry.block) block.load();
    const modal = new BlockSettingsModal(host.app, opened, block, draft => {
      const blocks = host.plugin.activeBlocks();
      const current = blocks.find(b => b.id === opened.id);
      if (!current || current.type !== opened.type || host.blocks.get(opened.id) !== entry) {
        new Notice('This block is no longer open. Copy your changes before closing settings.');
        return false;
      }
      const config = mergeSettings(opened.config, draft, current.config);
      if (!config) {
        new Notice('These settings changed elsewhere. Copy your changes and reopen the block settings.');
        return false;
      }
      host.emitLayout(host.buildLayoutUpdate(blocks.map(b => b === current ? { ...b, config } : b)));
      host.triggerRerender();
      return true;
    });
    const originalOnClose = modal.onClose.bind(modal);
    modal.onClose = () => {
      if (!entry.block) block.unload();
      originalOnClose();
    };
    modal.open();
  });

  // Remove (last — destructive action at the end)
  const removeBtn = bar.createEl('button', { cls: 'block-remove-btn' });
  setIcon(removeBtn, 'x');
  removeBtn.setAttribute('aria-label', 'Remove block');
  removeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    // Coalesce rapid clicks: while the confirm modal is up, ignore extra
    // clicks. Without this guard, double-clicking the X button could open
    // two confirm modals racing the same removeWidget+compact pair.
    if (removeBtn.hasAttribute('data-remove-pending')) return;
    removeBtn.setAttribute('data-remove-pending', '1');
    const label = (typeof instance.config._titleLabel === 'string' && instance.config._titleLabel.trim())
      ? instance.config._titleLabel.trim()
      : instance.type;
    const modal = new RemoveBlockConfirmModal(host.app, () => {
      removeBtn.removeAttribute('data-remove-pending');
      // Commit the removal and optional compaction before reading the surviving nodes.
      const gsItem = host.gridEl.querySelector<HTMLElement>(`[gs-id="${CSS.escape(instance.id)}"]`);
      if (gsItem && host.gridStack) {
        host.gridStack.batchUpdate();
        try {
          host.gridStack.removeWidget(gsItem);
          if (host.plugin.layout.compactLayout) host.gridStack.compact();
        } finally {
          host.gridStack.batchUpdate(false);
        }
      }
      const entry = host.blocks.get(instance.id);
      if (entry) {
        entry.block?.unload();
        host.blocks.delete(instance.id);
      }
      const remaining = host.plugin.activeBlocks().filter(b => b.id !== instance.id);
      host.emitLayout(host.buildLayoutUpdate(host.readGridPositions(remaining)));
      if (!remaining.length) host.triggerRerender();
    }, label);
    // Clear the pending flag on cancel/close as well, otherwise a user who
    // clicks X then dismisses can never click X again.
    const originalOnClose = modal.onClose.bind(modal);
    modal.onClose = () => {
      removeBtn.removeAttribute('data-remove-pending');
      originalOnClose();
    };
    modal.open();
  });

  // Insert handle bar before header zone
  const headerZone = wrapper.querySelector('.block-header-zone');
  if (headerZone) {
    wrapper.insertBefore(bar, headerZone);
  }
}

/** Merge only edited JSON fields. Never combine a provider with a concurrently changed key. */
function mergeSettings(
  original: BlockInstance['config'], draft: BlockInstance['config'], live: BlockInstance['config'],
): BlockInstance['config'] | null {
  if (original === live) return draft;
  const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
  const keys = new Set([...Object.keys(original), ...Object.keys(draft)]);
  const changed = [...keys].filter(key => !same(original[key], draft[key]));
  const credentials = ['provider', 'apiKey', 'apiKeyProvider'];
  if (credentials.some(key => changed.includes(key)) &&
      credentials.some(key => !same(original[key], live[key]))) return null;
  if (changed.some(key => !same(original[key], live[key]) && !same(draft[key], live[key]))) return null;
  const merged = { ...live, ...Object.fromEntries(changed.map(key => [key, draft[key]])) };
  for (const key of changed) if (!Object.hasOwn(draft, key)) delete merged[key];
  return merged;
}

/**
 * Swap a block's position with its nearest spatial neighbor in the given
 * direction. "Nearest" is by reading order: prior block (up) or next block
 * (down) in the y-then-x scan over activeBlocks. Clamps x so that x + w stays
 * within columns -- otherwise a wide block being moved next to a narrow one
 * would land outside the grid.
 */
function swapWithNeighbor(host: EditHandleBarHost, instance: BlockInstance, direction: 'up' | 'down'): void {
  const blocks = host.plugin.activeBlocks();
  const ordered = [...blocks].sort((a, b) => a.y - b.y || a.x - b.x);
  const index = ordered.findIndex(b => b.id === instance.id);
  const first = direction === 'up' ? index - 1 : index;
  const before = ordered[first];
  const after = ordered[first + 1];
  if (!before || !after) return;

  // Keep the outside edges of a same-row pair fixed, including any gap between them.
  const columns = host.plugin.activeColumns();
  const secondX = before.y === after.y ? after.x + after.w - before.w : after.x;
  ordered[first] = { ...after, x: Math.max(0, Math.min(before.x, columns - after.w)), y: before.y };
  ordered[first + 1] = { ...before, x: Math.max(0, Math.min(secondX, columns - before.w)), y: after.y };

  // A taller or wider neighbor can collide with later blocks. Resolve before saving.
  const bottom = new Array<number>(columns).fill(0);
  const placed = new Map<string, BlockInstance>();
  for (const b of ordered) {
    const y = Math.max(b.y, ...bottom.slice(b.x, b.x + b.w));
    bottom.fill(y + b.h, b.x, b.x + b.w);
    placed.set(b.id, y === b.y ? b : { ...b, y });
  }
  host.emitLayout(host.buildLayoutUpdate(blocks.map(b => placed.get(b.id) ?? b)));
  host.triggerRerender();
}
