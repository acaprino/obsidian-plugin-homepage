import { describe, it, expect } from 'vitest';
import {
  DEFAULT_LAYOUT_DATA,
  MAX_BLOCKS,
  getDefaultLayout,
  isLayoutPriority,
  isOpenMode,
  isResponsiveMode,
  isValidBlockInstance,
  migrateBlockInstance,
  toStoredLayout,
  validateBlocks,
  validateLayout,
} from '../src/validation';
import type { BlockInstance } from '../src/types';

// Tiny factory — the defaults cover every block-shape requirement so tests can
// assert on a single dimension at a time.
function block(overrides: Partial<BlockInstance> = {}): BlockInstance {
  return {
    id: 'b1',
    type: 'clock',
    x: 0,
    y: 0,
    w: 1,
    h: 3,
    config: {},
    ...overrides,
  };
}

describe('type guards', () => {
  it('accepts valid open-mode strings only', () => {
    for (const m of ['replace-all', 'replace-last', 'retain']) expect(isOpenMode(m)).toBe(true);
    for (const bad of ['', 'replace', 'RETAIN', 42, null, undefined]) expect(isOpenMode(bad)).toBe(false);
  });

  it('accepts only "row" as a layout priority', () => {
    expect(isLayoutPriority('row')).toBe(true);
    for (const bad of ['column', '', 'ROW', null]) expect(isLayoutPriority(bad)).toBe(false);
  });

  it('accepts only "unified" and "separate" responsive modes', () => {
    expect(isResponsiveMode('unified')).toBe(true);
    expect(isResponsiveMode('separate')).toBe(true);
    for (const bad of ['', 'both', 42]) expect(isResponsiveMode(bad)).toBe(false);
  });
});

describe('isValidBlockInstance', () => {
  it('accepts a minimal well-formed block', () => {
    expect(isValidBlockInstance(block())).toBe(true);
  });

  it('rejects a block with a non-URL-safe id', () => {
    expect(isValidBlockInstance(block({ id: 'has spaces' }))).toBe(false);
    expect(isValidBlockInstance(block({ id: '../escape' }))).toBe(false);
    expect(isValidBlockInstance(block({ id: 'emoji\u{1F600}' }))).toBe(false);
  });

  it('rejects a block with an unknown type', () => {
    expect(isValidBlockInstance(block({ type: 'not-a-real-type' as never }))).toBe(false);
  });

  it.each([
    ['negative x', { x: -1 }],
    ['negative y', { y: -1 }],
    ['zero width', { w: 0 }],
    ['zero height', { h: 0 }],
    ['NaN width', { w: Number.NaN }],
    ['Infinity height', { h: Number.POSITIVE_INFINITY }],
  ])('rejects %s', (_label, overrides) => {
    expect(isValidBlockInstance(block(overrides as Partial<BlockInstance>))).toBe(false);
  });

  it('rejects a block whose config is null, an array, or a primitive', () => {
    expect(isValidBlockInstance(block({ config: null as unknown as Record<string, unknown> }))).toBe(false);
    expect(isValidBlockInstance(block({ config: [] as unknown as Record<string, unknown> }))).toBe(false);
    expect(isValidBlockInstance(block({ config: 'config' as unknown as Record<string, unknown> }))).toBe(false);
  });

  it('rejects non-objects', () => {
    for (const bad of [null, undefined, 42, 'block', []]) expect(isValidBlockInstance(bad)).toBe(false);
  });
});

