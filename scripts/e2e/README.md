# End-to-end test

Drives a real Obsidian 1.15.1 window (AppImage) with pointer events. It is not part of CI: the AppImage is about 132 MB and the run takes a few minutes.

From the repository root, after `npm run build`:

```bash
node scripts/e2e/run.mjs
```

The script downloads `Obsidian-1.15.1.AppImage` into `/tmp/obsidian-e2e` on the first run, extracts it, and installs Playwright next to this file if it is missing. It then starts Obsidian under `xvfb-run` when `DISPLAY` is unset, opens a temporary vault with this plugin trusted and enabled, and checks:

- Live Preview drag with the cursor outside the table keeps the table rendered and does not leave a cell selected
- dragging to the minimum leaves the column at least 50px (`getBoundingClientRect`)
- the last column has no handle
- editing a cell and undoing, and editing a cell and keeping the text, both keep the saved widths
- a reading-view drag works and matches Live Preview
- switching notes does not drop the widths
- quitting and opening the app again restores the widths in Live Preview and reading view
- dragging the same handle again still resizes
- the note stays a pipe table with no width markup

`xvfb-run` must be installed (`sudo apt-get install xvfb`). Set `TCR_OBSIDIAN_APPIMAGE` to reuse an AppImage you already have.
