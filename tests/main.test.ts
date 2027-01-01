import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Modal, Notice } from 'obsidian';
import type { App, PluginManifest, WorkspaceLeaf } from 'obsidian';
import { _resetDeviceKeyCache } from '../src/utils/apiKeyCrypto';
import HomepagePlugin, { commandTarget, homepageCommand, registerBlocks } from '../src/main';
import { HomepageView, VIEW_TYPE } from '../src/HomepageView';
import { BlockRegistry } from '../src/BlockRegistry';
import { BaseBlock } from '../src/blocks/BaseBlock';
import { AUTO_HEIGHT_ATTR } from '../src/grid/AutoHeight';
import { getDefaultLayout } from '../src/validation';
import type { BlockInstance, LayoutConfig } from '../src/types';

type Root = 'root' | 'floating';

/**
 * A workspace double that mirrors the Obsidian 1.13.7 behaviour openHomepage
 * depends on (app.js, Workspace.prototype):
 * - getLeaf('tab' | true) -> createLeafInTabGroup(): opens next to
 *   getMostRecentLeaf(), which searches the main area AND popout windows, and
 *   throws "No tab group found." when there is no leaf at all;
 * - an emptied main area is refilled with an empty tab only later
 *   (requestUpdateLayout is deferred), never inside the detach call.
 */
function makeWorkspace(initial: { type: string; root?: Root }[]) {
  let clock = 0;
  const rootSplit = { name: 'rootSplit' };
  const floatingSplit = { name: 'floatingSplit' };
  const leaves: FakeLeaf[] = [];

  class FakeLeaf {
    activeTime = ++clock;
    pinned = false;
    constructor(public type: string, public root: Root) {}
    get view() { return { getViewType: () => this.type }; }
    getRoot() { return this.root === 'root' ? rootSplit : floatingSplit; }
    async setViewState(state: { type: string }) { this.type = state.type; this.activeTime = ++clock; }
    setPinned(p: boolean) { this.pinned = p; }
    detach() {
      leaves.splice(leaves.indexOf(this), 1);
      if (!leaves.some(l => l.root === 'root')) {
        queueMicrotask(() => { if (!leaves.some(l => l.root === 'root')) leaves.push(new FakeLeaf('empty', 'root')); });
      }
    }
  }
  for (const l of initial) leaves.push(new FakeLeaf(l.type, l.root ?? 'root'));

  const mostRecent = (only?: Root) => leaves
    .filter(l => !only || l.root === only)
    .reduce<FakeLeaf | null>((best, l) => (!best || l.activeTime > best.activeTime ? l : best), null);

  const workspace = {
    rootSplit,
    floatingSplit,
    iterateAllLeaves: (cb: (l: FakeLeaf) => void) => { [...leaves].forEach(cb); },
    getLeavesOfType: (type: string) => leaves.filter(l => l.type === type),
    getMostRecentLeaf: (root?: unknown) => mostRecent(root === rootSplit ? 'root' : root === floatingSplit ? 'floating' : undefined),
    getLeaf: (newLeaf?: boolean | string) => {
      if (newLeaf === true || newLeaf === 'tab') {
        const anchor = mostRecent();
        if (!anchor) throw new Error('No tab group found.');
        const leaf = new FakeLeaf('empty', anchor.root);
        leaves.push(leaf);
        return leaf;
      }
      return mostRecent() ?? new FakeLeaf('empty', 'root');
    },
    revealLeaf: async (_leaf: FakeLeaf) => {},
    active: null as { leaf: FakeLeaf; focus: boolean } | null,
    setActiveLeaf(leaf: FakeLeaf, opts?: { focus?: boolean }) { this.active = { leaf, focus: opts?.focus ?? false }; },
  };
  const tabs = (root: Root = 'root') => leaves.filter(l => l.root === root).map(l => l.type);
  return { workspace, tabs, leaves };
}

function pluginWith(workspace: unknown): HomepagePlugin {
  const plugin = new HomepagePlugin({} as App, {} as PluginManifest);
  plugin.app = { workspace } as unknown as App;
  return plugin;
}

