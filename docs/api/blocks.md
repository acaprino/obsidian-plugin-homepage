# Block API

This is the interface reference for block authors. It covers `BaseBlock`, `BlockFactory` and its `defaultConfig` contract, `BlockRegistry` and `BLOCK_META`, and ends with a step-by-step guide to adding a block type. It describes the code after the X-ray fixes and the review-backlog fixes of 2026-10-10. Where a comment or `CLAUDE.md` says something else, the code is what is documented here, and the differences are listed at the end.

Related docs:

- [../architecture.md](../architecture.md): layers, module map, ownership.
- [../data-model.md](../data-model.md): `BlockInstance`, `LayoutConfig`, validation, migration.
- [../flows.md](../flows.md): load, save, import/export, settings flows.
- [../blocks.md](../blocks.md): what each of the 17 blocks does, including its config keys.
- [../styling.md](../styling.md): the shared `_` styling keys and CSS conventions.
- [plugin.md](plugin.md): `IHomepagePlugin` and the persistence chain.
- [grid.md](grid.md): `GridLayout`, `AutoHeightManager`, `LayoutPersister`.

---

## At a glance

| Piece | Where | Role |
|---|---|---|
| `BaseBlock` | `src/blocks/BaseBlock.ts:11` | Abstract base class for every block. Extends Obsidian `Component` |
| `BlockFactory` | `src/types.ts:103-116` | Describes one block type: name, default config, default size, auto-height flag, constructor |
| `registerBlocks()` | `src/main.ts:42-208` | Registers the 17 factories. Exported so tests can register the real ones |
| `BlockRegistry` | `src/BlockRegistry.ts:3-23` | Singleton `Map<BlockType, BlockFactory>` |
| `BLOCK_META` | `src/blockMeta.ts:3-21` | Icon and description per type, for the Add Block picker |
| `blockTitle(type)` | `src/blockMeta.ts:29-51` | The title a block draws in its header when no Title label is set (`BLOCK_TITLES`); `''` for `greeting`, `clock` and `spacer`, which draw none |
| `openFile`, `openNoteLink`, `openLinkTarget`, `onOpenClick` | `src/utils/openTarget.ts` | How blocks open a vault file, a typed note link or a bookmark/button target, with modifier and middle clicks |
| `BLOCK_TYPES` | `src/types.ts:4-10` | The closed list of type ids. `BlockType` is derived from it (`:12`) |
| `AUTO_HEIGHT_ATTR` | `src/grid/AutoHeight.ts:13` | `'data-auto-height-content'`, the marker on the element whose height is measured |
| `sanitizeImportedConfig` | `src/utils/importSanitizer.ts:76-119` | Clipboard-import filter driven by `defaultConfig` |
| `CONFIG_RANGES`, `rangedNumber` | `src/utils/configRanges.ts:10-36` | Bounds of numeric block settings, clamped at import and where blocks read them |

```mermaid
flowchart LR
  T["BLOCK_TYPES<br/>types.ts"] --> F["BlockFactory<br/>registerBlocks() in main.ts"]
  T --> M["BLOCK_META<br/>blockMeta.ts"]
  F --> R["BlockRegistry"]
  R --> A["AddBlockModal<br/>(EditToolbar)"]
  M --> A
  R --> G["GridLayout.mountBlock<br/>factory.create + render"]
  R --> E["EditHandleBar settings button<br/>(temp block for Content tab)"]
  R --> S["BlockSettingsModal<br/>(blockTitle, else displayName, for heading)"]
  R --> I["importSanitizer<br/>defaultConfig allowlist"]
  R --> H["GridLayout.shouldAutoHeight<br/>factory.autoHeight"]
  G --> B["BaseBlock subclass"]
  E --> B
  S -->|renderContentSettings| B
```

---

## Block lifecycle

### Mounting

`GridLayout.mountBlock` (`src/GridLayout.ts:559-656`) builds the wrapper DOM and then, in view mode only, runs the steps below. In edit mode no block object is created. The grid draws a placeholder instead (`renderCompactPlaceholder`, `src/grid/BlockWrapper.ts:76-96`) and stores `block: null` (`src/GridLayout.ts:585-588`).

```mermaid
sequenceDiagram
  participant G as GridLayout.mountBlock
  participant F as BlockFactory
  participant B as Block (BaseBlock)
  participant A as AutoHeightManager
  G->>G: buildBlockWrapper(): wrapper, header zone, .block-content
  G->>F: create(app, instance, plugin)
  F-->>G: block
  G->>B: setHeaderContainer(headerZone)
  G->>B: load()
  opt shouldAutoHeight(instance)
    G->>G: listen for 'request-auto-height' on the grid item
  end
  opt initial render
    G->>G: createSkeleton(wrapper)
  end
  G->>B: render(contentEl)
  alt returns a Promise
    B-->>G: resolves
    G->>G: removeSkeleton
    G->>A: request (if auto-height)
  else returns void
    G->>G: remove skeleton
    G->>A: request (if auto-height)
  end
```

Cites: create `:590`, `setHeaderContainer` `:591`, `load()` `:592`, listener `:599-606`, skeleton `:608`, render `:617-622`, async branch `:623-635`, sync branch `:636-640`.

`el`, the element passed to `render`, is the wrapper's `.block-content` (`src/grid/BlockWrapper.ts:49`). The wrapper also carries:

- the classes `homepage-block-wrapper hp-block-<type>` (`:22`)
- the shared styling from `applyBlockStyling(wrapper, instance.config)` (`:31`)
- a header zone `.block-header-zone.hp-header-empty` holding the collapse chevron (`:40-44`). It has no `role` or `tabindex` until `renderHeader` draws a header into it
- an optional `.block-header-divider` when `_showDivider === true` (`:45-47`)

### When a block object is created and destroyed

A block object lives for one mount. `render(el)` is called once per object. Every grid render first calls `teardown()`, which calls `unload()` on every block (`src/GridLayout.ts:398-400`), and then mounts new objects. These paths re-mount:

| Trigger | Path |
|---|---|
| View opened, or reloaded: by the settings tab (responsive mode, columns, compact layout, copy-to-mobile, reset, import: `src/settings/HomepageSettingTab.ts:70,297,376,466`), by another homepage view whose edit session ended (`EditSessionHooks.ended`), or by a `data.json` written by another device (`onExternalSettingsChange` → `reload(true)`) | `HomepageView.onOpen` / `reload` (`src/HomepageView.ts:25-65`, `:100-109`). `reload` ends an open edit session as Done first |
| Edit mode entered or left | `GridLayout.setEditMode` → `render` (`src/GridLayout.ts:269`) |
| Add block (toolbar, empty-state button, or the `add-block` command, which also works in view mode) | `GridLayout.addBlock` → `render`, directly (`:360-372`) |
| Column change, settings Save, duplicate, move up/down, removing the last block | `rerender` via `setColumns` (`:320`) or `EditHandleBar` → `triggerRerender` (`src/grid/EditHandleBar.ts:90,106,175,253`) |
| A file or folder rename that changed a block's config | `plugin.followRename` saves, then calls `reload()` on every homepage view that is not being edited (`src/main.ts:513-518`) |

These do **not** re-mount: `plugin.updateBlockConfig`, `plugin.saveLayout`, `followRename` in a view that is being edited (it keeps its placeholders; its Discard snapshot is rewritten), and responsive column changes. `ResponsiveColumnsManager` updates GridStack nodes in place (`src/grid/ResponsiveColumns.ts:106-187`).

Consequences:

- State kept on `this` (caches, the selected tab, timers) is lost on every re-mount. State that must survive, such as the Pomodoro timer, lives at module level and is keyed by block id (`src/blocks/PomodoroBlock.ts:18-23`).
- Register vault events, intervals and cleanups in `render()`, not in a function that runs again on every re-render, where they pile up until unload. QuotesList registers its column-observer cleanup in `render` for this reason (`src/blocks/QuotesListBlock.ts:73-74`).

### Render errors and the skeleton

- **Throw handling.** A synchronous throw from `render` is caught and turned into a rejected promise, so it takes the same path as a failed async render (`src/GridLayout.ts:613-622`). A rejection logs `[Homepage Blocks] Error rendering block <type>:` and replaces the content with the text `Error rendering block. Check console for details.` (`:631-635`).
- **Error UI.** Pass the initial render promise to `renderWithFallback` to handle a rejected render with a block-specific message. GridLayout handles uncaught errors.
- **Skeleton.** It is created only on the initial render (`src/GridLayout.ts:608`). For an async render it goes when the promise settles (`:628`, `:632`), and at the latest after `SKELETON_MAX_MS`, 300 ms (`:24`, `:612`): an Embedded Note waited for every remote image in the note, forever when a host never answered. The auto-height measurement still waits for the whole promise, so resolve it when the first useful paint is done, not after background work.

---

## BaseBlock

`export abstract class BaseBlock extends Component` (`src/blocks/BaseBlock.ts:11`).

