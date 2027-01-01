import { App, Component, Keymap } from 'obsidian';
import { BlockInstance, IHomepagePlugin } from '../types';
import { dailyEpochDay } from '../utils/dailySeed';

/** Regex for the shared `_titleSize` config key — h1 through h6. */
export const TITLE_SIZE_RE = /^h[1-6]$/;

/** Bound simultaneous image decodes or vault reads per render. */
const RENDER_CONCURRENCY = 6;

export abstract class BaseBlock extends Component {
  private _headerContainer: HTMLElement | null = null;
  private _scheduleTimer: number | null = null;
  private _renderGen = 0;
  private _widthObserver: ResizeObserver | null = null;
  private _widthRafId = 0;
  private _sizeObserver: ResizeObserver | null = null;
  private _sizeRafId = 0;

  /** Set by subclasses in render() to enable scheduleRender(). */
  protected containerEl: HTMLElement | null = null;

  constructor(
    protected app: App,
    protected instance: BlockInstance,
    protected plugin: IHomepagePlugin,
  ) {
    super();
  }

  abstract render(el: HTMLElement): void | Promise<void>;

  // Override to render block-specific content settings directly into `body`.
  // Mutate `draft` in place — the outer BlockSettingsModal owns commit/cancel.
  // Default: no content settings.
  renderContentSettings(_body: HTMLElement, _draft: Record<string, unknown>): void {}

  /**
   * Subclasses can override to declare that the block currently holds unsaved
   * UI state that a full rerender would destroy (e.g., StaticTextBlock's inline
   * editor, VaultSearchBlock's typed query). GridLayout.rerender consults this
   * and skips the rerender when any block returns true. Default: no unsaved state.
   */
  hasUnsavedInlineState(): boolean {
    return false;
  }

  /**
   * This block's config as the layout holds it now. `this.instance` is the
   * snapshot the block was rendered from: plugin.updateBlockConfig replaces the
   * block's objects without touching it, so a block that saves its own config
   * must read it back through here, after the returned promise resolves.
   */
  protected liveConfig(): Record<string, unknown> {
    return this.plugin.activeBlocks().find(b => b.id === this.instance.id)?.config ?? this.instance.config;
  }

  // Called by GridLayout to redirect renderHeader output outside block-content.
  setHeaderContainer(el: HTMLElement): void {
    this._headerContainer = el;
  }

  // Render the muted uppercase block header label.
  // Respects _showTitle, _titleLabel, and _titleEmoji from instance.config.
  // Renders into the header container set by GridLayout (if any), else falls back to el.
  protected renderHeader(el: HTMLElement, title: string): void {
    const cfg = this.instance.config;
    const container = this._headerContainer ?? el;
    const label = (typeof cfg._titleLabel === 'string' && cfg._titleLabel.trim())
      ? cfg._titleLabel.trim()
      : title;
    const show = cfg._showTitle !== false && !!label;
    // Remove stale header from a previous render cycle (header zone is NOT
    // emptied when block-content is cleared via el.empty()).
    container.querySelector('.block-header')?.remove();
    // hp-header-empty collapses a header-less zone via CSS (replaces a
    // :not(:has(.block-header)) selector — :has is a perf hazard).
    container.toggleClass('hp-header-empty', !show);
    // The zone is the collapse toggle only while it shows a header (M49).
    if (container.hasClass('block-header-zone')) {
      if (show) {
        const collapsed = !!container.closest('.homepage-block-wrapper')?.hasClass('block-collapsed');
        container.setAttribute('role', 'button');
        container.setAttribute('tabindex', '0');
        container.setAttribute('aria-expanded', String(!collapsed));
      } else {
        container.removeAttribute('role');
        container.removeAttribute('tabindex');
        container.removeAttribute('aria-expanded');
      }
    }
    if (!show) return;
    const sizeClass = typeof cfg._titleSize === 'string' && TITLE_SIZE_RE.test(cfg._titleSize)
      ? `block-header-${cfg._titleSize}` : '';
    const header = container.createDiv({ cls: `block-header${sizeClass ? ' ' + sizeClass : ''}` });
    if (typeof cfg._titleEmoji === 'string' && cfg._titleEmoji) {
      header.createSpan({ cls: 'block-header-emoji', text: cfg._titleEmoji });
    }
    header.createSpan({ text: label });
  }