describe('migrateBlockInstance', () => {
  it('migrates legacy col/row/colSpan/rowSpan to x/y/w/h', () => {
    const migrated = migrateBlockInstance({
      id: 'b', type: 'clock', col: 2, row: 3, colSpan: 2, rowSpan: 4, config: {},
    });
    expect(migrated).toMatchObject({ x: 1, y: 2, w: 2, h: 4 });
    expect('col' in migrated).toBe(false);
    expect('row' in migrated).toBe(false);
    expect('colSpan' in migrated).toBe(false);
    expect('rowSpan' in migrated).toBe(false);
  });

  it('clamps a legacy col/row of 0 to x/y=0 (not -1) so the block survives validation', () => {
    const migrated = migrateBlockInstance({ id: 'b', type: 'clock', col: 0, row: 0, config: {} });
    expect(migrated).toMatchObject({ x: 0, y: 0 });
    // Round-trip through validateBlocks: previously col:0 -> x:-1 failed the
    // x>=0 guard and the block was silently dropped.
    const out = validateBlocks(
      [{ id: 'b', type: 'clock', col: 0, row: 0, colSpan: 1, rowSpan: 1, config: {} }],
      3, [],
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ x: 0, y: 0, w: 1, h: 1 });
  });

  it('renames the legacy tag-grid type to button-grid', () => {
    expect(migrateBlockInstance({ type: 'tag-grid', config: {} }).type).toBe('button-grid');
  });

  it('splits the legacy _transparent flag into _showBorder + _showBackground (inverted)', () => {
    const migrated = migrateBlockInstance({
      type: 'clock', config: { _transparent: true },
    });
    const cfg = migrated.config as Record<string, unknown>;
    expect(cfg._showBorder).toBe(false);
    expect(cfg._showBackground).toBe(false);
    expect(cfg._transparent).toBeUndefined();
  });

  it.each([
    ['_hideTitle', '_showTitle'],
    ['_hideBorder', '_showBorder'],
    ['_hideBackground', '_showBackground'],
    ['_hideHeaderAccent', '_showHeaderAccent'],
  ])('migrates legacy %s: true to %s: false', (hideKey, showKey) => {
    const migrated = migrateBlockInstance({
      type: 'clock', config: { [hideKey]: true },
    });
    const cfg = migrated.config as Record<string, unknown>;
    expect(cfg[showKey]).toBe(false);
    expect(hideKey in cfg).toBe(false);
  });

  it('drops legacy _hideX: false without setting _showX (absent = shown)', () => {
    const migrated = migrateBlockInstance({
      type: 'clock', config: { _hideTitle: false, _hideBorder: false },
    });
    const cfg = migrated.config as Record<string, unknown>;
    expect('_hideTitle' in cfg).toBe(false);
    expect('_hideBorder' in cfg).toBe(false);
    expect('_showTitle' in cfg).toBe(false);
    expect('_showBorder' in cfg).toBe(false);
  });

  it('does not overwrite an explicit _showX when migrating _hideX', () => {
    const migrated = migrateBlockInstance({
      type: 'clock', config: { _hideTitle: true, _showTitle: true },
    });
    const cfg = migrated.config as Record<string, unknown>;
    expect(cfg._showTitle).toBe(true);
    expect('_hideTitle' in cfg).toBe(false);
  });

  it('migrates quotes-list hideAccentBar: true to showAccentBar: false', () => {
    const migrated = migrateBlockInstance({
      type: 'quotes-list', config: { hideAccentBar: true },
    });
    const cfg = migrated.config as Record<string, unknown>;
    expect(cfg.showAccentBar).toBe(false);
    expect('hideAccentBar' in cfg).toBe(false);
  });

  it('migrates voice-dictation whisperApiKey/whisperLanguage to apiKey/language', () => {
    const migrated = migrateBlockInstance({
      type: 'voice-dictation',
      config: { whisperApiKey: 'sk-secret', whisperLanguage: 'en' },
    });
    const cfg = migrated.config as Record<string, unknown>;
    expect(cfg.apiKey).toBe('sk-secret');
    expect(cfg.apiKeyProvider).toBe('whisper');
    expect(cfg.language).toBe('en');
    expect(cfg.whisperApiKey).toBeUndefined();
    expect(cfg.whisperLanguage).toBeUndefined();
  });

  it('does not overwrite an existing apiKey when migrating whisperApiKey', () => {
    const migrated = migrateBlockInstance({
      type: 'voice-dictation',
      config: { whisperApiKey: 'old', apiKey: 'new' },
    });
    expect((migrated.config as Record<string, unknown>).apiKey).toBe('new');
  });

  it('clamps out-of-range button-grid columns', () => {
    const migrated = migrateBlockInstance({
      type: 'button-grid',
      config: { columns: 7 },
    });
    expect((migrated.config as Record<string, unknown>).columns).toBe(3);
  });

  it('drops customCss from any block type other than button-grid', () => {
    const migrated = migrateBlockInstance({
      type: 'clock',
      config: { customCss: 'body{display:none}' },
    });
    expect('customCss' in (migrated.config as Record<string, unknown>)).toBe(false);
  });

  it('keeps customCss on button-grid blocks', () => {
    const migrated = migrateBlockInstance({
      type: 'button-grid',
      config: { customCss: '--hp-btn-color: red' },
    });
    expect((migrated.config as Record<string, unknown>).customCss).toBe('--hp-btn-color: red');
  });

  it('migrates legacy title to _titleLabel (non-empty case)', () => {
    const migrated = migrateBlockInstance({
      type: 'clock',
      config: { title: 'My Clock' },
    });
    const cfg = migrated.config as Record<string, unknown>;
    expect(cfg._titleLabel).toBe('My Clock');
    expect(cfg.title).toBeUndefined();
  });

  it('sets _showTitle: false when migrating html/static-text with an empty title', () => {
    const html = migrateBlockInstance({ type: 'html', config: { title: '' } });
    expect((html.config as Record<string, unknown>)._showTitle).toBe(false);
    const text = migrateBlockInstance({ type: 'static-text', config: { title: '' } });
    expect((text.config as Record<string, unknown>)._showTitle).toBe(false);
  });

  it('is idempotent — migrate(migrate(x)) deep-equals migrate(x)', () => {
    const inputs = [
      { id: 'b', type: 'tag-grid', col: 1, row: 2, colSpan: 3, rowSpan: 4, config: { _transparent: true } },
      { id: 'b', type: 'voice-dictation', config: { whisperApiKey: 'k', whisperLanguage: 'en' } },
      { id: 'b', type: 'button-grid', x: 0, y: 0, w: 1, h: 1, config: { columns: 5, customCss: 'x' } },
      { id: 'b', type: 'html', x: 0, y: 0, w: 1, h: 1, config: { title: '' } },
    ];
    for (const raw of inputs) {
      const once = migrateBlockInstance({ ...raw } as Record<string, unknown>);
      const twice = migrateBlockInstance({ ...once });
      expect(twice).toStrictEqual(once);
    }
  });
});