### Constructor and fields

`constructor(protected app: App, protected instance: BlockInstance, protected plugin: IHomepagePlugin)` (`:20-26`).

| Field | Visibility | Meaning |
|---|---|---|
| `app` | protected | Obsidian `App` |
| `instance` | protected | The `BlockInstance` this object was mounted from. It is a **snapshot**: it is never updated after mount. See [Reading config](#reading-config-instance-versus-liveconfig) |
| `plugin` | protected | `IHomepagePlugin` (`src/types.ts:105-141`). Blocks today use only `activeBlocks()` and `updateBlockConfig()`, plus `saveActiveBlocks()` in StaticText's `onunload` (`src/blocks/StaticTextBlock.ts:30`). See [plugin.md](plugin.md) |
| `containerEl` | protected, `HTMLElement \| null` | Set it to `el` in `render()`. Until it is set, a scheduled `fn` never runs and `requestAutoHeight` dispatches nothing, so the requests `observeWidthForAutoHeight` and `observeSizeForAutoHeight` make are dropped too (`:21`, `:161-167`, `:194-196`) |
| `_headerContainer`, `_scheduleTimer`, `_renderGen`, `_widthObserver`, `_widthRafId`, `_sizeObserver`, `_sizeRafId` | private | Internal state for the helpers below (`:12-18`) |

`TITLE_SIZE_RE = /^h[1-6]$/` is exported from the same file (`:6`). `BlockSettingsModal` and `importSanitizer` use it too.

### Member reference

| Member | Kind | You… | Summary | Line |
|---|---|---|---|---|
| `render(el)` | abstract, `void \| Promise<void>` | implement | Build the block into `.block-content` | `:31` |
| `renderContentSettings(body, draft)` | public, default no-op | override | Block-specific controls for the settings modal's Content tab | `:36` |
| `hasUnsavedInlineState()` | public, default `false` | override | Return `true` while unsaved inline UI would be lost by a re-mount | `:44-46` |
| `liveConfig()` | protected | call | The block's config as the layout holds it now | `:54-56` |
| `setHeaderContainer(el)` | public | don't call | GridLayout points header output at the header zone | `:59-61` |
| `renderHeader(el, title)` | protected | call | Render or remove the header label, and make the header zone the collapse toggle while it shows one | `:66-100` |
| `renderErrorHint(el, message)` | protected | call | Empty `el` and show a ⚠ error state | `:108-113` |
| `renderWithFallback(el, render, message)` | protected | call | Await a render promise and show a failure only for the current generation | `:116-125` |
| `openLinksOnClick(el, sourcePath)` | protected | call | Make `[[links]]` in rendered Markdown open on click | `:139-150` |
| `scheduleRender(delayMs, fn)` | protected | call | Debounce refreshes, request auto-height on success and ignore stale completions | `:161-191` |
| `requestAutoHeight()` | protected | call | Ask the grid to re-measure this block | `:194-196` |
| `observeWidthForAutoHeight(el)` | protected | call | Re-measure when `el` changes width | `:204-222` |
| `observeSizeForAutoHeight(el)` | protected | call | Re-measure when `el` changes width or height after mount | `:230-243` |
| `onDayChange(fn)` | protected | call | Run `fn` when the local calendar day changes while mounted | `:256-264` |
| `nextGeneration()` | protected | call | Start a new render generation and return its number | `:267-269` |
| `isStale(gen)` | protected | call | `true` after a newer render starts or the block unloads | `:272-274` |
| `mapRenderItems(gen, items, load)` | protected | call | Run up to six tasks at a time per render, preserve input order and stop starting tasks once stale | `:277-288` |
| `onunload()` | public | override with `super.onunload()` | Invalidate outstanding renders, release container references and clear the timer and both observers | `:290-304` |

Inherited from `Component` and used by blocks: `registerEvent`, `registerInterval`, `registerDomEvent`, `register`. Use them for everything that must stop when the block unloads. Raw `setInterval` and `vault.on` are forbidden by `CLAUDE.md`.

### `render(el)`

- `el` is `.block-content`. CSS makes it a grid, `display: grid; grid-template-rows: 1fr`, and by default every direct child gets `overflow: hidden; min-height: 0` (`styles.css:2597-2607`). Some blocks override this for their children, for example greeting (`styles.css:2631-2634`), and the scrolling height modes of embedded-note, quotes-list and image-gallery restore `overflow-y: auto` on their scroll element (`styles.css:2614-2622`).
- **Sync or async.**
  - Return a promise when there is async work. GridLayout then waits for it before removing the skeleton and measuring auto-height.
  - A sync render is queued for measurement as soon as it returns; the measurement runs in the next animation frame (`src/GridLayout.ts:636-640`, `src/grid/AutoHeight.ts:54-57`). Content written later is not re-measured unless the block asks for it, or observes its content with `observeSizeForAutoHeight`. StaticText returns the promise of its Markdown render, so the grid measures the rendered Markdown rather than an empty box (`src/blocks/StaticTextBlock.ts:37-43`).
- **Error handling.** Catch your own errors: `.catch(e => { console.error('[Homepage Blocks] …', e); this.renderErrorHint(el, '…'); })`.
- **Re-renders.** GridLayout never empties `el` for you on a re-render. The function passed to `scheduleRender` must call `el.empty()` itself. Classes added to `el` stay across re-renders, so toggle config-dependent classes rather than adding them (`src/blocks/EmbeddedNoteBlock.ts:66`).

### Headers: `renderHeader(el, title)`

The header renders into the header zone, outside `.block-content`, whenever GridLayout has set one (`src/blocks/BaseBlock.ts:65`). Behaviour, in order:

1. Reads `this.instance.config`, the snapshot, not `liveConfig()` (`:64`).
2. Label = `_titleLabel.trim()` when that is a non-blank string, otherwise `title` (`:66-68`).
3. Removes any `.block-header` left from an earlier render (`:72`). `el.empty()` does not reach the header zone.
4. Toggles `hp-header-empty` on the zone to `!show`, where `show = _showTitle !== false && !!label` (`:69`, `:75`). CSS collapses an empty zone to zero height (`styles.css:2539-2545`).
5. On the header zone (not on a fallback `el`), it sets `role="button"`, `tabindex="0"` and `aria-expanded` (from the wrapper's `block-collapsed`) while shown, and removes all three otherwise (`:76-88`). A zone without a header is therefore no Tab stop, and `CollapseToggle` ignores clicks and keys on it, so a header-less block can never be collapsed with nothing left to expand it.
6. When shown, it adds the class `block-header-<hN>` if `_titleSize` matches `TITLE_SIZE_RE` (`:90-91`), prepends `span.block-header-emoji` when `_titleEmoji` is set (`:93-95`), then the label span (`:96`).

Rules:

- **Pass `blockTitle(type)` as `title`.** `src/blockMeta.ts` is the one source of the default titles: the blocks, the settings modal (heading and preview) and the edit-mode placeholder all read it (`src/grid/BlockWrapper.ts:84-86`, `src/modals/BlockSettingsModal.ts:57-58`). Every block except EmbeddedNote's note-name header calls `this.renderHeader(el, blockTitle('<type>'))`. A new block adds its entry to `BLOCK_TITLES`; the `Record<BlockType, string>` type makes it mandatory.
- **Call it on every render path, before any early return.** A path that skips it leaves the previous header in place. EmbeddedNote therefore calls it in its no-path and missing-file branches too, with `blockTitle('embedded-note')`, so a deleted note's name does not stay in the header (`src/blocks/EmbeddedNoteBlock.ts:69-82`).
- **Blocks that never call it get no header.** Today that is `greeting`, `clock` and `spacer`, whose `blockTitle` is `''`. Their Header tab shows only "This block has no title." and the settings preview hides its header (`src/modals/BlockSettingsModal.ts:88`, `:141-146`). They are never drawn collapsed, even when stored `collapsed: true`: `isCollapsible(instance)` (`src/grid/CollapseToggle.ts:22-24`) requires a non-empty `blockTitle`, and both the wrapper's `block-collapsed` class and `viewModeHeight` use it (`src/grid/BlockWrapper.ts:26`, `src/grid/CollapseToggle.ts:33-38`). For the other types, `_showTitle: false` also keeps a collapsed block drawn expanded. The edit-mode placeholder shows `_titleLabel`, else `blockTitle`, else `displayName` (`src/grid/BlockWrapper.ts:84-86`).
- **`displayName` and the seeded `_titleLabel` can still differ from the default title.** FolderLinks has displayName and seeded label `Quick links` but the default title `Folder links`; Button grid seeds `Button grid` against `Buttons` (`src/main.ts:69-70`, `:78-81`, `src/blockMeta.ts:29-47`). A block created with its seeded label shows the label.

### Empty and error states

- **`renderErrorHint(el, message)`** empties `el` and renders `div.block-empty-hint.block-error-hint > div.block-empty-hint-icon (⚠) + div.block-empty-hint-text` (`src/blocks/BaseBlock.ts:108-113`). The header zone is untouched.
- **`renderWithFallback(el, render, message)`** captures the generation when called. Start the asynchronous render first, as in `return this.renderWithFallback(el, this.renderContent(el), message)`. The helper logs and displays errors only while that generation is current. The content function still needs to check `isStale` before writing after an `await`.
- **Empty states.** Blocks build the same structure by hand, without `block-error-hint`: a `block-empty-hint` div holding an emoji icon div and a text div (`src/blocks/StaticTextBlock.ts:78-82`). The styles are at `styles.css:597-626`.

### Reading config: `instance` versus `liveConfig()`

`this.instance` is the object the block was mounted from. Layout writes replace block objects and never mutate them (`src/main.ts:601-603`), so after `plugin.updateBlockConfig` the layout holds a new object and `this.instance.config` still holds the old values.

`liveConfig()` returns `plugin.activeBlocks().find(b => b.id === instance.id)?.config ?? instance.config` (`src/blocks/BaseBlock.ts:51-53`).

| Situation | Read from |
|---|---|
| Values that only change through the settings modal. Save re-mounts the grid, so the snapshot is current | `this.instance.config` is fine |
| Values the block patches itself with `updateBlockConfig` (StaticText's `content`) | `liveConfig()`, after the patch promise resolves |
| Paths `followRename` rewrites (`src/utils/pathRename.ts`: EmbeddedNote's `filePath`, the Gallery, Quick links and Voice notes folders, Recent files' exclusions, typed note links of Button grid, Quick links and Bookmarks) | `this.instance.config` is fine: after a changed rename the plugin reloads every view not being edited, so the block is mounted again with the new paths. EmbeddedNote also re-renders from `liveConfig()` on its own rename event |
| Values read inside long-lived handlers (vault events, intervals) that a patch may have changed | `liveConfig()` inside the handler (`src/blocks/EmbeddedNoteBlock.ts:18-20`) |

Both return a config object the layout holds, or held at mount, not a copy. Treat it as read-only: never mutate `config` or anything inside it in place.

`liveConfig()` searches only the active platform array (`mobileBlocks` when `Platform.isMobile` is true, phones and tablets alike, and the layout is in Separate mode; otherwise `blocks`; `src/main.ts:404-410`). When the id is not there, for example because the block was just removed, it falls back to the snapshot.

### Saving your own config: the inline-edit contract

To persist a change from view mode, call `plugin.updateBlockConfig(id, patch)`. The contract, from `src/types.ts:111-133` and `src/main.ts:610-634`:

1. It waits for the saves already queued (`:611`).
2. It reads the in-memory layout. If the id is gone from the active array, it logs `[Homepage Blocks] updateBlockConfig: block <id> no longer exists; config patch dropped` and resolves without writing (`:617-623`).
3. Otherwise it shallow-merges `{ ...b.config, ...patch }` into a new block object, applies the same patch to the Discard snapshot of any edit session that started while it waited (`mapEditSnapshot`, `:616`), so Discard does not revert it, then calls `saveActiveBlocks` → `saveLayout` (`:617`).
4. `saveLayout` sets `plugin.layout` synchronously and resolves once its queued write has run, or has been held back by the data-file guard. It never rejects: a failed write is logged and shows a Notice, once until a later save succeeds (`:441-476`).
5. **The grid is not re-rendered, and `this.instance` is not updated.** The block re-renders itself from `liveConfig()` once the promise resolves.
6. Only the active platform array is patched. In Separate mode the other array holds its own blocks under different ids (copy-to-mobile mints new ids, `src/settings/HomepageSettingTab.ts:289`), and a copy of this block there keeps its old value. A change that must reach both arrays belongs in the plugin, as `followRename` does for renamed files and folders (`src/main.ts:503-519`).

Do not build a blocks array yourself and call `saveLayout`. A blocks array read earlier can overwrite a drag that landed in between (`src/main.ts:603-609`).

The reference implementation is StaticText's pencil editor (`src/blocks/StaticTextBlock.ts:85-160`):

```mermaid
sequenceDiagram
  participant U as User
  participant B as StaticTextBlock
  participant P as plugin
  participant G as GridLayout.rerender
  U->>B: click pencil
  B->>B: inlineEditActive = true
  Note over B,G: hasUnsavedInlineState() is true, so rerender() returns early
  U->>B: Save (or Ctrl/Cmd+Enter)
  B->>B: disable textarea and buttons
  B->>P: updateBlockConfig(id, { content })
  P-->>B: resolves after the write
  B->>B: finally: inlineEditActive = false
  opt Original block is still mounted
    B->>B: render(el) reads liveConfig()
    B->>B: requestAutoHeight()
  end
```

Rules taken from it:

- Set the unsaved flag when the editor opens and clear it only once the save has landed (`.finally`, `:132`). Until then an external `rerender()` cannot wipe the editor.
- Lock the inputs while the save is in flight (`:123-125`), so text typed meanwhile is not lost and Cancel cannot claim to undo a save already under way.
- Re-render from `liveConfig()` only if the original container is still mounted (`:131-134`). A pending save can finish after unload.
- Cancel clears the flag and re-renders from `liveConfig()` (`:141-145`).
- A failed save shows “Couldn’t save this content.” in the original container while mounted. A failed render after Save or Cancel uses `renderWithFallback` and shows “Couldn’t render this content.” only while current.

### Re-rendering: `scheduleRender`, `nextGeneration`, `isStale`

`scheduleRender(delayMs, fn)` lives in `src/blocks/BaseBlock.ts:161-191`.

- **Debounce.** There is one timer per block object. A new call clears the pending one, so the last `fn` wins. RandomNote's two triggers with different delays share this timer (`src/blocks/RandomNoteBlock.ts:34-35`).
- **Connection check.** When the timer fires it does nothing unless `containerEl?.isConnected`. It then calls `fn(containerEl)`.
- **After `fn`.** A synchronous callback requests auto-height immediately. A promise requests it on success only if the generation is still current.
- **Failures.** A synchronous throw or a current render’s rejection logs `[Homepage Blocks] <ClassName> re-render failed:` and displays “Couldn’t refresh this block — check the console for details.” Stale rejections leave the DOM untouched. Neither path requests auto-height.
- **Unload.** The block clears the pending timer and invalidates the render generation.

`nextGeneration()` and `isStale(gen)` use a counter per block (`src/blocks/BaseBlock.ts:267-274`). Start a generation before the first `await` in each asynchronous render.

```ts
private async renderContent(el: HTMLElement): Promise<void> {
  const gen = this.nextGeneration();      // first line of every (re-)render
  el.empty();
  const data = await fetchData();         // any await…
  if (this.isStale(gen)) return;          // …is followed by this, before touching the DOM
  el.createDiv({ text: data });
}
```

Check the generation before writing an error message as well as before showing a successful result. A check after the last DOM write cannot undo that write.

For a custom error on scheduled updates, handle the error in the content function and call `renderErrorHint` after the generation check.

### Bounded work with `mapRenderItems(gen, items, load)`

Quotes uses this helper for tagged notes and Image gallery uses it for uncached thumbnails. Each call runs at most six tasks at once (`RENDER_CONCURRENCY`) and stores results in input order. A newer render or unload stops the queue. Tasks already started can finish, so check `isStale(gen)` inside a task before any DOM write and again before using the returned array. Catch individual errors inside `load` when a failed item should leave the rest of the list usable.

### Day changes: `onDayChange(fn)`

`onDayChange(fn)` (`src/blocks/BaseBlock.ts:256-264`) checks every minute, through `registerInterval`, whether the local calendar day (`dailyEpochDay()`, `src/utils/dailySeed.ts`) has changed since the last check, and runs `fn` once when it has. Call it once from `render()`. A block whose pick depends on the day uses it to roll over at midnight while the homepage stays open: QuotesList and RandomNote schedule a re-render from it when their daily seed is on (`src/blocks/QuotesListBlock.ts:77`, `src/blocks/RandomNoteBlock.ts:36`).

### Auto-height helpers

A block opts in when **both** of these hold:

1. **Factory flag.** Its factory has `autoHeight: true`.
2. **Marked element.** Its DOM has an element carrying `AUTO_HEIGHT_ATTR` (`'data-auto-height-content'`, `src/grid/AutoHeight.ts:13`).

`GridLayout.shouldAutoHeight(instance)` (`src/GridLayout.ts:123-134`) returns `false` without the flag, then applies these per-type opt-outs:

| Type | Auto-height when |
|---|---|
| `image-gallery` | `heightMode !== 'fixed'` |
| `quotes-list` | `heightMode !== 'wrap'` |
| `static-text` | `heightMode !== 'fixed'` |
| `embedded-note` | `heightMode === 'grow'` |
| any other flagged type (`button-grid`, `random-note`) | always |

How a request travels:

```mermaid
flowchart TD
  A["requestAutoHeight()<br/>scheduleRender completion<br/>observeWidthForAutoHeight<br/>observeSizeForAutoHeight"] -->|"CustomEvent 'request-auto-height', bubbles, from containerEl"| L["listener on the grid item<br/>(attached at mount only if shouldAutoHeight)"]
  L --> R["re-read live instance;<br/>stop unless shouldAutoHeight(live)"]
  M["First render, reopening a card<br/>or changing to 2+ columns"] --> Q
  R --> Q["AutoHeightManager.request<br/>one rAF batch"]
  Q --> X{"single column,<br/>collapsed, no marker,<br/>or offsetHeight 0?"}
  X -->|yes| N["no change"]
  X -->|no| U["rows = max(1, ceil(total / cellHeight))<br/>gridStack.update(h) if rows changed"]
  U -->|"any block resized"| P["Repack compact layouts<br/>Request one debounced persist"]
```

Details:

- **Listener lifetime.** The listener is attached at mount only when `shouldAutoHeight(instance)` is true, and it re-checks the live instance on every event (`src/GridLayout.ts:593-606`). A block mounted as not-auto-height ignores requests until it is re-mounted.
- **What is measured.** `runBatch` takes the **first** `[data-auto-height-content]` in the grid item (`src/grid/AutoHeight.ts:79`). Mark exactly one element, and one whose height is its content's. Do not mark `el` when CSS makes it fill the cell: its height is then the cell's, and each measurement adds the padding again and grows the block by a row. RandomNote marks its inner card `.random-note-body` for this reason (`src/blocks/RandomNoteBlock.ts:129-134`).
- **Formula.** Header-zone height + wrapper padding + content height + gaps + 2 × margin + 4 px, divided by the cell height and rounded up, with a minimum of 1 row (`src/grid/AutoHeight.ts:115-132`). The block can grow or shrink.
- **No-ops.**
  - Single-column mode, where CSS sizes the blocks (`:66-69`).
  - Collapsed blocks (`:78`).
  - A missing marker or header zone, or a marker whose `offsetHeight` is 0 (`:79-81`, `:92-93`).
- **Persistence.** Automatic cards keep their stored `h`. `LayoutPersister` writes only `x/y/w` at the canonical width and skips these cards when the pane is narrow (`src/grid/LayoutPersister.ts:103-131`). On expansion, `_expandedH` supplies an initial display height while the grid schedules a fresh measurement (`src/grid/CollapseToggle.ts:83-95`).
- **Edit mode.** Compact layouts show automatic placeholders at two rows. Free placement uses the stored height. Both hide vertical resize handles (`src/GridLayout.ts:436`, `styles.css:2673-2676`).

`requestAutoHeight()` (`src/blocks/BaseBlock.ts:194-196`) dispatches the event from `containerEl`. Call it after content changes outside `scheduleRender`, as StaticText does after an inline save. It does nothing while `containerEl` is null.

`observeWidthForAutoHeight(el)` is defined at `:204-222`.

- **One observer per block.** Calling it again disconnects the previous observer, so it is safe to call on every render with a fresh element.
- **What triggers a request.** It dispatches when the observed width is `> 0` and differs from the last width seen, throttled to one request per animation frame. `prevWidth` starts at 0, so the first non-zero callback also dispatches (`:189-198`).
- **Cleanup.** `BaseBlock.onunload` disconnects the observer (`:298-302`).
- **When to use it.** Use it when content reflows with width: wrapping text, grids, multi-column lists. ButtonGrid, ImageGallery, QuotesList and RandomNote call it.

`observeSizeForAutoHeight(el)` (`:209-222`) is the variant for content whose height changes after the first render without the block re-rendering: an image that loads late, a folded callout opened, a Dataview refresh.

- **What triggers a request.** A change of width **or** height of `el`, throttled to one request per animation frame. The first report, the size at mount, only records the size; a report with width 0 (a hidden tab) is ignored (`:211-220`).
- **Which element.** Observe the content-sized element, the one carrying `AUTO_HEIGHT_ATTR`. Observing an element that fills the cell would feed the cell's own resize back as a request.
- **One observer per block.** A new call disconnects the previous one. `onunload` disconnects it through `stopSizeObserver` (`:245-249`, `:303`).
- **Users.** StaticText (unless `heightMode` is `fixed`, `src/blocks/StaticTextBlock.ts:73-76`) and EmbeddedNote in `grow` mode (`src/blocks/EmbeddedNoteBlock.ts`).

### Content settings: `renderContentSettings(body, draft)`

The shared `BlockSettingsModal` has four tabs: Header, Body, Card and Content. The first three edit the shared `_` keys (see [../styling.md](../styling.md)). The Content tab calls `block.renderContentSettings(body, draft)` (`src/modals/BlockSettingsModal.ts:418-429`).

- **Draft.** `draft` is `structuredClone(instance.config)` (`:54`). Mutate it in place. Shared and block keys live in the same object.
- **Save.** Save replaces the block's whole `config` with the draft (`src/grid/EditHandleBar.ts:99-104`), then re-mounts the grid. Before that, `commit()` resets `_accentColor` to `''` unless it held a colour when the modal opened or one was picked since, and resets `_gradientStart` and `_gradientEnd` to `''` unless both held valid hex colours when the modal opened or a gradient colour was set since (`src/modals/BlockSettingsModal.ts:60-63`, `:431-434`). Clear accent color and Clear gradient count as unset again.
- **Cancel.** Cancel, Esc or X discard the draft.
- **Runs repeatedly.** It runs **each time the Content tab is shown**: `switchTab` empties the tab body and calls it again (`:126-139`). Build every control from `draft`, and keep no settings state on `this`.
- **Temporary block.** It runs on a **temporary block**. The settings button exists only on the edit-mode handle bar (`src/GridLayout.ts:648-655`), and edit mode stores `block: null` (`:588`). The handle bar therefore creates one with `factory.create(...)` (`src/grid/EditHandleBar.ts:108-115`) and calls `unload()` on it when the modal closes (`:119-133`). This object:
  - was never `load()`ed and never rendered, so `containerEl` is null and there is no header container;
  - must not register events or intervals;
  - must not depend on state that `render()` sets up.
- **No validation.** Nothing validates what you write into the draft. Clamp in the control handlers, and also coerce again at render, with `rangedNumber` for a key in `CONFIG_RANGES` (see [defaultConfig](#the-defaultconfig-contract)).
- **Unsetting a key.** `delete draft.key` unsets it, and the block falls back to its built-in default.
- **Empty body.** If `body` stays empty, the modal shows "This block has no content settings." (`src/modals/BlockSettingsModal.ts:418-429`).
- **Helpers.** Reusable controls: `createEmojiPicker` (`src/utils/emojiPicker.ts`; pass `ariaLabel` when it shows no `label`; Escape closes only its panel, not the settings modal), `FolderSuggestModal` (`src/utils/FolderSuggestModal.ts`; `{ includeRoot: false }` leaves the vault root out for a block that needs a subfolder), `enableDragReorder` (`src/utils/dragReorder.ts`; its grip is a button, and Alt+Arrow up or down moves the row). Normalise a typed folder setting with `normalizeFolderPath` (`src/utils/folderPath.ts`). Usage examples are in [../blocks.md](../blocks.md).

### Unsaved inline state: `hasUnsavedInlineState()`

- **What it guards.** `GridLayout.rerender()` returns early while any live block returns `true` (`src/GridLayout.ts:376-385`). Its callers (`setColumns`, the `EditHandleBar` actions) run in edit mode, where there are no live blocks, unless keyboard focus reaches the hidden toolbar's controls in view mode ([grid.md](grid.md) §19).
- **What it does not guard.** It does **not** stop:
  - `setEditMode`, which renders directly (`:269`);
  - `addBlock`, which also renders directly, so the `add-block` command always draws the new block (`:368-371`);
  - `HomepageView.reload` / `onOpen`;
  - the view closing.
  
  The block is unloaded on those paths. StaticText saves an open draft from its `onunload`; other unsaved inline state, such as VaultSearch's typed query, is lost.
- **Current overrides.** StaticText returns `true` while its editor is open. VaultSearch returns `true` while the trimmed query is non-empty (`src/blocks/VaultSearchBlock.ts:45-47`).

### Cleanup

- `BaseBlock.onunload` invalidates the generation, clears the content and header references, cancels the pending refresh and disconnects the width and size observers (`src/blocks/BaseBlock.ts:290-304`). A subclass that overrides `onunload` must call `super.onunload()`, as ImageGallery does (`src/blocks/ImageGalleryBlock.ts:222-223`).
- Everything registered through `registerEvent`, `registerInterval`, `registerDomEvent` or `register` is released by `unload()`.
- DOM appended outside `el` (overlays or dropdowns on `el.doc.body`) must be removed through `register(() => node.remove())`, as VaultSearch does (`src/blocks/VaultSearchBlock.ts:80-87`).
- A timer the block starts and restarts itself (VoiceDictation's elapsed timer and "Saved" flash) keeps one handle, cleared before each restart and in a single `register` cleanup, rather than one `registerInterval` or `register` call per use, which piles up until unload (`src/blocks/VoiceDictationBlock.ts:152-156`, `:304-334`).
- For popout-window safety, `CLAUDE.md` requires `el.doc` / `el.win` / `activeDocument` instead of the bare `document`, and `window.setTimeout` / `window.requestAnimationFrame` / `window.cancelAnimationFrame` for timers. Window-level listeners go on the block's own window: VaultSearch adds its scroll and resize listeners to `inputEl.win` and removes them from that window (`src/blocks/VaultSearchBlock.ts:273-290`).

---

## BlockFactory

```ts
export interface BlockFactory {                                   // src/types.ts:90-103
  type: BlockType;
  displayName: string;
  defaultConfig: Record<string, unknown>;
  defaultSize: { w: number; h: number };
  autoHeight?: boolean;
  create(app: App, instance: BlockInstance, plugin: IHomepagePlugin): BaseBlock;
}
```

| Field | Used by | Notes |
|---|---|---|
| `type` | registry key; the `hp-block-<type>` wrapper class; the placeholder label | Must be a member of `BLOCK_TYPES` (compile-time) |
| `displayName` | Add Block picker (`src/EditToolbar.ts:325`); settings modal heading `Block settings — <title>` and preview default, only for the header-less types, whose `blockTitle` is `''` (`src/modals/BlockSettingsModal.ts:57-58`); edit-mode placeholder header, likewise (`src/grid/BlockWrapper.ts:83-85`) | Not the view-mode header; that is `blockTitle(type)`, passed to `renderHeader` |
| `defaultConfig` | New blocks; clipboard-import allowlist and type check | See the next section |
| `defaultSize` | New blocks: `w = min(defaultSize.w, activeColumns())`, `h = defaultSize.h` (`src/EditToolbar.ts:246-247`) | In grid rows of 80 px and columns |
| `autoHeight` | `GridLayout.shouldAutoHeight` (`src/GridLayout.ts:125`), and through it measurement, persistence and edit-mode sizing | Needs a marked element too |
| `create` | `GridLayout.mountBlock` (view mode), `EditHandleBar` (temporary settings block) | Construct only; no DOM work, since the object may never be rendered |

### The `defaultConfig` contract

`defaultConfig` declares **every config key the block reads**, each with its default. A key with no default of its own is declared as `undefined` (`src/main.ts:37-41`, `src/types.ts:106-110`). It serves three purposes:

1. **Seed for new blocks.** The Add Block picker creates `config: structuredClone(factory.defaultConfig)`, a **deep** copy (`src/EditToolbar.ts:249`).
   - Array and object defaults (`links: []`, `items: []`) are the new block's own, not shared with the factory.
   - Keys declared `undefined` exist in memory but are not written to `data.json`, since JSON serialization omits `undefined` values.
2. **Import allowlist.** `sanitizeImportedConfig(type, config)` (`src/utils/importSanitizer.ts:78-121`) keeps a key that does not start with `_` only when the factory declares it as an own property **and** the imported value matches the declared default's type (`:111-115`). Anything else is stripped and counted in the import summary. A type with no registered factory has no declared keys, so all its non-`_` keys are stripped (`:82`).
3. **Type check** (`matchesDeclaredType`, `:20-26`):

| Declared default | Accepted import value |
|---|---|
| `undefined` or `null` | a string only. Every such key holds text; an imported number used to reach Greeting's `.trim()` as a TypeError on every tick |
| array | any array; **elements are not checked** |
| object | a non-null, non-array object |
| number | a finite number |
| string / boolean | same `typeof` |

**Numeric ranges.** A declared number that passes the type check is also rounded and clamped to its range in `CONFIG_RANGES` (`src/utils/configRanges.ts:10-21`), when the type and key have one (`clampConfigNumber`, `:24-29`, applied at `src/utils/importSanitizer.ts:112`). The table lists the ranges the settings controls offer, for `button-grid`, `bookmarks`, `quotes-list`, `image-gallery`, `recent-files` and `pomodoro`. A key without an entry passes unchanged; the lookup is an own-property check, so `__proto__` finds no range.

What the contract does **not** cover:

- **Other checks.** No enum membership, no string length, no array element shapes for block keys, and no range for a number that has no `CONFIG_RANGES` entry.
- **Load path.** The load path does not type-check config. `isValidBlockInstance` only requires `config` to be a non-array object (`src/validation.ts:220-232`), and `migrateBlockInstance` rewrites a few legacy keys, caps a numeric `button-grid` `columns` at 3 and drops `customCss` from other types (`:126-217`).

So `render` and `renderContentSettings` must treat every config value as `unknown` and coerce it. Existing blocks do this in three ways:

- **Read a ranged number.** `rangedNumber(type, config, key, fallback)` (`src/utils/configRanges.ts:31-36`) returns the value clamped to its `CONFIG_RANGES` entry when it is a finite number, and `fallback` otherwise. QuotesList, RecentFiles and Pomodoro read their numeric settings this way (`src/blocks/QuotesListBlock.ts:108-109`, `src/blocks/RecentFilesBlock.ts:57`, `src/blocks/PomodoroBlock.ts:143-152`). A new numeric setting with a settings range gets an entry in `CONFIG_RANGES` and is read with `rangedNumber`, so import and render agree on the bounds.
- **Clamp numbers.** `Math.max(1, Math.min(3, Math.floor(Number(columns) || 2)))` (`src/blocks/ButtonGridBlock.ts:29`).
- **Check enums against a table.** `clockStyle in CLOCK_STYLES` (`src/blocks/ClockBlock.ts:29`). The `in` operator also accepts inherited names such as `toString`; an own-property check (`Object.prototype.hasOwnProperty.call`, as `importSanitizer` does at `src/utils/importSanitizer.ts:8`) or a `Set` of values (`src/blocks/FolderLinksBlock.ts:23`, `:111`) is stricter.

Special keys:

- **Always stripped.** `apiKey` and `customCss` are stripped on import whether declared or not (`src/utils/importSanitizer.ts:11`, `:85-88`), and export deletes both (`src/settings/HomepageSettingTab.ts:395-404`). `voice-dictation` declares `apiKey: ''` so new blocks carry the slot. `button-grid` leaves `customCss` undeclared on purpose (`src/main.ts:78-80`).
- **Active content.** `static-text` `content`, `html` `html`, and `voice-dictation` `noteTemplate` and `folder` are rendered as Markdown or HTML, or written into new notes. The import confirmation lists their non-empty values, and "Import without content" resets them to their factory defaults (`ACTIVE_CONTENT_KEYS`, `findActiveContent`, `withoutActiveContent`, `src/utils/importSanitizer.ts:144-220`). Link lists count too (`LINK_LISTS`, `:155-159`): a `bookmarks` `url`, `button-grid` `link` or `folder-links` `path` whose URL scheme is not http(s) (`obsidian://`, an OS handler) is listed, and "Import without content" keeps the entry but empties that link (a button's `link` becomes unset). A new key of that kind belongs in `ACTIVE_CONTENT_KEYS`, a new clickable link list in `LINK_LISTS`.
- **`_` keys are not governed by `defaultConfig`.** On import they go through `SHARED_VALIDATORS` (`src/utils/importSanitizer.ts:42-64`). An unknown `_` key is kept if its value is a primitive and stripped otherwise (`:100-110`).
  - Block-specific keys must therefore **not** start with `_` (`src/types.ts:43-48`). Such a key would skip the declared-type check and be treated as shared styling.
  - A factory may still list `_` keys in `defaultConfig` to seed shared styling. Several seed `_titleLabel`. `spacer` seeds `_showTitle`, `_showBorder`, `_showBackground` and `_showHeaderAccent`, all `false` (`src/main.ts:173`).
- **Secrets.** Name a secret field `apiKey`. Encryption at rest is keyed on that field name for any block type (`src/utils/apiKeyLayout.ts:6-22`, `:69-115`), and the key is decrypted into memory on load (`decryptApiKeys`, `:136-175`, which returns a new layout and leaves its input untouched).
  - A key this device cannot decrypt stays ciphertext in memory. Test it with `isEncrypted(apiKey)` and treat a match as "no usable key", never sending it (`src/blocks/VoiceDictationBlock.ts:193-201`, `:415-418`).
  - A voice block has one `apiKey`. `apiKeyProvider` records the service that owns it. `hasProviderKey` checks this association before enabling the microphone and again before starting a recording. The block captures the approved provider and key together for the entire recording.
  - If encryption fails, `persistableLayout` keeps the prior ciphertext and its provider or writes an empty key. A Notice warns that the replacement lives only in memory until a later save succeeds.
  - Duplicate copies both fields. Copy-to-mobile, export and import strip them. `apiKeyProvider` is internal metadata and stays out of `defaultConfig`.
  - The unreadable-key Notice names "the voice notes API key" (`src/main.ts:377`), and the transient-failure Notice names the "voice API key" (`src/main.ts:272`), so a second block type with `apiKey` would get misleading messages.

Keep the factory default and the block's own fallback identical. A block created from the default layout, or edited by hand, lacks keys and gets the fallback instead. Current drift:

| Block | Key | Factory default | Block fallback |
|---|---|---|---|
| folder-links | header label | `_titleLabel: 'Quick links'` (`src/main.ts:70`) | `blockTitle('folder-links')` = `'Folder links'` (`src/blocks/FolderLinksBlock.ts:114`) |
| button-grid | header label | `_titleLabel: 'Button grid'` (`src/main.ts:81`) | `blockTitle('button-grid')` = `'Buttons'` (`src/blocks/ButtonGridBlock.ts:26`) |

Greeting's `name` now defaults to `''` on both sides (`src/main.ts:49`, `src/blocks/GreetingBlock.ts:214`): an empty name greets with the salutation alone, without a trailing comma. Its `salutationPreset` is declared `undefined`: a block that has not picked a preset follows the app language (`getLanguage()`), else English.

`tests/utils/importSanitizer.test.ts:89-166` runs the sanitizer against the production factories (`registerBlocks()`) and checks that exported settings survive a round trip. Add a row there for every new block.

### Registered factories

These are registered in this order, which is also the order of the Add Block picker (`src/main.ts:44-206`). Keys marked \* are declared `undefined`. Behaviour of each block: [../blocks.md](../blocks.md).

| type | Class | displayName | defaultSize (w×h) | autoHeight | Calls `renderHeader` | Declared keys |
|---|---|---|---|---|---|---|
| `greeting` | `GreetingBlock` | Greeting | 1×3 | – | no | `name, showTime, showEmoji, emojiMode, emojiMorning*, emojiAfternoon*, emojiEvening*, emojiNight*, emojiPool, emojiDailySeed, salutationMode, salutationPreset*, salutMorning*, salutAfternoon*, salutEvening*` |
| `clock` | `ClockBlock` | Clock / date | 1×3 | – | no | `showSeconds, showDate, clockStyle, format` |
| `folder-links` | `FolderLinksBlock` | Quick links | 1×3 | – | yes | `_titleLabel, folder, links, folderEmoji, linkAlign` |
| `button-grid` | `ButtonGridBlock` | Button grid | 1×5 | yes (always) | yes | `_titleLabel, columns, items` (+ `customCss`, read but undeclared) |
| `quotes-list` | `QuotesListBlock` | Quotes | 2×3 | yes (not `wrap`) | yes | `source, tag, quotes, _titleLabel, columns, maxItems, quoteStyle, fontStyle, customFont, dailySeed, showNoteTitle, heightMode, textAlign, verticalAlign, showAccentBar` |
| `image-gallery` | `ImageGalleryBlock` | Image gallery | 3×3 | yes (not `fixed`) | yes | `folder, _titleLabel, columns, maxItems, layout, heightMode` |
| `embedded-note` | `EmbeddedNoteBlock` | Embedded note | 1×3 | yes (`grow` only) | only when `showTitle` and the file exists | `filePath, showTitle, heightMode` |
| `static-text` | `StaticTextBlock` | Static text | 1×3 | yes (not `fixed`) | yes | `content, heightMode` |
| `html` | `HtmlBlock` | HTML block | 1×3 | – | yes | `html` |
| `video-embed` | `VideoEmbedBlock` | Video embed | 2×4 | – | yes | `url, shuffleOnLoad` |
| `bookmarks` | `BookmarkBlock` | Bookmarks | 2×3 | – | yes | `_titleLabel, items, columns, showDescriptions` |
| `recent-files` | `RecentFilesBlock` | Recent files | 1×4 | – | yes | `_titleLabel, maxItems, showTimestamp, excludeFolders` |
| `pomodoro` | `PomodoroBlock` | Pomodoro timer | 1×4 | – | yes | `_titleLabel, workMinutes, breakMinutes, longBreakMinutes, sessionsBeforeLong, soundType, autoStartCycle` |
| `spacer` | `SpacerBlock` | Spacer | 1×2 | – | no | `_showTitle, _showBorder, _showBackground, _showHeaderAccent` |
| `random-note` | `RandomNoteBlock` | Random note | 1×4 | yes (always) | yes | `_titleLabel, tag, dailySeed, imageProperty, titleProperty, showImage, showPreview` |
| `voice-dictation` | `VoiceDictationBlock` | Voice notes | 2×3 | – | yes | `folder, triggerMode, provider, apiKey, model, language, noteTemplate` |
| `vault-search` | `VaultSearchBlock` | Vault search | 2×2 | – | yes | `placeholder` |

---

## BlockRegistry

`src/BlockRegistry.ts`, exported as the singleton `BlockRegistry` (`:23`).

| Method | Behaviour | Line |
|---|---|---|
| `register(factory)` | `Map.set` by `factory.type`. A second registration of the same type silently replaces the first | `:6-8` |
| `get(type)` | The factory, or `undefined` | `:10-12` |
| `getAll()` | All factories in insertion order | `:14-16` |
| `clear()` | Empties the map | `:18-20` |

- **Population.** `registerBlocks()` calls `clear()` first (`src/main.ts:43`) and runs at the start of `onload` (`src/main.ts:250`).
- **Consumers.**
  - `GridLayout.shouldAutoHeight` and `mountBlock` (`src/GridLayout.ts:123`, `:582`)
  - `EditHandleBar`'s settings button (`src/grid/EditHandleBar.ts:111`)
  - `BlockSettingsModal` (`src/modals/BlockSettingsModal.ts:55`)
  - `AddBlockModal` (`src/EditToolbar.ts:235`, `:312`)
  - `sanitizeImportedConfig` and `withoutActiveContent` (`src/utils/importSanitizer.ts:80`, `:206`); `findActiveContent` reads `displayName` for the confirmation list (`:181`)
- **Missing factory.** A block whose type has no factory is silently skipped at mount: the wrapper is already built, but it gets no content, no collapse toggle and, in edit mode, no placeholder or handle bar (`src/GridLayout.ts:582-583`).
- **Tests.** Tests that need real factories call `registerBlocks()` (`tests/utils/importSanitizer.test.ts:90`). Tests with stubs call `BlockRegistry.clear()` and then `register(stub)` (`tests/EditToolbar.test.ts:13-19`, `:49-56`).

## BLOCK_META

`export const BLOCK_META: Record<BlockType, { icon: string; desc: string }>` (`src/blockMeta.ts:3-21`).

- **Compile-time completeness.** The `Record<BlockType, …>` type makes an entry mandatory for every member of `BLOCK_TYPES`: a missing one is a `tsc` error.
- **Only consumer.** `AddBlockModal` (`src/EditToolbar.ts:300-334`). Search matches the query against `` `${displayName} ${type} ${desc}` ``, lower-cased (`:296-304`). Each row shows `icon`, `displayName` and `desc`, with `'▪'` as the icon fallback (`:306-315`).
- **Not used elsewhere.** It appears in no other UI: not the settings modal, not the placeholder.

---

## Who writes a block's config

| Path | Code | Result |
|---|---|---|
| Add block | `src/EditToolbar.ts:228-252` | `structuredClone(defaultConfig)`, a deep copy |
| Settings Save | `src/grid/EditHandleBar.ts:101-107` | The whole draft replaces `config`; grid re-mounts |
| Block self-patch | `src/main.ts:603-627` | `{ ...config, ...patch }` on the active platform array, and on an open session's Discard snapshot; no re-mount |
| File or folder renamed | `src/main.ts:503-519`, `src/utils/pathRename.ts` (`followRenameInBlock`) | Every path a config names that the rename concerns: Embedded note `filePath`, the Gallery, Quick links and Voice notes folders, Recent files' `excludeFolders`, the typed note links of Button grid, Quick links and Bookmarks (a value with a URL scheme is left alone), with or without `.md`, and paths inside a renamed folder; a link typed as `[[...]]`, with a heading or an alias, keeps them (`renameLink`, `src/utils/pathRename.ts:30-44`), and a link typed by bare name follows only when that name no longer resolves to another note (`getFirstLinkpathDest`); in both arrays and in an open session's Discard snapshot; when a path changed, every view not being edited is reloaded |
| Duplicate | `src/grid/EditHandleBar.ts:79-90` | `structuredClone` of the current block (including `apiKey`), new id |
| Import | `src/utils/importSanitizer.ts:121-137` | Each block's `config` filtered by `defaultConfig` and the shared validators, numbers clamped to `CONFIG_RANGES`; with "Import without content", the active-content keys reset to their defaults (`:201-220`) |
| Copy desktop to mobile | `src/settings/HomepageSettingTab.ts:283-300` | `fitBlocksToColumns`: clones with new ids, widths and `x` fitted to the mobile columns and packed so no blocks overlap; `apiKey` and `apiKeyProvider` removed |
| Load | `src/validation.ts:126-232` | Legacy keys migrated, `button-grid` `columns` above 3 capped at 3, `customCss` dropped from other types (`:193-203`); `config` must be an object; other values unchecked |

Full flows: [../flows.md](../flows.md).

---

## Adding a new block type

The steps use a hypothetical `note-stats` block, which shows a note's word count and headings. The example exercises every contract above; it is not in the repository.

### 1. Add the type id

Append the id to `BLOCK_TYPES` (`src/types.ts:4-10`). `BlockType`, the validator's allowed set (`src/validation.ts:113`) and the `BLOCK_META` and `BLOCK_TITLES` key types all derive from it. Until you finish step 4, `tsc` reports the missing `BLOCK_META` entry.

```ts
export const BLOCK_TYPES = [
  // …existing ids…
  'voice-dictation', 'vault-search', 'note-stats',
] as const;
```

A type id is permanent. `data.json` stores it. An older plugin version, say on another synced device, that loads a block of a type it does not know keeps it aside in `layout.preserved` instead of dropping it, as long as the block is otherwise well-formed: it is not drawn, a Notice says how many blocks need a newer version, and `toStoredLayout` writes it back at the end of its array on every save (`isUnknownTypeBlock`, `readPreserved`, `toStoredLayout`, `src/validation.ts:238`, `:457`, `:477`; `newerVersionMessage`, `src/utils/loadRecovery.ts:155`; see [../data-model.md](../data-model.md)). The check runs on a migrated copy (block and `config`), so a legacy id such as `tag-grid` counts as known while a preserved block is written back exactly as stored, and a type this version retired (`RETIRED_BLOCK_TYPES`, today `insight`) is dropped as invalid rather than kept. Import and export leave preserved blocks out, and Reset and Copy to mobile drop those of the half they replace (`dropPreserved`, `src/utils/layoutReset.ts`). To rename a type, keep accepting the old id through `migrateBlockInstance`, as `tag-grid` → `button-grid` does (`src/validation.ts:143`).

### 2. Write the block class

Create `src/blocks/NoteStatsBlock.ts`:

```ts
import { Setting, TFile } from 'obsidian';
import { BaseBlock } from './BaseBlock';
import { AUTO_HEIGHT_ATTR } from '../grid/AutoHeight';
import { blockTitle } from '../blockMeta';
import { onOpenClick, openFile } from '../utils/openTarget';

const DEBOUNCE_MS = 300;
const DEFAULT_MAX_HEADINGS = 10;

export class NoteStatsBlock extends BaseBlock {
  render(el: HTMLElement): Promise<void> {
    this.containerEl = el;                        // enables scheduleRender / requestAutoHeight
    el.addClass('note-stats-block');

    // render() runs once per block object: register listeners here only.
    const trigger = () => this.scheduleRender(DEBOUNCE_MS, e => this.renderContent(e));
    this.registerEvent(this.app.vault.on('modify', f => {
      if (f.path === this.liveConfig().filePath) trigger();
    }));

    return this.renderContent(el);                // returned: skeleton + measurement wait for it
  }

  private async renderContent(el: HTMLElement): Promise<void> {
    const gen = this.nextGeneration();
    const cfg = this.liveConfig();
    // Every value is unknown: import checks only the JSON type, load checks nothing.
    const filePath = typeof cfg.filePath === 'string' ? cfg.filePath : '';
    const showHeadings = cfg.showHeadings !== false;
    const max = Math.max(1, Math.min(50, Math.floor(Number(cfg.maxHeadings)) || DEFAULT_MAX_HEADINGS));

    el.empty();
    this.renderHeader(el, blockTitle('note-stats')); // on every path, before any early return
    const body = el.createDiv({ cls: 'note-stats-body' });
    body.setAttribute(AUTO_HEIGHT_ATTR, '');      // the one measured element
    this.observeWidthForAutoHeight(body);         // headings wrap when the block narrows

    const file = this.app.vault.getAbstractFileByPath(filePath);
    if (!(file instanceof TFile)) {
      const hint = body.createDiv({ cls: 'block-empty-hint' });
      hint.createDiv({ cls: 'block-empty-hint-icon', text: '\u{1F4CA}' });
      hint.createDiv({ cls: 'block-empty-hint-text', text: 'No note selected. Set a note path in settings.' });
      return;
    }

    try {
      const text = await this.app.vault.read(file);
      if (this.isStale(gen)) return;              // a newer render owns el now
      const words = text.split(/\s+/).filter(Boolean).length;
      const summary = body.createEl('button', { cls: 'note-stats-summary', text: `${words} words` });
      onOpenClick(summary, evt => openFile(this.app, file, evt)); // Ctrl/Cmd or middle click: new tab
      if (showHeadings) {
        const list = body.createEl('ul', { cls: 'note-stats-headings' });
        const headings = this.app.metadataCache.getFileCache(file)?.headings ?? [];
        for (const h of headings.slice(0, max)) list.createEl('li', { text: h.heading });
      }
    } catch (e) {
      // Inside the content function, so scheduled re-renders show the hint too.
      console.error('[Homepage Blocks] NoteStatsBlock failed to render:', e);
      if (!this.isStale(gen)) this.renderErrorHint(el, 'Couldn’t read this note.');
    }
  }

  // Runs on a temporary, never-rendered block, once per Content-tab visit:
  // read and write `draft` only.
  renderContentSettings(body: HTMLElement, draft: Record<string, unknown>): void {
    new Setting(body).setName('Note path').addText(t => t
      .setValue(typeof draft.filePath === 'string' ? draft.filePath : '')
      .onChange(v => { draft.filePath = v.trim(); }));
    new Setting(body).setName('Show headings').addToggle(t => t
      .setValue(draft.showHeadings !== false)
      .onChange(v => { draft.showHeadings = v; }));
    new Setting(body).setName('Headings shown').setDesc('1 to 50. Leave empty for 10.').addText(t => t
      .setPlaceholder(String(DEFAULT_MAX_HEADINGS))
      .setValue(typeof draft.maxHeadings === 'number' ? String(draft.maxHeadings) : '')
      .onChange(v => {
        const n = parseInt(v, 10);
        if (Number.isFinite(n)) draft.maxHeadings = Math.max(1, Math.min(50, n));
        else delete draft.maxHeadings;            // unset: the block falls back to 10
      }));
  }
}
```

Conventions this follows (`CLAUDE.md`, "What NOT to Do"):

- Build DOM with the Obsidian helpers (`createDiv`, `createEl`, `setText`). Never use `innerHTML`.
- Open files and links through `src/utils/openTarget.ts`, not `workspace.openLinkText`: `openFile(app, file, evt)` for a `TFile` the block holds (a `#` in its name stays part of the path), `openNoteLink(app, raw, evt)` for a typed note link (opened only when it resolves, a Notice otherwise, never an empty new note), `openLinkTarget(app, raw, evt)` for a field that may hold a URL or a note (Bookmarks, Button grid). Wire them with `onOpenClick(el, fn)`, which also handles the middle click; `Keymap.isModEvent` picks a new tab or split. `openLinkText` remains only in `BaseBlock.openLinksOnClick`, for links inside rendered Markdown.
- Prefix `console.warn` / `console.error` messages with `[Homepage Blocks]`. Production builds strip `console.log` / `debug` / `info` / `trace` (`esbuild.config.mjs:18`).
- `@typescript-eslint/no-floating-promises` is an error (`eslint.config.mjs:43`): `void` or `.catch` every promise you don't return.
- `obsidianmd/no-static-styles-assignment` and `obsidianmd/ui/sentence-case` cannot be disabled by comment (`eslint.config.mjs:21-25`). Style through classes or `style.setProperty('--hp-…')` custom properties, and write UI strings in sentence case.

### 3. Register the factory

In `registerBlocks()` (`src/main.ts:42-208`):

```ts
import { NoteStatsBlock } from './blocks/NoteStatsBlock';
// …
BlockRegistry.register({
  type: 'note-stats',
  displayName: 'Note stats',
  // Every key the block reads. maxHeadings has no default of its own (the block falls back to 10).
  defaultConfig: { filePath: '', showHeadings: true, maxHeadings: undefined },
  defaultSize: { w: 1, h: 3 },
  autoHeight: true,
  create: (app, instance, plugin) => new NoteStatsBlock(app, instance, plugin),
});
```

- **Undeclared keys.** A key the block reads but does not declare is stripped from every clipboard import.
- **`undefined` declarations.** A key declared `undefined` accepts only a string on import, so an imported number for `maxHeadings` is stripped. Declare a numeric key with a number default instead, or coerce it with `Number()` at read, as the block does, for a value stored by hand.
- **Numeric ranges.** To have an import clamp `maxHeadings` to the 1–50 the settings offer, add `'note-stats': { maxHeadings: { min: 1, max: 50 } }` to `CONFIG_RANGES` (`src/utils/configRanges.ts:10-21`) and read it with `rangedNumber('note-stats', cfg, 'maxHeadings', DEFAULT_MAX_HEADINGS)` instead of the inline clamp. With `maxHeadings` declared `undefined`, an import keeps only a string, which `clampConfigNumber` leaves alone and `rangedNumber` turns into the fallback at read; declare `maxHeadings: 10` to import and clamp numbers.
- **Picker order.** Registration order is the order shown in the picker.

### 4. Add `BLOCK_META` and the default title

```ts
'note-stats': { icon: '\u{1F4CA}', desc: 'Word count and headings of one note' },
```

and the default header title in `BLOCK_TITLES`, in the same file (`''` for a block that draws no header):

```ts
'note-stats': 'Note stats',
```

### 5. Wire auto-height (only if the content can outgrow its cell)

Two things are required, and one is optional:

- **Required:** `autoHeight: true` on the factory (step 3).
- **Required:** exactly one `AUTO_HEIGHT_ATTR` element per render (step 2).
- **Optional:** `observeWidthForAutoHeight` when the content reflows with width, or `observeSizeForAutoHeight` on the marked element when its height can change without a re-render (late images, folded callouts).

If the block has a height mode that turns auto-height off, add a branch to `GridLayout.shouldAutoHeight` (`src/GridLayout.ts:123-134`). Also leave the marker off in that mode, as StaticText does (`src/blocks/StaticTextBlock.ts:73-76`).

Do not rely on the stored `h` of an auto-height block: layout persists never update it (see [Auto-height helpers](#auto-height-helpers)).

### 6. Save config from view mode (only if needed)

If the block edits its own config outside the settings modal, follow [the inline-edit contract](#saving-your-own-config-the-inline-edit-contract):

1. Call `updateBlockConfig`.
2. Re-render from `liveConfig()` after it resolves.
3. Report `hasUnsavedInlineState()` while unsaved UI is open.

### 7. Add CSS

Add the styles to `styles.css` at the repo root, using Obsidian variables (`--text-muted`, `--background-secondary`, `--color-accent` …).

- **Wrapper hook.** The wrapper class `hp-block-<type>` lets you target the card without `:has()` (`src/grid/BlockWrapper.ts:20-22`).
- **Accent colour.** `--block-accent` is set on the wrapper when `_accentColor` holds a valid hex colour (`src/utils/blockStyling.ts:103-104`).

Conventions: [../styling.md](../styling.md).

```css
/* ── Note stats ─────────────────────────────── */
.note-stats-summary { color: var(--text-muted); }
.note-stats-headings { margin: 4px 0 0; padding-inline-start: 1.2em; }
```

### 8. Optional: default layout and migrations

- **Default layout.** To ship the block in the default layout, add an entry to `DEFAULT_LAYOUT_DATA` (`src/validation.ts:24-104`). Use a fixed id that matches `/^[a-zA-Z0-9_-]+$/`.
- **Renamed keys.** Migrate a renamed config key in `migrateBlockInstance` (`src/validation.ts:126-217`). The migration must be idempotent: delete the legacy key after reading it, and write the new key only while it is unset.

### 9. Test

Tests use vitest with happy-dom. `obsidian` is aliased to `tests/__mocks__/obsidian.ts` (`vitest.config.mts`), and `tests/setup.ts` installs the Obsidian DOM helpers and fake IndexedDB.

- **Mock `Component`.**
  - It mirrors Obsidian's lifecycle: `load()` runs `onload()` once; `unload()` does nothing unless the component was loaded, then unloads the children, runs the `register()` callbacks in reverse order and calls `onunload()` last. Call `block.load()` before `render()`, as `GridLayout.mountBlock` does, or `unload()` skips `onunload()`.
  - `registerEvent` is a no-op; `registerInterval` returns the id and clears the interval on unload; `registerDomEvent` adds the listener (`tests/__mocks__/obsidian.ts:81-112`).
- **Plugin double.** Pass a plugin double that implements what the block calls. `tests/blocks/StaticTextBlock.test.ts:8-30` has one with the real `updateBlockConfig` contract.
- **Auto-height in tests.** happy-dom never lays out, so its `ResizeObserver` never reports a width. Capture the callback and call it by hand (`tests/blocks/ButtonGridBlock.test.ts:6-22`).
- **Import round trip.** Add the type to the round-trip table in `tests/utils/importSanitizer.test.ts:123-134`.

```ts
it('shows the empty hint without a note', async () => {
  const instance: BlockInstance = { id: 'n1', type: 'note-stats', x: 0, y: 0, w: 1, h: 3, config: {} };
  const plugin = { activeBlocks: () => [instance] } as unknown as IHomepagePlugin;
  const app = { vault: { on: () => ({}), getAbstractFileByPath: () => null } } as unknown as App;
  const el = document.body.createDiv();
  await new NoteStatsBlock(app, instance, plugin).render(el);
  expect(el.querySelector('.block-empty-hint')).toBeTruthy();
});
```

### 10. Verify

```bash
npx tsc --noEmit     # zero errors required (strict: true)
npm test             # vitest run
npx eslint src       # obsidianmd rules; there is no npm lint script
```

`npm run build` writes the bundle to `main.js` at the repo root (`esbuild.config.mjs:19`). When the repo sits in a vault's plugins folder, that file is the plugin Obsidian loads.

### Checklist

| # | File | Change |
|---|---|---|
| 1 | `src/types.ts` | Id appended to `BLOCK_TYPES` |
| 2 | `src/blocks/<Name>Block.ts` | Class extending `BaseBlock` |
| 3 | `src/main.ts` | Import and `BlockRegistry.register({...})` in `registerBlocks()`; every read key declared |
| 4 | `src/blockMeta.ts` | Icon and description (`BLOCK_META`); default title (`BLOCK_TITLES`) |
| 5 | `src/GridLayout.ts` | `shouldAutoHeight` branch, only for a `heightMode` opt-out |
| 6 | `styles.css` | Block styles |
| 7 | `src/validation.ts` | Optional default-layout entry; migrations for renamed keys or types |
| 8 | `tests/` | Block test; import round-trip row |
| 9 | `CLAUDE.md`, `docs/` | Block count (17 today), type list, auto-height list, Live Reactivity list |

---

## Pitfalls in the current code

Verified in code. Avoid repeating them in new blocks.

- **Only the first marker is measured.** While StaticText's inline editor is open, the hidden `.static-text-content` (`display: none` through `hp-hidden`, `styles.css:3931`) is the first `[data-auto-height-content]` in document order. It measures 0, so the editor is not measured (`src/blocks/StaticTextBlock.ts:73-76`, `:96-105`; derived from the code, not tested).
- **`renderHeader` reads the snapshot.** A block that changes its own `_` keys through `updateBlockConfig` would not see the new header until a re-mount (`src/blocks/BaseBlock.ts:64`).
- **Self-patches reach only the active platform array** (`src/main.ts:619-626`). A block-owned value that must follow a vault change in both arrays needs a plugin-level handler, as `followRename` is for the paths in block settings (`src/main.ts:503-519`).
- **Content settings run on an unloaded object.** Anything registered from `renderContentSettings` is tied to a component that never ran `load()` (`src/grid/EditHandleBar.ts:108-133`).

## Where comments and `CLAUDE.md` disagree with the code

| Claim | Code |
|---|---|
| `BaseBlock.ts:202` docstring: `observeWidthForAutoHeight` cleanup "is registered automatically via `this.register()`" | Cleanup is in `BaseBlock.onunload` (`:298-302`), as `CLAUDE.md` says; overriding `onunload` without `super.onunload()` leaks the observer, and the size observer too (`:303`) |
| `BaseBlock.ts:189`: "0 skips the initial observe() callback" | The first callback with a non-zero width dispatches a request (`:190-198`). `observeSizeForAutoHeight` does skip its first report (`:211`) |
| `BaseBlock.ts:61`: `renderHeader` respects `_showTitle`, `_titleLabel`, `_titleEmoji` | It also applies `_titleSize` (`:90-91`) and sets or removes the header zone's `role`, `tabindex` and `aria-expanded` (`:76-88`) |
| `src/types.ts` describes special height persistence for automatic blocks | `LayoutPersister` updates only `x/y/w` for automatic cards. Reopening retains stored `h` while the display height is measured again (`src/grid/LayoutPersister.ts:119-131`, `src/grid/CollapseToggle.ts:83-95`). |
| `CLAUDE.md` Lightbox: "ownership is scoped per block instance (`myLightboxAc`) to prevent cross-instance interference" | Per-instance ownership (`myLightboxAc`, `src/blocks/ImageGalleryBlock.ts:205`, `:222-230`) only decides which block closes it on unload; the lightbox itself is a module-level singleton, `activeLightbox` (`:19`), so opening one closes any other (`:38`) |
