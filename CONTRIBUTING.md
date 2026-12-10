# Contributing

Table Column Resizer resizes columns on plain Markdown tables in reading view and Live Preview. Bug reports, feature requests, and pull requests are welcome.

## Reporting bugs and requesting features

Open a [GitHub issue](https://github.com/bubble-wu/obsidian-table-column-resizer/issues).

For a bug, include:

- Obsidian version (Settings → About)
- Operating system
- View mode: **Live Preview** or **reading view**
- Steps to reproduce, and what you expected instead

A feature request can use the same tracker. Describe the table and the behavior you want.

## Local setup and build

The GitHub workflow uses Node.js 18.

```bash
git clone https://github.com/bubble-wu/obsidian-table-column-resizer.git
cd obsidian-table-column-resizer
npm install
npm run build
```

`npm run build` typechecks with `tsc -noEmit` and writes a production `main.js`. `npm run dev` watches the sources and rebuilds `main.js` with an inline sourcemap.

`main.js` is an esbuild bundle and is committed. Edit `main.ts`, `table-resize.ts`, `live-preview.ts`, and `styles.css`, then rebuild. Do not edit `main.js` by hand.

### Load a build in a test vault

Copy `main.js`, `manifest.json`, and `styles.css` into a test vault at `.obsidian/plugins/table-column-resizer/`. Reload Obsidian and enable **Table Column Resizer** under Settings → Community plugins.

To iterate, point that plugin folder at this repository (a symlink works) and leave `npm run dev` running. Reload the plugin in Obsidian after it rebuilds `main.js`.

## Tests

```bash
npm run build
npm test
```

`npm test` bundles `tests/table-resize.test.ts` and runs it with Node's test runner (`scripts/run-tests.mjs`), then checks that table ids in the built `main.js` still match widths saved by older releases (`scripts/verify-table-id.js`). That check reads `main.js`, so build first after you change plugin source.

## Lint

```bash
npm run lint
```

`npm run lint` runs ESLint with `--max-warnings 0`, using the recommended rules from `eslint-plugin-obsidianmd` (`eslint.config.mjs`). `main.js`, `scripts/`, and `tests/` are ignored.

Pull requests to `main` run `npm ci`, `npm run build`, and `npm test` on Node 18 (`.github/workflows/release.yml`). That workflow does not run lint or the end-to-end test, so run lint locally before you open a pull request.

## End-to-end test

`node scripts/e2e/run.mjs` drives a real Obsidian 1.15.1 window with pointer events. It is optional and not part of CI: the AppImage is about 132 MB and a run takes a few minutes.

```bash
npm run build
node scripts/e2e/run.mjs
```

On Linux, `xvfb-run` must be installed (`sudo apt-get install xvfb`). The first run downloads `Obsidian-1.15.1.AppImage` into `/tmp/obsidian-e2e`, extracts it, and installs Playwright under `scripts/e2e/` if it is missing. Set `TCR_OBSIDIAN_APPIMAGE` to reuse an AppImage you already have. What the script checks is listed in [scripts/e2e/README.md](scripts/e2e/README.md).

## Pull requests

Keep each pull request small and focused.

Before opening it:

- `npm run build` and `npm test` pass
- `npm run lint` passes
- Plugin source changes include the rebuilt `main.js`

Follow the [Obsidian plugin guidelines](https://docs.obsidian.md/Plugins/Releasing/Plugin+guidelines):

- Build DOM with Obsidian helpers such as `createEl` and `createDiv`, not `document.createElement`
- Do not use `!important` in CSS
- Do not enumerate the vault (do not list every file, for example on startup)

Do not change the version in `package.json`, `manifest.json`, or `versions.json`, and do not push a tag.

## Releases

The maintainer cuts a release by pushing a git tag. The tag workflow builds `main.js`, `manifest.json`, and `styles.css` and attaches those three files to the GitHub release.