describe('openHomepage: Close all tabs', () => {
  it('leaves the homepage as the only tab when it was not open (M2)', async () => {
    const ws = makeWorkspace([{ type: 'markdown' }, { type: 'markdown' }, { type: 'markdown' }]);

    await pluginWith(ws.workspace).openHomepage('replace-all');
    await Promise.resolve();

    expect(ws.tabs()).toEqual([VIEW_TYPE]);
  });

  it('opens the homepage in the main window, not in the popout window used last', async () => {
    const ws = makeWorkspace([{ type: 'markdown' }, { type: 'markdown' }, { type: 'markdown', root: 'floating' }]);

    await pluginWith(ws.workspace).openHomepage('replace-all');
    await Promise.resolve();

    expect(ws.tabs('root')).toEqual([VIEW_TYPE]);
    expect(ws.tabs('floating')).toEqual(['markdown']);
  });

  it('closes the other tabs when the homepage is already open, e.g. restored at startup (M20)', async () => {
    const ws = makeWorkspace([{ type: 'markdown' }, { type: VIEW_TYPE }, { type: 'markdown' }]);

    await pluginWith(ws.workspace).openHomepage('replace-all');
    await Promise.resolve();

    expect(ws.tabs()).toEqual([VIEW_TYPE]);
  });
});

describe('openHomepage: an already open homepage (M64)', () => {
  it('becomes the active, focused tab', async () => {
    const ws = makeWorkspace([{ type: VIEW_TYPE }, { type: 'markdown' }]);

    await pluginWith(ws.workspace).openHomepage('retain');

    expect(ws.workspace.active?.leaf.type).toBe(VIEW_TYPE);
    expect(ws.workspace.active?.focus).toBe(true);
  });
});

describe('homepage commands (M69)', () => {
  it('are offered only while a homepage is open, and run on it', () => {
    const ran: string[] = [];
    let open: { id: string } | null = null;
    const check = homepageCommand(() => open, v => { ran.push(v.id); });

    expect(check(true)).toBe(false);
    expect(check(false)).toBe(false);
    open = { id: 'home' };
    expect(check(true)).toBe(true);
    expect(ran).toEqual([]);
    expect(check(false)).toBe(true);
    expect(ran).toEqual(['home']);
  });
});

describe('openHomepage: other modes', () => {
  it('Keep existing tabs only shows an already open homepage, closing nothing', async () => {
    const ws = makeWorkspace([{ type: 'markdown' }, { type: VIEW_TYPE }, { type: 'markdown' }]);

    await pluginWith(ws.workspace).openHomepage('retain');

    expect(ws.tabs()).toEqual(['markdown', VIEW_TYPE, 'markdown']);
  });
});

function fakeView(editing = false): HomepageView & { reloads: number } {
  const view = Object.create(HomepageView.prototype) as HomepageView & { reloads: number };
  view.reloads = 0;
  view.isEditing = () => editing;
  view.reload = async () => { view.reloads++; };
  return view;
}

/** A plugin whose data.json lives in `disk`, with the given homepage views open. */
function pluginWithDisk(initial: unknown, views: HomepageView[] = []) {
  let disk: unknown = structuredClone(initial);
  const writes: Record<string, string> = {};
  const plugin = new HomepagePlugin({} as App, {} as PluginManifest);
  plugin.app = {
    workspace: { getLeavesOfType: () => views.map(view => ({ view })) },
    vault: {
      configDir: '.obsidian',
      on: () => ({}),
      getAbstractFileByPath: () => null,
      adapter: {
        exists: async (path: string) => path.endsWith('/data.json') ? disk !== null : path in writes,
        read: async () => JSON.stringify(disk),
        write: async (path: string, data: string) => { writes[path] = data; },
      },
    },
  } as unknown as App;
  plugin.manifest = { id: 'homepage-blocks', dir: '.obsidian/plugins/homepage-blocks' } as PluginManifest;
  Object.assign(plugin, {
    loadData: async () => structuredClone(disk),
    saveData: async (data: unknown) => { disk = structuredClone(data); },
  });
  return { plugin, setDisk: (d: unknown) => { disk = structuredClone(d); }, disk: () => disk as LayoutConfig, writes };
}

