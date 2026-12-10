English | [简体中文](README.zh-CN.md)

# Table Column Resizer for Obsidian

An Obsidian plugin that lets you resize Markdown table columns by dragging their edges — no code blocks, no migration. Your notes stay plain Markdown.

**Download:** [Open in Obsidian](https://obsidian.md/plugins?id=table-column-resizer) · [Latest release](https://github.com/bubble-wu/obsidian-table-column-resizer/releases/latest) (`main.js`, `manifest.json`, `styles.css`)

![Drag to resize table columns in Live Preview and reading view](screenshots/demo.gif)

**Author**: [bubble](https://github.com/bubble-wu)

## Why this plugin

Your notes stay **standard Markdown pipe tables**. Nothing is embedded in your notes — no `table` code blocks, no hidden markup in the file, no lock-in. Disable the plugin any time and your tables are still perfectly valid Markdown, everywhere.

| | Table Column Resizer | Better Tables | Advanced Tables |
|---|---|---|---|
| Works on standard Markdown tables | ✅ | ❌ requires a `table` code block | ✅ |
| Drag to resize columns | ✅ | ✅ | ❌ |
| Widths persist across restarts | ✅ | ✅ | — |
| Notes stay portable plain Markdown | ✅ | widths stored in a hidden comment inside a code block | ✅ |

[Advanced Tables](https://github.com/tgrosinger/advanced-tables-obsidian) is a great complement: it focuses on table editing and navigation, while this plugin handles visual column widths.

## Features

- **Drag to resize**: grab a column edge in the header row and drag
- **Mouse & touch**: pointer-event based, works with mouse, touch and stylus
- **Persistent**: widths are saved per table and restored across restarts
- **Reading view and Live Preview**: drag columns in either mode. Widths saved in one show up in the other
- **Customizable limits**: set a minimum and maximum column width
- **Theme friendly**: styles are scoped to the resize handle and don't fight your theme

## Installation

Install from the official directory (recommended): open <https://obsidian.md/plugins?id=table-column-resizer> and click **Open in Obsidian**, or in Obsidian go to Settings → Community plugins → Browse and search for "Table Column Resizer".

To update a directory-installed plugin, go to Settings → Community plugins → Current plugins and click **Check for updates**. If an update is available, click **Update** next to Table Column Resizer, or **Update all** to update all plugins.

Or manually:

1. Download the `main.js`, `manifest.json`, and `styles.css` assets from the [latest release](https://github.com/bubble-wu/obsidian-table-column-resizer/releases/latest). The **Source code (zip)** and **Source code (tar.gz)** archives are not the built plugin.
2. Copy them into your vault: `.obsidian/plugins/table-column-resizer/`
3. Reload Obsidian, then enable the plugin in Settings → Community plugins

### Development

```bash
git clone https://github.com/bubble-wu/obsidian-table-column-resizer.git
cd obsidian-table-column-resizer
npm install
npm run build   # outputs main.js
node scripts/e2e/run.mjs   # optional: Obsidian 1.15.1 GUI test, see scripts/e2e/README.md
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for bug reports, tests, lint, and pull requests.

## Usage

1. Add a Markdown table to a note:
   ```markdown
   | Name | Age | City | Description |
   |------|-----|------|-------------|
   | John | 25  | NYC  | Software developer |
   | Jane | 30  | LA   | Product manager |
   ```
2. Open the note in reading view (`Cmd/Ctrl + E`) or Live Preview
3. Drag the right edge of a header cell (except the last column) to resize that column. With a mouse, hover over the header cell to reveal the handle; with touch or a stylus, press and drag the same edge. In Live Preview, drag the handle on the rendered table. Clicking a cell still edits the table; while the table is shown as Markdown source, the handles are hidden and return when it renders again
4. Widths are saved when you finish dragging, and restored the next time the table is rendered, in either mode

## Settings

| Setting | Default | Description |
|---------|---------|-------------|
| Enable column resizing | on | Toggle resizing without disabling the plugin |
| Minimum column width | 50px | Smallest allowed column width |
| Maximum column width | 500px | Largest allowed column width |

Widths are keyed by note path and the table's cell text. Spaces used to line the pipes up, and the dashes in the separator row, are ignored. Editing a cell keeps that table's widths; a different table does not reuse them. Widths saved by older versions of the plugin still apply.

Turning resizing on puts handles back on tables already open in reading view and Live Preview and restores their saved widths. Turning it off removes those handles immediately.

Minimum and maximum width must be positive whole numbers of pixels. The minimum cannot exceed the maximum: if you set one past the other, the other limit is adjusted to match.

## Known limitations

- The last column has no resize handle and cannot be resized directly
- Tables with identical rendered text content in the same note share their saved widths
- Merged cells are not supported. `colspan` and `rowspan` are ignored, and a width is applied by cell index (the cell at that position in each row), not by visual column slot

## License

MIT — see [LICENSE](LICENSE).