  /**
   * Render a polished error state (same visual language as the empty-hint)
   * instead of bare error text, so a failed render reads as intentional rather
   * than broken. Clears `el` first; the header lives in a separate zone and is
   * unaffected.
   */
  protected renderErrorHint(el: HTMLElement, message: string): void {
    el.empty();
    const hint = el.createDiv({ cls: 'block-empty-hint block-error-hint' });
    hint.createDiv({ cls: 'block-empty-hint-icon', text: '⚠' });
    hint.createDiv({ cls: 'block-empty-hint-text', text: message });
  }

  /** A failed render must not replace a newer render or write into an unloaded block. */
  protected async renderWithFallback(el: HTMLElement, render: Promise<void>, message: string): Promise<void> {
    const gen = this._renderGen;
    try {
      await render;
    } catch (e) {
      if (this.isStale(gen)) return;
      console.error(`[Homepage Blocks] ${this.constructor.name} failed to render:`, e);
      this.renderErrorHint(el, message);
    }
  }

  /**
   * Make vault links work in Markdown rendered with the static
   * `MarkdownRenderer.render`. That call only builds the DOM: reading view,
   * embeds and the editor wire link clicks themselves, so without this a click
   * on `[[Note]]` becomes a blocked new-window request. Mirrors reading view:
   * left or middle click, `Keymap.isModEvent` picks the pane, and `sourcePath`
   * (the path given to render) resolves the link. A click that a nested embed
   * already handled arrives with `defaultPrevented` and is left alone.
   *
   * Attach to the element the Markdown is rendered into; a re-render that
   * replaces the element drops the listeners with it.
   */
  protected openLinksOnClick(el: HTMLElement, sourcePath: string): void {
    const open = (evt: MouseEvent): void => {
      if (evt.defaultPrevented || (evt.button !== 0 && evt.button !== 1)) return;
      const link = (evt.target as HTMLElement | null)?.closest?.('a.internal-link');
      const href = link?.getAttribute('data-href') || link?.getAttribute('href');
      if (!href) return;
      evt.preventDefault();
      void this.app.workspace.openLinkText(href, sourcePath, Keymap.isModEvent(evt));
    };
    el.addEventListener('click', open);
    el.addEventListener('auxclick', open);
  }

  // ── Shared debounced re-render infrastructure ──────────────────────────────

  /**
   * Schedule a debounced re-render. Guards against detached DOM nodes
   * (checks `isConnected`), and catches async and sync errors, showing an
   * error hint in place of the content.
   * After a successful re-render, dispatches a `request-auto-height` event
   * so GridLayout can recalculate the block's row height.
   */
  protected scheduleRender(delayMs: number, fn: (el: HTMLElement) => void | Promise<void>): void {
    if (!this.containerEl) return;
    if (this._scheduleTimer !== null) window.clearTimeout(this._scheduleTimer);
    this._scheduleTimer = window.setTimeout(() => {
      this._scheduleTimer = null;
      const el = this.containerEl;
      if (!el?.isConnected) return;
      const fail = (e: unknown): void => {
        console.error(`[Homepage Blocks] ${this.constructor.name} re-render failed:`, e);
        // Re-renders empty the element first: without a hint the card stays blank (N10).
        this.renderErrorHint(el, 'Couldn’t refresh this block — check the console for details.');
      };
      let result: void | Promise<void>;
      try {
        result = fn(el);
      } catch (e) {
        fail(e);
        return;
      }
      if (result instanceof Promise) {
        const gen = this._renderGen;
        result.then(() => {
          if (!this.isStale(gen)) this.requestAutoHeight();
        }).catch(e => {
          if (!this.isStale(gen)) fail(e);
        });
      } else {
        this.requestAutoHeight();
      }
    }, delayMs);
  }