describe('data.json changed on disk by another device (R3)', () => {
  it('loads the new layout and redraws the open homepages', async () => {
    const view = fakeView();
    const { plugin, setDisk } = pluginWithDisk(getDefaultLayout(), [view]);
    setDisk({ ...getDefaultLayout(), columns: 5 });

    await plugin.onExternalSettingsChange();

    expect(plugin.layout.columns).toBe(5);
    expect(view.reloads).toBe(1);
  });

  it('ignores the change event of its own last save', async () => {
    const view = fakeView();
    const { plugin } = pluginWithDisk(getDefaultLayout(), [view]);
    await plugin.saveLayout({ ...getDefaultLayout(), columns: 4 });
    const before = plugin.layout;

    await plugin.onExternalSettingsChange();

    expect(plugin.layout).toBe(before);
    expect(view.reloads).toBe(0);
  });

  it('keeps the layout of an open edit session', async () => {
    const view = fakeView(true);
    const { plugin, setDisk } = pluginWithDisk(getDefaultLayout(), [view]);
    setDisk({ ...getDefaultLayout(), columns: 5 });

    await plugin.onExternalSettingsChange();

    expect(plugin.layout.columns).toBe(3);
    expect(view.reloads).toBe(0);
  });

  it('keeps the loaded layout when the new file is not a layout, and backs the file up', async () => {
    const { plugin, setDisk, writes } = pluginWithDisk(getDefaultLayout());
    setDisk([1, 2, 3]);

    await plugin.onExternalSettingsChange();

    expect(plugin.layout.columns).toBe(3);
    expect(Object.keys(writes).some(p => p.includes('data.json.invalid'))).toBe(true);
  });

  it('keeps the loaded layout when data.json was deleted', async () => {
    const { plugin, setDisk } = pluginWithDisk(getDefaultLayout());
    plugin.layout = { ...getDefaultLayout(), columns: 4 };
    setDisk(null);

    await plugin.onExternalSettingsChange();

    expect(plugin.layout.columns).toBe(4);
  });
});

describe('embedded notes follow a rename while no block is mounted (R8)', () => {
  const embed = (id: string, filePath: string) => ({ id, type: 'embedded-note' as const, x: 0, y: 0, w: 1, h: 3, config: { filePath } });

  it('rewrites the path in desktop and mobile blocks and saves', async () => {
    const { plugin } = pluginWithDisk(getDefaultLayout());
    plugin.layout = { ...getDefaultLayout(), blocks: [embed('a', 'Old.md')], mobileBlocks: [embed('m', 'Old.md'), embed('n', 'Other.md')] };

    await plugin.followRename('Old.md', 'New.md');

    expect(plugin.layout.blocks[0].config.filePath).toBe('New.md');
    expect(plugin.layout.mobileBlocks.map(b => b.config.filePath)).toEqual(['New.md', 'Other.md']);
  });

  it('follows a renamed folder in folder settings (M55)', async () => {
    const { plugin } = pluginWithDisk(getDefaultLayout());
    plugin.layout = { ...getDefaultLayout(), blocks: [{ id: 'g', type: 'image-gallery', x: 0, y: 0, w: 3, h: 3, config: { folder: 'Pics' } }], mobileBlocks: [] };

    await plugin.followRename('Pics', 'Photos');

    expect(plugin.layout.blocks[0].config.folder).toBe('Photos');
  });
});

/** A real homepage view on `plugin`, opened in the document, as Obsidian opens one. */
function openRealView(plugin: HomepagePlugin): HomepageView {
  const view = new HomepageView({} as WorkspaceLeaf, plugin);
  (view as unknown as { app: App }).app = plugin.app;
  document.body.appendChild(view.contentEl);
  void view.onOpen();
  return view;
}