describe('validateBlocks', () => {
  it('returns defaults when given a non-array', () => {
    const defaults: BlockInstance[] = [block()];
    expect(validateBlocks(null, 3, defaults)).toBe(defaults);
    expect(validateBlocks({}, 3, defaults)).toBe(defaults);
    expect(validateBlocks('blocks', 3, defaults)).toBe(defaults);
  });

  it('filters out invalid blocks', () => {
    const result = validateBlocks(
      [block({ id: 'a' }), { id: 'bad spaces' }, block({ id: 'c' })],
      3,
      [],
    );
    expect(result.map(b => b.id)).toEqual(['a', 'c']);
  });

  it(`caps the array at MAX_BLOCKS=${MAX_BLOCKS}`, () => {
    const many = Array.from({ length: MAX_BLOCKS + 50 }, (_, i) => block({ id: 'b' + i }));
    expect(validateBlocks(many, 3, []).length).toBe(MAX_BLOCKS);
  });

  it('clamps width + x so the block fits inside the column count', () => {
    const [out] = validateBlocks(
      [block({ w: 10, x: 20 })],
      3,
      [],
    );
    expect(out.w).toBeLessThanOrEqual(3);
    expect(out.x).toBeGreaterThanOrEqual(0);
    expect(out.x + out.w).toBeLessThanOrEqual(3);
  });

  it('reports the count of dropped invalid blocks via onInvalidDropped (M3)', () => {
    let dropped = 0;
    const result = validateBlocks(
      [block({ id: 'a' }), { id: 'bad spaces' }, { type: 'nope' }, block({ id: 'd' })],
      3,
      [],
      (n) => { dropped += n; },
    );
    expect(result.map(b => b.id)).toEqual(['a', 'd']);
    expect(dropped).toBe(2);
  });

  it('does NOT report a drop when only the id dedup trims (M3)', () => {
    let called = false;
    // dedup: two valid blocks sharing an id is intentional trimming, not corruption.
    validateBlocks([block({ id: 'dup' }), block({ id: 'dup' })], 3, [], () => { called = true; });
    expect(called).toBe(false);
  });

  it('reports the blocks past MAX_BLOCKS, so their loss gets a backup and a Notice (M8)', () => {
    let dropped = 0;
    const many = Array.from({ length: MAX_BLOCKS + 5 }, (_, i) => block({ id: 'b' + i }));
    validateBlocks(many, 3, [], (n) => { dropped += n; });
    expect(dropped).toBe(5);
  });
});

