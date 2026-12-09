# Changelog

## [1.2.3] - 2026-12-09

### Fixed
- Column widths are applied with selectors that outrank Obsidian's table rules in Live Preview and reading view
- The fallback table wrapper is created with Obsidian's element helper
- Startup no longer lists every markdown file before it drops widths for notes that were deleted

## [1.2.2] - 2026-12-08

### Fixed
- Resize handles stay on the column border when content above a table expands or collapses. They are positioned on the table's wrapper, which moves with the table
- Observers attached to a table are released when that table is removed, including when switching notes or when Live Preview rebuilds the table

## [1.2.1] - 2026-12-08

### Changed
- The resize handle is centered on the column border. Hovering shows a short mark in the header cell. While dragging, a guide line runs the full height of the table and disappears when the drag ends

### Fixed
- Live Preview no longer shows a horizontal scrollbar under the table from the resize handle

## [1.2.0] - 2026-12-07

### Added
- Drag to resize table columns in Live Preview. Widths saved in reading view apply in Live Preview and the other way around. Notes stay plain Markdown pipe tables; widths are still stored in plugin data
- While the cursor is inside a table and Obsidian shows the Markdown source, resize handles are hidden. They come back, with the saved widths, when the table renders again

### Fixed
- Column widths survive Live Preview cell edits, including undo. The table id ignores cell padding and alignment-row dashes, and a width saved for a table stays with that table when inline editing changes its text. Widths saved by 1.1.2 still apply
- A column dragged to the minimum width renders at least that wide, in Live Preview and reading view
- Dragging a Live Preview resize handle does not leave a table cell selected
- Saving a drag no longer deletes every stored width when the rebuilt table has no inline cell width. A drag only updates the column that moved. Reloading no longer drops saved widths while the vault file list is still empty
- Live Preview and reading view use the same table id when a cell editor is open. A hidden copy of the previous cell text is not part of the id
- The resize handle sits inside the header cell and above the next cell, so the column edge stays draggable after the table grows a scrollbar

## [1.1.2] - 2026-12-06

### Fixed
- Community review: `minAppVersion` stays 0.15.0. The settings tab no longer calls `SettingTab.update()`, which was added in Obsidian 1.13.0. When one width limit moves the other, that field is updated in the open settings tab.
- Community review: changing a width limit no longer refreshes settings by calling deprecated `display()`. Obsidian 1.13 and later still use declarative settings (`getSettingDefinitions`). `display()` remains only so older app versions can open the settings tab.
- Community review: the resize handle is created with `createDiv` instead of `createEl('div')`.
- Community review: saved column widths are applied without the `Object.entries` cast the review flagged as an unsafe call.

## [1.1.1] - 2026-12-06

### Fixed
- Turning column resizing back on restores handles and saved widths on tables already open in reading view, including embedded notes
- Minimum and maximum column width stay ordered. Raising the minimum above the maximum raises the maximum, and lowering the maximum below the minimum lowers the minimum. Values that are not positive integers are ignored, and invalid stored limits are repaired on load

### Added
- Simplified Chinese README, with the same install, update, and limitation sections as the English README

### Changed
- Documented that merged cells (`colspan` / `rowspan`) are not supported and that widths are applied by cell index
- Install and update instructions now say to check for updates in Community plugins and to download release assets rather than the source archive

## [1.1.0] - 2026-10-05

### Added
- Touch and stylus support: drag handling switched from mouse events to Pointer Events, with pointer capture so tracking continues when the pointer leaves the window and `touch-action: none` on the handle so touch drags are not hijacked by scrolling
- Saved widths for notes that no longer exist are pruned on plugin load, and at most 100 tables per note are remembered, so `data.json` no longer grows without limit
- Disabling the plugin in settings now removes existing resize handles immediately instead of waiting for the next render

### Fixed
- Drag state (document listeners, drag cursor, text selection) is now fully cleaned up when a drag is cancelled (`pointercancel`), not only when it ends
- `setCssStyles` is now feature-detected with a direct style-assignment fallback, so the declared `minAppVersion: 0.15.0` is accurate on app versions that predate the helper

### Changed
- `versions.json` now uses the official flat format (`plugin version → minimum app version`); the previous nested form was ignored by the updater, which fell back to the manifest value

## [1.0.3] - 2026-10-04

### Added
- Declarative settings API (`getSettingDefinitions`) so plugin settings appear in Obsidian's built-in settings search (Obsidian 1.13.0+); the imperative settings UI is kept for older versions
- README: comparison table with similar table plugins

### Changed
- Release workflow now runs `npm ci` and attests build provenance for release assets (GitHub artifact attestations)
- Resize handle is created with Obsidian's `createEl` helper; the fire-and-forget persistence write after a drag is now explicitly marked as ignored

## [1.0.2] - 2026-10-04

### Fixed
- Replace direct style assignments with Obsidian's `setCssStyles` to satisfy the community plugin guidelines
- Type-safe loading of persisted plugin data
- Await persistence writes instead of leaving a floating promise
- Use Obsidian's `createEl` helper instead of `document.createElement`
- Remove `!important` from drag-state styles
- Add `package-lock.json` for reproducible builds; drop the `builtin-modules` dependency

## [1.0.1] - 2026-10-03

### Fixed
- **Plugin failed to load at all**: manifest.json was invalid JSON (missing comma), so Obsidian silently skipped it (#5)
- **Column width capped at 500px**: hardcoded CSS `min/max-width !important` overrode the plugin settings; widths now follow the configured maximum (#4)
- **Persistence was broken**: an async `loadData()` misuse meant widths were never restored, and every drag overwrote the settings file with an empty object — settings and column widths are now stored correctly and separately
- **Dragging from rows below the header did not work**: handles were attached to every cell with a wrong column index; handles now live on header cells only, with correct indices
- Plugin styles no longer override borders, padding, backgrounds, or layout of all tables; only the resize handle itself is styled
- Tables switch to fixed layout while resizing so widths track the mouse precisely

### Changed
- Settings panel in English, with an enable/disable toggle; min/max width accept any positive value
- Removed the unused "default column width" setting

## [1.0.0] - 2025-11-15

### Added
- Initial release of Table Column Resizer plugin
- Drag-to-resize functionality for table columns in reading view
- Persistent column width settings
- Customizable minimum and maximum column widths
- Visual feedback with hover and drag indicators