/** An auto-height block whose content measures 600 px: 9 rows instead of the stored 3. */
class TallBlock extends BaseBlock {
  render(el: HTMLElement): void {
    const body = el.createDiv();
    body.setAttribute(AUTO_HEIGHT_ATTR, '');
    Object.defineProperty(body, 'offsetHeight', { configurable: true, get: () => 600 });
  }
}

const block = (id: string, type: BlockInstance['type'], over: Partial<BlockInstance> = {}): BlockInstance =>
  ({ id, type, x: 0, y: 0, w: 1, h: 3, config: {}, ...over });
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe('homepage views and a layout synced from another device', () => {
  beforeEach(() => { document.body.empty(); registerBlocks(); });
  afterEach(() => { vi.restoreAllMocks(); });

  function editTextBlock() {
    const views: HomepageView[] = [];
    const local = { ...getDefaultLayout(), blocks: [block('s', 'static-text', { config: { content: 'original' } })] };
    const { plugin, disk } = pluginWithDisk(local, views);
    plugin.layout = local;
    const view = openRealView(plugin);
    views.push(view);
    view.toggleEditMode();
    const settings = () => {
      const open = vi.spyOn(Modal.prototype, 'open').mockImplementation(function (this: Modal) { this.onOpen(); });
      view.contentEl.querySelector<HTMLButtonElement>('.block-settings-btn')!.click();
      const root = open.mock.instances[0].contentEl;
      const save = () => [...root.querySelectorAll('button')].find(b => b.textContent === 'Save')!.click();
      const content = () => {
        [...root.querySelectorAll<HTMLElement>('.hp-settings-tab')].find(t => t.textContent === 'Content')!.click();
        return root.querySelector<HTMLTextAreaElement>('.static-text-settings-textarea')!;
      };
      return { root, save, content };
    };
    return { plugin, disk, view, settings };
  }

  it('starts block settings from the latest inline save, even in an older edit view', async () => {
    const { plugin, disk, view, settings } = editTextBlock();
    await plugin.updateBlockConfig('s', { content: 'saved elsewhere' });
    const modal = settings();
    expect(modal.content().value).toBe('saved elsewhere');
    modal.save();
    view.finishEditing();
    await view.onClose();
    expect(plugin.activeBlocks()[0].config.content).toBe('saved elsewhere');
    expect(disk().blocks[0].config.content).toBe('saved elsewhere');
  });

  it('merges a title change with a concurrent text save while the modal is open', async () => {
    const { plugin, view, settings } = editTextBlock();
    const { root, save } = settings();
    const title = root.querySelector<HTMLInputElement>('input[type=text]')!;
    title.value = 'My title';
    title.dispatchEvent(new Event('input'));
    await plugin.updateBlockConfig('s', { content: 'newer', _accentColor: '#112233', _gradientStart: '#222222', _gradientEnd: '#eeeeee' });
    save();
    expect(plugin.activeBlocks()[0].config).toMatchObject({
      _titleLabel: 'My title', content: 'newer', _accentColor: '#112233', _gradientStart: '#222222', _gradientEnd: '#eeeeee',
    });
    await view.onClose();
  });

  it('keeps the draft open and preserves live text if the same field changed twice', async () => {
    const { plugin, view, settings } = editTextBlock();
    const modal = settings();
    const field = modal.content();
    field.value = 'my draft';
    field.dispatchEvent(new Event('input'));
    await plugin.updateBlockConfig('s', { content: 'saved elsewhere' });
    modal.save();
    expect(plugin.activeBlocks()[0].config.content).toBe('saved elsewhere');
    expect(modal.root.contains(field)).toBe(true);
    expect(field.value).toBe('my draft');
    expect(Notice.messages.at(-1)).toMatch(/changed/i);
    await view.onClose();
  });

  it('shows the synced layout without writing back the positions it measures, so two running devices cannot rewrite each other forever', async () => {
    BlockRegistry.register({
      type: 'static-text', displayName: 'Text', defaultConfig: {}, defaultSize: { w: 1, h: 3 }, autoHeight: true,
      create: (app, instance, plugin) => new TallBlock(app, instance, plugin),
    });
    // happy-dom computes no padding: report the card's 12 px top and bottom.
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ paddingTop: '12px', paddingBottom: '12px', gap: '0px' } as CSSStyleDeclaration);
    const local = { ...getDefaultLayout(), blocks: [block('c', 'clock')], mobileBlocks: [] };
    const views: HomepageView[] = [];
    const { plugin, setDisk, disk } = pluginWithDisk(local, views);
    plugin.layout = structuredClone(local);
    views.push(openRealView(plugin));
    const remote = { ...getDefaultLayout(), blocks: [block('t', 'static-text'), block('below', 'clock', { y: 3 })], mobileBlocks: [] };
    setDisk(remote);

    await plugin.onExternalSettingsChange();
    await wait(150);

    const shown = views[0].contentEl.querySelector('[gs-id="t"]') as HTMLElement & { gridstackNode?: { h: number } };
    expect(shown.gridstackNode?.h).toBe(9); // measured and drawn here...
    expect(disk().blocks.map(b => b.y)).toEqual([0, 3]); // ...but not written back
  });

  it('keeps a Static Text draft that was open when the synced layout arrived (review focus 1)', async () => {
    const local = { ...getDefaultLayout(), blocks: [block('s', 'static-text', { config: { content: 'old' } })], mobileBlocks: [] };
    const views: HomepageView[] = [];
    const { plugin, setDisk } = pluginWithDisk(local, views);
    plugin.layout = structuredClone(local);
    views.push(openRealView(plugin));
    await wait(5);
    (views[0].contentEl.querySelector('.static-text-edit-btn') as HTMLButtonElement).click();
    (views[0].contentEl.querySelector('.static-text-inline-editor textarea') as HTMLTextAreaElement).value = 'typed here';
    setDisk({ ...local, columns: 5 });

    await plugin.onExternalSettingsChange();

    expect(plugin.layout.columns).toBe(5);
    expect(plugin.layout.blocks[0].config.content).toBe('typed here');
  });

  it('drops that draft when the other device changed the same text', async () => {
    const local = { ...getDefaultLayout(), blocks: [block('s', 'static-text', { config: { content: 'old' } })], mobileBlocks: [] };
    const views: HomepageView[] = [];
    const { plugin, setDisk } = pluginWithDisk(local, views);
    plugin.layout = structuredClone(local);
    views.push(openRealView(plugin));
    await wait(5);
    (views[0].contentEl.querySelector('.static-text-edit-btn') as HTMLButtonElement).click();
    (views[0].contentEl.querySelector('.static-text-inline-editor textarea') as HTMLTextAreaElement).value = 'typed here';
    setDisk({ ...local, blocks: [block('s', 'static-text', { config: { content: 'changed elsewhere' } })] });

    await plugin.onExternalSettingsChange();

    expect(plugin.layout.blocks[0].config.content).toBe('changed elsewhere');
  });

  it('keeps a rename that was followed during an edit session the user then discards (R8)', async () => {
    const local = { ...getDefaultLayout(), blocks: [block('e', 'embedded-note', { config: { filePath: 'Old.md' } })], mobileBlocks: [] };
    const views: HomepageView[] = [];
    const { plugin } = pluginWithDisk(local, views);
    plugin.layout = structuredClone(local);
    views.push(openRealView(plugin));

    views[0].toggleEditMode();
    await plugin.followRename('Old.md', 'New.md');
    (views[0].contentEl.querySelector('.toolbar-discard-btn') as HTMLButtonElement).click();

    expect(plugin.layout.blocks[0].config.filePath).toBe('New.md');
  });
});