describe('validateLayout', () => {
  it('returns a fresh defaults clone for non-objects', () => {
    for (const bad of [null, undefined, 42, '', []]) {
      const result = validateLayout(bad);
      expect(result).toStrictEqual(DEFAULT_LAYOUT_DATA);
      // Must be a fresh clone — mutating the result must not poison the template.
      expect(result).not.toBe(DEFAULT_LAYOUT_DATA);
    }
  });

  it('drops fields of the wrong type back to defaults', () => {
    const result = validateLayout({
      columns: 'three',
      layoutPriority: 'invalid',
      responsiveMode: 42,
      openMode: 'nope',
      manualOpenMode: null,
      pin: 'true',
      showScrollbar: 0,
      blocks: 'not an array',
    });
    expect(result.columns).toBe(DEFAULT_LAYOUT_DATA.columns);
    expect(result.layoutPriority).toBe('row');
    expect(result.responsiveMode).toBe(DEFAULT_LAYOUT_DATA.responsiveMode);
    expect(result.openMode).toBe(DEFAULT_LAYOUT_DATA.openMode);
    expect(result.manualOpenMode).toBe(DEFAULT_LAYOUT_DATA.manualOpenMode);
    expect(result.pin).toBe(DEFAULT_LAYOUT_DATA.pin);
    expect(result.showScrollbar).toBe(DEFAULT_LAYOUT_DATA.showScrollbar);
  });

  it('migrates legacy hideScrollbar: true to showScrollbar: false', () => {
    expect(validateLayout({ hideScrollbar: true }).showScrollbar).toBe(false);
    expect(validateLayout({ hideScrollbar: false }).showScrollbar).toBe(true);
  });

  it('reports per-block corruption across both platform arrays via onBlocksDropped (M3)', () => {
    let dropped = 0;
    validateLayout(
      {
        blocks: [block({ id: 'ok1' }), { id: 'bad id with spaces' }],
        mobileBlocks: [{ type: 'not-a-real-type' }, block({ id: 'ok2' })],
      },
      undefined,
      (n) => { dropped += n; },
    );
    expect(dropped).toBe(2); // one bad desktop block + one bad mobile block
  });

  it.each([
    ['a string', 'oops'],
    ['a number', 5],
    ['true', true],
  ])('drops a block whose config is %s through the per-block path instead of throwing (RF-R5)', (_label, badConfig) => {
    let dropped = 0;
    const out = validateLayout(
      { blocks: [block({ id: 'ok1' }), { ...block({ id: 'bad1' }), config: badConfig }] },
      undefined,
      (n) => { dropped += n; },
    );
    expect(out.blocks.map(b => b.id)).toEqual(['ok1']);
    expect(dropped).toBe(1);
  });

  it('does NOT fire onBlocksDropped for a clean layout (M3)', () => {
    let called = false;
    validateLayout(
      { blocks: [block({ id: 'ok1' })], mobileBlocks: [] },
      undefined,
      () => { called = true; },
    );
    expect(called).toBe(false);
  });

  it('does NOT fire onBlocksDropped when blocks is a non-array (top-level case, not per-block)', () => {
    let called = false;
    validateLayout({ blocks: 'nope' }, undefined, () => { called = true; });
    expect(called).toBe(false);
  });

  it.each([
    ['blocks', { blocks: 'nope' }],
    ['mobileBlocks', { blocks: [], mobileBlocks: { a: 1 } }],
  ])('reports a %s field that is present but not an array as top-level corruption', (_field, raw) => {
    let reported = 0;
    validateLayout(raw, () => { reported++; });
    expect(reported).toBe(1);
  });

  it('does not report an absent or null blocks field (a first install or an old file)', () => {
    let reported = 0;
    validateLayout({ columns: 3 }, () => { reported++; });
    validateLayout({ blocks: null, mobileBlocks: null }, () => { reported++; });
    expect(reported).toBe(0);
  });

  it('prefers new showScrollbar over legacy hideScrollbar when both are present', () => {
    expect(validateLayout({ showScrollbar: true, hideScrollbar: true }).showScrollbar).toBe(true);
  });

  it('only accepts columns in {2,3,4,5}', () => {
    expect(validateLayout({ columns: 1 }).columns).toBe(DEFAULT_LAYOUT_DATA.columns);
    expect(validateLayout({ columns: 6 }).columns).toBe(DEFAULT_LAYOUT_DATA.columns);
    expect(validateLayout({ columns: 4 }).columns).toBe(4);
  });

  it('only accepts mobileColumns in {1,2,3}', () => {
    expect(validateLayout({ mobileColumns: 0 }).mobileColumns).toBe(DEFAULT_LAYOUT_DATA.mobileColumns);
    expect(validateLayout({ mobileColumns: 5 }).mobileColumns).toBe(DEFAULT_LAYOUT_DATA.mobileColumns);
    expect(validateLayout({ mobileColumns: 2 }).mobileColumns).toBe(2);
  });

  it('accepts a round-trip default layout unchanged', () => {
    const defaults = getDefaultLayout();
    expect(validateLayout(defaults)).toStrictEqual(defaults);
  });

  describe('separate startup overrides', () => {
    it('defaults separateStartup to false and drops a non-boolean back to default', () => {
      expect(validateLayout({}).separateStartup).toBe(false);
      expect(validateLayout({ separateStartup: 'yes' }).separateStartup).toBe(false);
      expect(validateLayout({ separateStartup: true }).separateStartup).toBe(true);
    });

    it('defaults missing mobile startup overrides to the resolved desktop value', () => {
      // A data.json written before this feature has no mobile* startup keys; the
      // mobile overrides must mirror the desktop settings so behaviour is unchanged.
      const result = validateLayout({
        openOnStartup: true,
        openMode: 'replace-all',
        manualOpenMode: 'replace-last',
        openWhenEmpty: true,
        pin: true,
      });
      expect(result.mobileOpenOnStartup).toBe(true);
      expect(result.mobileOpenMode).toBe('replace-all');
      expect(result.mobileManualOpenMode).toBe('replace-last');
      expect(result.mobileOpenWhenEmpty).toBe(true);
      expect(result.mobilePin).toBe(true);
    });

    it('preserves explicit mobile startup overrides independent of desktop', () => {
      const result = validateLayout({
        openOnStartup: true,
        openMode: 'replace-all',
        pin: true,
        mobileOpenOnStartup: false,
        mobileOpenMode: 'retain',
        mobilePin: false,
      });
      expect(result.openOnStartup).toBe(true);
      expect(result.mobileOpenOnStartup).toBe(false);
      expect(result.openMode).toBe('replace-all');
      expect(result.mobileOpenMode).toBe('retain');
      expect(result.pin).toBe(true);
      expect(result.mobilePin).toBe(false);
    });

    it('drops invalid mobile open modes back to the desktop value', () => {
      const result = validateLayout({ openMode: 'replace-all', mobileOpenMode: 'nope' });
      expect(result.mobileOpenMode).toBe('replace-all');
    });

    it('is a fixed point once mobile* fields are materialized from divergent desktop values', () => {
      // The generic fixed-point test only feeds inputs where mobile*===desktop===default.
      // This locks the feature's real round trip: pass 1 materializes the absent
      // mobile* keys (mirroring divergent desktop startup), pass 2 must take the
      // explicit-r.mobileX branch and NOT re-default. The load->resave funnel
      // (main.ts) re-saves the validated layout on every load, so a non-fixed-point
      // here would silently rewrite data.json on each launch.
      const inputs: unknown[] = [
        { openOnStartup: true, openMode: 'replace-all', manualOpenMode: 'replace-last', openWhenEmpty: true, pin: true },
        { openMode: 'replace-all', mobileOpenMode: 'retain', openOnStartup: true, mobileOpenOnStartup: false },
        { separateStartup: true, openOnStartup: true, openMode: 'replace-all', pin: true },
      ];
      for (const raw of inputs) {
        const once = validateLayout(raw);
        expect(validateLayout(once)).toStrictEqual(once);
      }
    });
  });

  it('is a fixed point (validateLayout ∘ validateLayout = validateLayout)', () => {
    // This is the contract the plugin relies on: on every load we validate and
    // immediately re-save, so a non-idempotent validator would corrupt data.json.
    const inputs: unknown[] = [
      null,
      {},
      { columns: 4, blocks: [] },
      getDefaultLayout(),
      {
        columns: 3,
        blocks: [
          { id: 'ok', type: 'clock', x: 0, y: 0, w: 1, h: 1, config: {} },
          { id: 'bad spaces', type: 'clock', x: 0, y: 0, w: 1, h: 1, config: {} },
          { id: 'legacy', type: 'tag-grid', col: 2, row: 2, colSpan: 1, rowSpan: 1, config: { _transparent: true } },
        ],
      },
    ];
    for (const raw of inputs) {
      const once = validateLayout(raw);
      const twice = validateLayout(once);
      expect(twice).toStrictEqual(once);
    }
  });

  it('migrates legacy blocks via validateBlocks', () => {
    const result = validateLayout({
      columns: 3,
      blocks: [{
        id: 'legacy',
        type: 'tag-grid',
        col: 2, row: 1, colSpan: 2, rowSpan: 2,
        config: { _transparent: true },
      }],
    });
    expect(result.blocks).toHaveLength(1);
    const b = result.blocks[0];
    expect(b.type).toBe('button-grid');
    expect(b.x).toBe(1);
    expect(b.y).toBe(0);
    expect(b.config._showBorder).toBe(false);
  });
});