  /** Dispatch an event so GridLayout recalculates auto-height for this block. */
  protected requestAutoHeight(): void {
    this.containerEl?.dispatchEvent(new CustomEvent('request-auto-height', { bubbles: true }));
  }

  /**
   * Watch an element for width changes and dispatch request-auto-height when
   * the width changes.  Useful for blocks whose content reflows (e.g. grid
   * galleries, multi-column lists) when the container narrows/widens.
   * Cleanup is registered automatically via `this.register()`.
   */
  protected observeWidthForAutoHeight(el: HTMLElement): void {
    // Disconnect previous observer to prevent accumulation across re-renders
    if (this._widthObserver) {
      this._widthObserver.disconnect();
      window.cancelAnimationFrame(this._widthRafId);
    }
    let prevWidth = 0; // 0 skips the initial observe() callback
    this._widthObserver = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      if (w > 0 && w !== prevWidth) {
        prevWidth = w;
        // Throttle to one dispatch per animation frame to avoid hammering
        // GridStack with layout recalculations during continuous resize.
        window.cancelAnimationFrame(this._widthRafId);
        this._widthRafId = window.requestAnimationFrame(() => this.requestAutoHeight());
      }
    });
    this._widthObserver.observe(el);
  }

  /**
   * Like observeWidthForAutoHeight, for content whose height changes after the
   * first render without the block re-rendering: an image that loads late, a
   * folded callout opened, a Dataview refresh (M34). `el` must be content-sized
   * (the AUTO_HEIGHT_ATTR element), or the cell's own resize would feed back.
   */
  protected observeSizeForAutoHeight(el: HTMLElement): void {
    this.stopSizeObserver();
    let prev: { width: number; height: number } | null = null; // the first report is the size at mount
    this._sizeObserver = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect || rect.width <= 0) return;
      if (prev && (rect.width !== prev.width || rect.height !== prev.height)) {
        window.cancelAnimationFrame(this._sizeRafId);
        this._sizeRafId = window.requestAnimationFrame(() => this.requestAutoHeight());
      }
      prev = { width: rect.width, height: rect.height };
    });
    this._sizeObserver.observe(el);
  }

  private stopSizeObserver(): void {
    this._sizeObserver?.disconnect();
    this._sizeObserver = null;
    window.cancelAnimationFrame(this._sizeRafId);
  }

  /**
   * Run `fn` when the local calendar day changes while the block stays mounted,
   * checked every minute. A daily-seeded quote or note otherwise kept
   * yesterday's pick until the homepage re-rendered (M83).
   */
  protected onDayChange(fn: () => void): void {
    let day = dailyEpochDay();
    this.registerInterval(window.setInterval(() => {
      const today = dailyEpochDay();
      if (today === day) return;
      day = today;
      fn();
    }, 60_000));
  }

  /** Increment and return a new render generation. Call at the start of async renders. */
  protected nextGeneration(): number {
    return ++this._renderGen;
  }

  /** A newer render or unload invalidates earlier work. */
  protected isStale(generation: number): boolean {
    return generation !== this._renderGen;
  }

  /** Preserve input order and stop taking work as soon as the render becomes stale. */
  protected async mapRenderItems<T, R>(gen: number, items: T[], load: (item: T) => Promise<R>): Promise<R[]> {
    const results: R[] = [];
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < items.length && !this.isStale(gen)) {
        const index = next++;
        results[index] = await load(items[index]);
      }
    };
    await Promise.all(Array.from({ length: Math.min(RENDER_CONCURRENCY, items.length) }, worker));
    return results;
  }

  onunload(): void {
    this.nextGeneration();
    this.containerEl = null;
    this._headerContainer = null;
    if (this._scheduleTimer !== null) {
      window.clearTimeout(this._scheduleTimer);
      this._scheduleTimer = null;
    }
    if (this._widthObserver) {
      this._widthObserver.disconnect();
      this._widthObserver = null;
      window.cancelAnimationFrame(this._widthRafId);
    }
    this.stopSizeObserver();
  }
}