describe('commandTarget (N22)', () => {
  const view = (editing: boolean) => ({ isEditing: () => editing });

  it('acts on the active homepage', () => {
    const a = view(false);
    const b = view(false);
    expect(commandTarget([a, b], b, false)).toBe(b);
  });

  it('adds a block to the homepage being edited, even when another one is active', () => {
    const editing = view(true);
    const active = view(false);
    expect(commandTarget([editing, active], active, true)).toBe(editing);
  });

  it('falls back to the edited homepage, then the first one', () => {
    const a = view(false);
    const b = view(true);
    expect(commandTarget([a, b], null, false)).toBe(b);
    expect(commandTarget([a], null, false)).toBe(a);
    expect(commandTarget([], null, false)).toBeNull();
  });
});

describe('data.json changed on disk: races and key-store failures', () => {
  beforeEach(() => { document.body.empty(); registerBlocks(); Notice.messages = []; });
  afterEach(() => { vi.restoreAllMocks(); });

  it('only applies the newest external notification if the first read finishes last', async () => {
    const view = fakeView();
    const { plugin, disk } = pluginWithDisk({ ...getDefaultLayout(), columns: 2 }, [view]);
    let release!: (value: LayoutConfig) => void;
    vi.spyOn(plugin, 'loadData').mockImplementationOnce(() => new Promise<LayoutConfig>(r => { release = r; }));
    const first = plugin.onExternalSettingsChange();
    await Promise.resolve();
    await plugin.onExternalSettingsChange();
    release({ ...getDefaultLayout(), columns: 4 });
    await first;
    expect(plugin.layout.columns).toBe(disk().columns);
    expect(view.reloads).toBe(1);
  });

  it('accepts a remote restore of the last local file after an intervening sync', async () => {
    const { plugin, setDisk, disk } = pluginWithDisk(getDefaultLayout());
    await plugin.saveLayout({ ...getDefaultLayout(), columns: 4 });
    const restored = disk();
    setDisk({ ...restored, columns: 5 });
    await plugin.onExternalSettingsChange();
    expect(plugin.layout.columns).toBe(5);
    setDisk(restored);
    await plugin.onExternalSettingsChange();
    expect(plugin.layout.columns).toBe(4);
  });

  it('keeps the previous layout and tells the user if the sync read rejects', async () => {
    const { plugin } = pluginWithDisk(getDefaultLayout());
    const before = plugin.layout;
    vi.spyOn(plugin, 'loadData').mockRejectedValueOnce(new Error('locked'));
    await plugin.onExternalSettingsChange();
    expect(plugin.layout).toBe(before);
    expect(Notice.messages.at(-1)).toMatch(/could not read/i);
  });

  it('keeps a layout saved here while the synced file was being read, so memory and disk agree', async () => {
    const local = { ...getDefaultLayout(), blocks: [block('c', 'clock')], mobileBlocks: [] };
    const { plugin, setDisk, disk } = pluginWithDisk(local);
    plugin.layout = structuredClone(local);
    setDisk({ ...local, columns: 5 });
    const read = plugin.loadData.bind(plugin);
    let first = true;
    plugin.loadData = async () => {
      const remote: unknown = await read();
      if (first) {
        first = false;
        void plugin.saveLayout({ ...local, columns: 4 }); // a drag or a setting lands meanwhile
      }
      return remote;
    };

    await plugin.onExternalSettingsChange();
    await wait(5);

    expect(plugin.layout.columns).toBe(4);
    expect(disk().columns).toBe(4);
  });

  it('does not write the old grid positions over the synced layout as the view reloads', async () => {
    BlockRegistry.register({
      type: 'static-text', displayName: 'Text', defaultConfig: {}, defaultSize: { w: 1, h: 3 }, autoHeight: true,
      create: (app, instance, plugin) => new TallBlock(app, instance, plugin),
    });
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ paddingTop: '12px', paddingBottom: '12px', gap: '0px' } as CSSStyleDeclaration);
    // This device's grid measures the text block and queues a save of the moved clock.
    const local = { ...getDefaultLayout(), blocks: [block('t', 'static-text'), block('below', 'clock', { y: 3 })], mobileBlocks: [] };
    const views: HomepageView[] = [];
    const { plugin, setDisk, disk } = pluginWithDisk(local, views);
    plugin.layout = structuredClone(local);
    views.push(openRealView(plugin));
    await wait(30); // measured, the 50 ms save still pending
    const remote = { ...local, columns: 4 };
    setDisk(remote);

    await plugin.onExternalSettingsChange();
    await wait(150);

    expect(disk().columns).toBe(4);
    expect(disk().blocks.map(b => b.y)).toEqual([0, 3]);
  });

  it('says so when a synced voice API key cannot be read right now', async () => {
    const previous = globalThis.indexedDB;
    globalThis.indexedDB = { open: () => { throw new Error('locked'); } } as unknown as IDBFactory;
    _resetDeviceKeyCache();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const local = { ...getDefaultLayout(), blocks: [block('c', 'clock')], mobileBlocks: [] };
    const { plugin, setDisk } = pluginWithDisk(local);
    plugin.layout = structuredClone(local);
    setDisk({ ...local, blocks: [block('v', 'voice-dictation', { config: { apiKey: 'enc:v1:AAAA:BBBB' } })] });

    await plugin.onExternalSettingsChange();

    globalThis.indexedDB = previous;
    _resetDeviceKeyCache();
    expect(Notice.messages.some(m => /API key could not be loaded/.test(m))).toBe(true);
  });
});