describe('validateBlocks optional fields (N19)', () => {
  const raw = (over: Record<string, unknown>) => [{ id: 'a', type: 'clock', x: 0, y: 0, w: 1, h: 3, config: {}, ...over }];

  it('drops a non-number _expandedH, which expand would otherwise write into h', () => {
    const [b] = validateBlocks(raw({ collapsed: true, _expandedH: '9' }), 3, []);
    expect(b.collapsed).toBe(true);
    expect('_expandedH' in b).toBe(false);
  });

  it('keeps a valid _expandedH as a whole number of rows', () => {
    const [b] = validateBlocks(raw({ collapsed: true, _expandedH: 4.6 }), 3, []);
    expect(b._expandedH).toBe(5);
  });

  it('drops a non-boolean collapsed and top-level keys nothing reads', () => {
    const [b] = validateBlocks(raw({ collapsed: 'yes', note: 'x' }), 3, []);
    expect(Object.keys(b).sort()).toEqual(['config', 'h', 'id', 'type', 'w', 'x', 'y']);
  });

  it('stays idempotent', () => {
    const once = validateBlocks(raw({ collapsed: true, _expandedH: 4 }), 3, []);
    expect(validateBlocks(once, 3, [])).toStrictEqual(once);
  });
});

describe('blocks and fields from a newer plugin version (M58)', () => {
  const known = { id: 'k', type: 'clock', x: 0, y: 0, w: 1, h: 3, config: {} };
  const future = { id: 'f', type: 'weather', x: 1, y: 0, w: 1, h: 3, config: { city: 'Rome' } };

  it('keeps a well-formed block of an unknown type, unrendered, without reporting a loss', () => {
    let dropped = 0;
    const out = validateLayout({ blocks: [known, future] }, undefined, (n) => { dropped += n; });

    expect(out.blocks.map(b => b.id)).toEqual(['k']);
    expect(out.preserved?.blocks).toEqual([future]);
    expect(dropped).toBe(0);
  });

  it('keeps unknown top-level fields', () => {
    const out = validateLayout({ blocks: [known], themeSync: { on: true } });
    expect(out.preserved?.fields).toEqual({ themeSync: { on: true } });
  });

  it('stays idempotent', () => {
    const once = validateLayout({ blocks: [known, future], mobileBlocks: [future], themeSync: 1 });
    expect(validateLayout(once)).toStrictEqual(once);
  });

  it('writes them back where the newer version reads them', () => {
    const out = toStoredLayout(validateLayout({ blocks: [known, future], mobileBlocks: [future], themeSync: 1 }));

    expect('preserved' in out).toBe(false);
    expect((out.blocks as { id: string }[]).map(b => b.id)).toEqual(['k', 'f']);
    expect((out.mobileBlocks as { id: string }[]).map(b => b.id)).toEqual(['f']);
    expect(out.themeSync).toBe(1);
  });
});