describe('data from a newer plugin version (M58)', () => {
  it('is written back to data.json where that version reads it', async () => {
    const future = { id: 'f', type: 'weather', x: 1, y: 0, w: 1, h: 3, config: {} };
    const { plugin, disk } = pluginWithDisk(getDefaultLayout());
    const layout = { ...getDefaultLayout(), blocks: [block('c', 'clock')], mobileBlocks: [], preserved: { blocks: [future], mobileBlocks: [], fields: { themeSync: 1 } } };

    await plugin.saveLayout(layout);

    const stored = disk() as unknown as Record<string, unknown>;
    expect((stored.blocks as { id: string }[]).map(b => b.id)).toEqual(['c', 'f']);
    expect(stored.themeSync).toBe(1);
    expect('preserved' in stored).toBe(false);
  });
});

describe('a Static Text save still queued when an edit session starts (M52)', () => {
  beforeEach(() => { document.body.empty(); registerBlocks(); });

  it('survives Discard', async () => {
    const local = { ...getDefaultLayout(), blocks: [block('s', 'static-text', { config: { content: 'old' } })], mobileBlocks: [] };
    const views: HomepageView[] = [];
    const { plugin } = pluginWithDisk(local, views);
    plugin.layout = structuredClone(local);
    views.push(openRealView(plugin));
    await wait(5);
    // A write still in flight (a drag, say) holds the save chain.
    const write = plugin.saveData.bind(plugin);
    let release: () => void = () => {};
    plugin.saveData = async (data: unknown) => { await new Promise<void>(r => { release = r; }); await write(data); };
    void plugin.saveLayout({ ...plugin.layout });
    const view = views[0];
    (view.contentEl.querySelector('.static-text-edit-btn') as HTMLButtonElement).click();
    (view.contentEl.querySelector('.static-text-inline-editor textarea') as HTMLTextAreaElement).value = 'new';
    (view.contentEl.querySelector('.inline-edit-save') as HTMLButtonElement).click(); // queued behind the write

    view.toggleEditMode();
    plugin.saveData = write;
    release();
    await wait(10);
    (view.contentEl.querySelector('.toolbar-discard-btn') as HTMLButtonElement).click();

    expect(plugin.layout.blocks[0].config.content).toBe('new');
  });
});