describe('default layout Quick actions (M95)', () => {
  it('ships no button that does nothing when clicked', () => {
    const grid = getDefaultLayout().blocks.find(b => b.type === 'button-grid');
    const items = (grid?.config.items ?? []) as { link?: string }[];
    expect(items.filter(i => !i.link)).toEqual([]);
  });
});

describe('validateBlocks id dedup (M127)', () => {
  it('keeps the first block of each id', () => {
    const out = validateBlocks([block({ id: 'a', x: 0 }), block({ id: 'b' }), block({ id: 'a', x: 1 })], 3, []);
    expect(out.map(b => b.id)).toEqual(['a', 'b']);
    expect(out[0].x).toBe(0);
  });

  it('dedups the desktop and the mobile arrays each on its own', () => {
    const dup = [block({ id: 'x' }), block({ id: 'x' })];
    const layout = validateLayout({ blocks: dup, mobileBlocks: dup, responsiveMode: 'separate' });
    expect(layout.blocks.map(b => b.id)).toEqual(['x']);
    expect(layout.mobileBlocks.map(b => b.id)).toEqual(['x']);
  });
});

describe('blocks of unknown types after the review (M58)', () => {
  it('migrates a legacy type before deciding it is unknown', () => {
    const out = validateLayout({ blocks: [{ id: 't', type: 'tag-grid', x: 0, y: 0, w: 1, h: 3, config: {} }] });
    expect(out.blocks.map(b => b.type)).toEqual(['button-grid']);
    expect(out.preserved).toBeUndefined();
  });

  it('drops a retired type instead of keeping it for a version that will never come', () => {
    let dropped = 0;
    const out = validateLayout({ blocks: [{ id: 'i', type: 'insight', x: 0, y: 0, w: 1, h: 3, config: {} }] }, undefined, (n) => { dropped += n; });
    expect(out.preserved).toBeUndefined();
    expect(dropped).toBe(1);
  });
});