describe('block names (M101)', () => {
  it('uses sentence case for Vault search', () => {
    registerBlocks();
    expect(BlockRegistry.get('vault-search')?.displayName).toBe('Vault search');
  });
});

describe('the save path (M121)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    _resetDeviceKeyCache();
  });

  it('reports the individual failed save and still executes the next queued write', async () => {
    const { plugin, disk } = pluginWithDisk(getDefaultLayout());
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(plugin, 'saveData').mockRejectedValueOnce(new Error('disk full'));
    const first = plugin.saveLayout({ ...getDefaultLayout(), columns: 4 });
    const second = plugin.saveLayout({ ...getDefaultLayout(), columns: 5 });
    expect(await Promise.all([first, second])).toEqual(['failed', 'saved']);
    expect(disk().columns).toBe(5);
  });

  it.each(['reject', 'unreadable'])('does not replace a voice key when the prior read fails (%s)', async mode => {
    const previous = { ...getDefaultLayout(), blocks: [block('v', 'voice-dictation', { config: { apiKey: 'enc:v1:AAAA:BBBB' } })] };
    const { plugin, disk } = pluginWithDisk(previous);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const read = vi.spyOn(plugin, 'loadData');
    if (mode === 'reject') read.mockRejectedValueOnce(new Error('locked'));
    else read.mockResolvedValueOnce(undefined);
    const next = { ...previous, blocks: [block('v', 'voice-dictation', { config: { apiKey: 'test-new' } })] };
    expect(await plugin.saveLayout(next)).toBe('failed');
    expect(disk()).toEqual(previous);
    expect(plugin.layout).toBe(next);
  });

  it('warns once when a new key stays in memory and retries on a later save', async () => {
    _resetDeviceKeyCache();
    Notice.messages = [];
    vi.stubGlobal('indexedDB', undefined);
    const { plugin, disk } = pluginWithDisk(null);
    const next = { ...getDefaultLayout(), blocks: [block('v', 'voice-dictation', { config: { apiKey: 'test-in-memory' } })] };
    expect(await plugin.saveLayout(next)).toBe('key-not-saved');
    expect(await plugin.saveLayout(next)).toBe('key-not-saved');
    expect(disk().blocks[0].config.apiKey).toBe('');
    expect(Notice.messages.filter(m => /key.*only.*memory/i.test(m))).toHaveLength(1);
    vi.unstubAllGlobals();
    expect(await plugin.saveLayout(plugin.layout)).toBe('saved');
    expect(disk().blocks[0].config.apiKey).toMatch(/^enc:v1:/);
  });

  it('writes nothing while a broken data.json could not be backed up, and resumes once it is', async () => {
    Notice.messages = [];
    const { plugin, disk } = pluginWithDisk({ ...getDefaultLayout(), columns: 3 });
    let allowed = false;
    (plugin as unknown as { dataGuard: unknown }).dataGuard = {
      allowWrite: async () => (allowed ? { allowed: true, backupPath: '.obsidian/plugins/homepage-blocks/data.json.invalid' } : { allowed: false, backupPath: null }),
    };

    expect(await plugin.saveLayout({ ...getDefaultLayout(), columns: 5 })).toBe('blocked');
    expect(disk().columns).toBe(3);

    allowed = true;
    await plugin.saveLayout({ ...getDefaultLayout(), columns: 4 });
    expect(disk().columns).toBe(4);
    expect(Notice.messages.some(m => /data\.json\.invalid/.test(m))).toBe(true);
  });

  it('writes saves in the order they were made, a slow write included', async () => {
    const { plugin, disk } = pluginWithDisk(getDefaultLayout());
    const write = plugin.saveData.bind(plugin);
    let calls = 0;
    plugin.saveData = async (data: unknown) => {
      const delay = calls++ === 0 ? 30 : 0; // the first write is slow
      await new Promise(resolve => setTimeout(resolve, delay));
      await write(data);
    };

    void plugin.saveLayout({ ...getDefaultLayout(), columns: 4 });
    await plugin.saveLayout({ ...getDefaultLayout(), columns: 5 });
    await new Promise(resolve => setTimeout(resolve, 60)); // and the slow one, wherever it lands

    expect(disk().columns).toBe(5);
  });
});

describe('a rename while a homepage is open (after docs pass)', () => {
  it('redraws the views not being edited, so mounted blocks read the new paths', async () => {
    const shown = fakeView();
    const editing = fakeView(true);
    const local = { ...getDefaultLayout(), blocks: [block('g', 'image-gallery', { config: { folder: 'Photos' } })], mobileBlocks: [] };
    const { plugin } = pluginWithDisk(local, [shown, editing]);
    plugin.layout = structuredClone(local);
    editing.mapEditSnapshot = () => {};

    await plugin.followRename('Photos', 'Pictures');

    expect(plugin.layout.blocks[0].config.folder).toBe('Pictures');
    expect(shown.reloads).toBe(1);
    expect(editing.reloads).toBe(0);
  });
});