describe('blocks of a newer version are written back unchanged (M58, after docs pass)', () => {
  it('leaves their config alone while checking their type', () => {
    const future = { id: 'f', type: 'weather', x: 0, y: 0, w: 1, h: 1, config: { _transparent: true, _hideTitle: true } };
    const out = validateLayout({ blocks: [future] });
    expect(out.preserved?.blocks[0]).toEqual({ id: 'f', type: 'weather', x: 0, y: 0, w: 1, h: 1, config: { _transparent: true, _hideTitle: true } });
  });
});

describe('blocks of a newer version and the block limit (minor)', () => {
  it('counts them toward the limit, reporting the ones past it', () => {
    const known = Array.from({ length: MAX_BLOCKS - 1 }, (_, i) => block({ id: 'k' + i }));
    const future = [1, 2, 3].map(i => ({ id: 'f' + i, type: 'weather', x: 0, y: 0, w: 1, h: 1, config: {} }));
    let dropped = 0;
    const out = validateLayout({ blocks: [...known, ...future] }, undefined, (n) => { dropped += n; });
    expect(out.blocks.length + (out.preserved?.blocks.length ?? 0)).toBe(MAX_BLOCKS);
    expect(dropped).toBe(2);
  });

  it('drops one that shares its id with a known block', () => {
    const out = validateLayout({ blocks: [block({ id: 'a' }), { id: 'a', type: 'weather', x: 0, y: 0, w: 1, h: 1, config: {} }] });
    expect(out.blocks.map(b => b.id)).toEqual(['a']);
    expect(out.preserved).toBeUndefined();
  });
});
