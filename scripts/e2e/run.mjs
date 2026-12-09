/**
 * End-to-end test against Obsidian 1.15.1.
 * Real pointer events go through Playwright's CDP connection
 * (Input.dispatchMouseEvent). Not run in CI.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const CACHE = process.env.TCR_OBSIDIAN_CACHE || '/tmp/obsidian-e2e';
const APPIMAGE_URL = 'https://github.com/obsidianmd/obsidian-releases/releases/download/v1.15.1/Obsidian-1.15.1.AppImage';
const PORT = Number(process.env.TCR_CDP_PORT || 9333);

const TABLE = `| Name | Age | City | Description |
| --- | --- | --- | --- |
| Ada | 36 | London | Engineer |
| Grace | 45 | New York | Scientist |
`;

const results = [];

function pass(name) {
	results.push({ name, ok: true });
	console.log('PASS', name);
}

function fail(name, error) {
	results.push({ name, ok: false, error: String(error) });
	console.error('FAIL', name);
	console.error(error);
}

// A pre-set DISPLAY on this machine rejects Electron (X11 authorization).
// Always use a private Xvfb server unless we are already inside that re-exec.
if (!process.env.TCR_E2E_XVFB) {
	const child = spawnSync('xvfb-run', ['-a', '-s', '-screen 0 1440x900x24', process.execPath, fileURLToPath(import.meta.url)], {
		stdio: 'inherit',
		env: { ...process.env, TCR_E2E_XVFB: '1', LIBGL_ALWAYS_SOFTWARE: '1' },
	});
	process.exit(child.status ?? 1);
}

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function httpGet(url) {
	return new Promise((resolve, reject) => {
		const req = http.get(url, (res) => {
			let body = '';
			res.on('data', (chunk) => {
				body += chunk;
			});
			res.on('end', () => resolve(body));
		});
		req.on('error', reject);
	});
}

async function ensureApp() {
	fs.mkdirSync(CACHE, { recursive: true });
	const image = process.env.TCR_OBSIDIAN_APPIMAGE || path.join(CACHE, 'Obsidian-1.15.1.AppImage');
	if (!fs.existsSync(image)) {
		console.log('Downloading Obsidian 1.15.1 AppImage...');
		const curl = spawnSync('curl', ['-L', '--fail', '-o', image, APPIMAGE_URL], { stdio: 'inherit' });
		if (curl.status !== 0) throw new Error('Failed to download Obsidian');
		fs.chmodSync(image, 0o755);
	}
	const root = path.join(CACHE, 'squashfs-root');
	if (!fs.existsSync(path.join(root, 'AppRun'))) {
		console.log('Extracting AppImage...');
		const extracted = spawnSync(image, ['--appimage-extract'], { cwd: CACHE, stdio: 'inherit' });
		if (extracted.status !== 0) throw new Error('Failed to extract AppImage');
	}
	return path.join(root, 'AppRun');
}

function ensurePlaywright() {
	const pkg = path.join(HERE, 'node_modules', 'playwright', 'package.json');
	if (!fs.existsSync(pkg)) {
		console.log('Installing Playwright for the e2e script...');
		const installed = spawnSync('npm', ['install', '--no-save', 'playwright@1.49.1'], {
			cwd: HERE,
			stdio: 'inherit',
			env: { ...process.env, PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1' },
		});
		if (installed.status !== 0) throw new Error('Failed to install Playwright');
	}
}

function copyPlugin(vault) {
	for (const file of ['main.js', 'manifest.json', 'styles.css']) {
		const from = path.join(REPO, file);
		if (!fs.existsSync(from)) throw new Error(`Missing ${file}. Run npm run build first.`);
	}
	const pluginDir = path.join(vault, '.obsidian', 'plugins', 'table-column-resizer');
	fs.mkdirSync(pluginDir, { recursive: true });
	for (const file of ['main.js', 'manifest.json', 'styles.css']) {
		fs.copyFileSync(path.join(REPO, file), path.join(pluginDir, file));
	}
	const obsidianDir = path.join(vault, '.obsidian');
	fs.writeFileSync(path.join(obsidianDir, 'community-plugins.json'), '["table-column-resizer"]\n');
	fs.writeFileSync(
		path.join(obsidianDir, 'app.json'),
		JSON.stringify({ livePreview: true, defaultViewMode: 'source', readableLineLength: false, strictLineBreaks: false }, null, 2)
	);
	fs.writeFileSync(
		path.join(obsidianDir, 'appearance.json'),
		JSON.stringify({ theme: 'moonstone', accentColor: '' }, null, 2)
	);
	fs.writeFileSync(
		path.join(obsidianDir, 'core-plugins.json'),
		JSON.stringify(
			{
				'file-explorer': true,
				'global-search': true,
				switcher: true,
				graph: false,
				backlink: false,
				canvas: false,
				'outgoing-link': false,
				'tag-pane': false,
				properties: false,
				'page-preview': false,
				'daily-notes': false,
				templates: false,
				'note-composer': false,
				'command-palette': true,
				editor: true,
				'file-recovery': false,
				sync: false,
				publish: false,
				bases: false,
			},
			null,
			2
		)
	);
}

function writeNotes(vault) {
	fs.writeFileSync(path.join(vault, 'LP Test.md'), `# LP Test\n\n${TABLE}\n`);
	fs.writeFileSync(path.join(vault, 'Other.md'), '# Other\n\nA note without a table.\n');
}

function registerVault(home, vault) {
	const configDir = path.join(home, '.config', 'obsidian');
	fs.mkdirSync(configDir, { recursive: true });
	const id = 'e2e0000000000001';
	fs.writeFileSync(
		path.join(configDir, 'obsidian.json'),
		JSON.stringify(
			{
				vaults: {
					[id]: { path: vault, ts: Date.now(), open: true },
				},
			},
			null,
			2
		)
	);
}

function dataFile(vault) {
	return path.join(vault, '.obsidian', 'plugins', 'table-column-resizer', 'data.json');
}

function readWidths(vault) {
	const file = dataFile(vault);
	if (!fs.existsSync(file)) return {};
	const data = JSON.parse(fs.readFileSync(file, 'utf8'));
	return data.tableWidths || {};
}

function widthEntries(vault) {
	return Object.values(readWidths(vault)).filter((value) => value && Object.keys(value).length > 0);
}

async function waitFor(fn, label, timeout = 30000) {
	const start = Date.now();
	let last;
	while (Date.now() - start < timeout) {
		try {
			const value = await fn();
			if (value) return value;
		} catch (error) {
			last = error;
		}
		await sleep(250);
	}
	throw new Error(`Timed out waiting for ${label}${last ? `: ${last}` : ''}`);
}

async function launchObsidian(appRun, home, vault) {
	const env = {
		...process.env,
		HOME: home,
		XDG_CONFIG_HOME: path.join(home, '.config'),
		XDG_DATA_HOME: path.join(home, '.local', 'share'),
		XDG_RUNTIME_DIR: path.join(home, 'runtime'),
	};
	fs.mkdirSync(env.XDG_RUNTIME_DIR, { recursive: true });
	const child = spawn(
		appRun,
		[
			'--no-sandbox',
			'--disable-gpu',
			'--disable-dev-shm-usage',
			`--remote-debugging-port=${PORT}`,
			'--remote-allow-origins=*',
			`vault=${vault}`,
		],
		{ env, cwd: path.dirname(appRun), stdio: ['ignore', 'pipe', 'pipe'] }
	);
	child.stdout.on('data', (chunk) => process.stdout.write(`[obsidian] ${chunk}`));
	child.stderr.on('data', (chunk) => process.stderr.write(`[obsidian] ${chunk}`));
	await waitFor(async () => {
		try {
			const body = await httpGet(`http://127.0.0.1:${PORT}/json/version`);
			return body.includes('Browser');
		} catch {
			return false;
		}
	}, 'CDP port', 60000);
	return child;
}

async function connect(playwright) {
	const browser = await playwright.chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
	const context = browser.contexts()[0];
	if (!context) throw new Error('No browser context');
	await waitFor(async () => context.pages().length > 0, 'Obsidian window');
	const page = context.pages().find((candidate) => !candidate.url().includes('devtools')) || context.pages()[0];
	await page.bringToFront();
	return { browser, page };
}

async function shot(page, name) {
	const dir = path.join(CACHE, 'shots');
	fs.mkdirSync(dir, { recursive: true });
	await page.screenshot({ path: path.join(dir, `${name}.png`) }).catch(() => {});
}

async function dismissTrust(page) {
	const button = page.getByRole('button', { name: 'Trust author and enable plugins' });
	const visible = await button.isVisible().catch(() => false);
	if (!visible) return false;
	await button.click();
	await sleep(1000);
	return true;
}

async function openNote(page, name) {
	const title = page.locator('.nav-file-title-content', { hasText: name }).first();
	await title.waitFor({ timeout: 20000 });
	await title.click();
	await sleep(400);
}

async function columnWidth(page, selector) {
	const cell = page.locator(selector).first();
	await cell.waitFor({ timeout: 15000 });
	return cell.evaluate((el) => el.getBoundingClientRect().width);
}

async function clickOutsideTable(page) {
	const title = page.locator('.inline-title').first();
	if (await title.count()) {
		await title.click();
		return;
	}
	await page.locator('.cm-header-1, h1').first().click();
}

async function dragHandle(page, handle, deltaX, during) {
	const box = await handle.boundingBox();
	if (!box) throw new Error('Resize handle has no box');
	const y = box.y + Math.min(Math.max(box.height / 2, 8), box.height - 4);
	const x = box.x + box.width / 2;
	const hit = await page.evaluate(({ px, py }) => {
		const el = document.elementFromPoint(px, py);
		const ok = !!(el && (el.classList.contains('table-column-resizer') || el.closest('.table-column-resizer')));
		const name = el ? `${el.tagName}.${String(el.className).split(' ')[0]}` : 'null';
		return { ok, name };
	}, { px: x, py: y });
	if (!hit.ok) throw new Error(`Pointer at the handle center does not hit the resize handle at ${x},${y} (hit ${hit.name})`);
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x + deltaX / 2, y, { steps: 12 });
	if (during) await during();
	await page.mouse.move(x + deltaX, y, { steps: 12 });
	await page.mouse.up();
	await page.mouse.move(40, 40);
	await sleep(500);
}

async function handleCenters(page, tableSelector) {
	return page.evaluate((selector) => {
		const table = document.querySelector(selector);
		if (!table) return [];
		const header = table.rows[0];
		if (!header) return [];
		const anchor = table.parentElement;
		return [...header.cells].slice(0, -1).map((cell, index) => {
			const handle = [...anchor.children].find(
				(child) => child.classList.contains('table-column-resizer') && child.getAttribute('data-col') === String(index)
			);
			const cellBox = cell.getBoundingClientRect();
			if (!handle) return { border: cellBox.right, center: Number.NaN };
			const handleBox = handle.getBoundingClientRect();
			return { border: cellBox.right, center: handleBox.left + handleBox.width / 2 };
		});
	}, tableSelector);
}

function assertCenters(centers, where) {
	if (!centers.length) throw new Error(`No handles to measure in ${where}`);
	for (const item of centers) {
		if (Math.abs(item.center - item.border) > 1) {
			throw new Error(`${where} handle center ${item.center} is not on the border ${item.border}`);
		}
	}
}

async function assertNoDetachedWatchers(page, where) {
	const info = await page.evaluate(() => {
		const plugin = app.plugins.plugins['table-column-resizer'];
		let tracked = 0;
		let detached = 0;
		plugin.tableWatchers.forEach((_observer, table) => {
			tracked += 1;
			if (!table.isConnected) detached += 1;
		});
		return { tracked, detached, connected: document.querySelectorAll('table[data-resizable]').length };
	});
	if (info.detached !== 0 || info.tracked > info.connected) {
		throw new Error(`Table observers leaked ${where}: ${JSON.stringify(info)}`);
	}
}

async function assertHandlesFollowLayoutShift(page, tableSelector) {
	const before = await page.evaluate((selector) => {
		const table = document.querySelector(selector);
		const box = table.getBoundingClientRect();
		return { top: box.top, height: box.height };
	}, tableSelector);
	await page.evaluate((selector) => {
		const table = document.querySelector(selector);
		const anchor = table.parentElement;
		const spacer = document.createElement('div');
		spacer.id = 'tcr-layout-spacer';
		spacer.style.height = '180px';
		anchor.parentElement.insertBefore(spacer, anchor);
	}, tableSelector);
	await sleep(50);
	const after = await page.evaluate((selector) => {
		const table = document.querySelector(selector);
		const box = table.getBoundingClientRect();
		return { top: box.top, height: box.height };
	}, tableSelector);
	if (after.top < before.top + 120) throw new Error(`Layout shift did not move the table (${before.top} -> ${after.top})`);
	if (Math.abs(after.height - before.height) > 1) throw new Error(`Layout shift resized the table (${before.height} -> ${after.height})`);
	assertCenters(await handleCenters(page, tableSelector), 'reading view after a layout shift');
	await page.evaluate(() => document.getElementById('tcr-layout-spacer')?.remove());
	await sleep(50);
	assertCenters(await handleCenters(page, tableSelector), 'reading view after the layout shift is removed');
}

async function assertGuideDuringDrag(page, tableSelector) {
	const metrics = await page.evaluate((selector) => {
		const table = document.querySelector(selector);
		const guide = document.querySelector('.table-column-resizer-guide');
		if (!table || !guide) return { missing: !guide };
		const tableBox = table.getBoundingClientRect();
		const guideBox = guide.getBoundingClientRect();
		return {
			tableTop: tableBox.top,
			tableBottom: tableBox.bottom,
			guideTop: guideBox.top,
			guideBottom: guideBox.bottom,
		};
	}, tableSelector);
	if (metrics.missing) throw new Error('Guide line is missing during the drag');
	if (Math.abs(metrics.guideTop - metrics.tableTop) > 1 || Math.abs(metrics.guideBottom - metrics.tableBottom) > 1) {
		throw new Error(`Guide does not span the table: ${JSON.stringify(metrics)}`);
	}
}

async function livePreviewOverflow(page) {
	return page.evaluate(() => {
		const wrap = document.querySelector('.cm-table-widget > .table-wrapper') || document.querySelector('.cm-table-widget .table-wrapper');
		if (!wrap) return null;
		const parent = wrap.getBoundingClientRect();
		const table = wrap.querySelector('table');
		const tableBox = table ? table.getBoundingClientRect() : null;
		const handles = [...wrap.querySelectorAll('.table-column-resizer')].map((handle) => handle.getBoundingClientRect());
		const overflow = getComputedStyle(wrap).overflowX;
		const handlePast = handles.some((box) => box.right > parent.right + 1 || box.left < parent.left - 1);
		const tablePast = tableBox ? tableBox.right > parent.right + 1 || tableBox.left < parent.left - 1 : true;
		const scrolls = overflow === 'auto' || overflow === 'scroll';
		return {
			scroll: wrap.scrollWidth,
			client: wrap.clientWidth,
			overflow,
			handlePast,
			tablePast,
			scrollbar: scrolls && wrap.scrollWidth > wrap.clientWidth,
		};
	});
}

async function stopObsidian(child) {
	if (!child || child.killed) return;
	child.kill('SIGTERM');
	await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(5000)]);
	if (child.exitCode === null) child.kill('SIGKILL');
}

async function main() {
	const appRun = await ensureApp();
	ensurePlaywright();
	const imported = await import('playwright');
	const playwright = imported.chromium ? imported : imported.default;
	const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tcr-home-'));
	const vault = path.join(home, 'vault');
	fs.mkdirSync(vault, { recursive: true });
	copyPlugin(vault);
	writeNotes(vault);
	registerVault(home, vault);

	let child = await launchObsidian(appRun, home, vault);
	let page;
	try {
		({ page } = await connect(playwright));
		await sleep(1500);
		await dismissTrust(page);
		await page.keyboard.press('Escape').catch(() => {});
		await openNote(page, 'LP Test');
		await waitFor(async () => (await page.locator('.cm-table-widget table').count()) > 0, 'live preview table', 30000);
		await waitFor(async () => {
			const layout = await page.locator('.cm-table-widget').evaluateAll((widgets) =>
				widgets.map((widget) => {
					const headers = widget.querySelectorAll('th').length;
					const handles = widget.querySelectorAll('.table-column-resizer').length;
					const inLast = widget.querySelector('tr:first-child th:last-child .table-column-resizer, thead th:last-child .table-column-resizer');
					return headers > 1 && handles === headers - 1 && !inLast;
				})
			);
			return layout[0] === true;
		}, 'one handle on every column but the last', 20000);

		const layout = await page.locator('.cm-table-widget').evaluateAll((widgets) =>
			widgets.map((widget) => ({
				th: widget.querySelectorAll('th').length,
				handles: widget.querySelectorAll('.table-column-resizer').length,
				inCells: widget.querySelectorAll('th .table-column-resizer').length,
			}))
		);
		console.log('table layout', JSON.stringify(layout));
		const headers = await page.locator('.cm-table-widget thead th, .cm-table-widget tr:first-child th').count();
		const headerCount = headers || (await page.locator('.cm-table-widget th').count());
		const handles = await page.locator('.cm-table-widget .table-column-resizer').count();
		if (headerCount < 2) throw new Error(`Expected several header cells, saw ${headerCount}`);
		if (handles !== headerCount - 1) throw new Error(`Expected ${headerCount - 1} handles, saw ${handles} layout=${JSON.stringify(layout)}`);
		const lastHasHandle = await page.locator('.cm-table-widget th').last().locator('.table-column-resizer').count();
		if (lastHasHandle !== 0) throw new Error('Last column has a resize handle');
		pass('last column has no handle');

		assertCenters(await handleCenters(page, '.cm-table-widget table'), 'Live Preview');
		pass('live preview handle is centered on the column border');
		const overflowBefore = await livePreviewOverflow(page);
		if (!overflowBefore) throw new Error('Live Preview table wrapper was not found');
		if (overflowBefore.handlePast || overflowBefore.tablePast || overflowBefore.scrollbar) {
			throw new Error(`Live Preview wrapper overflows before drag ${JSON.stringify(overflowBefore)}`);
		}
		pass('live preview table wrapper does not overflow horizontally');

		const firstHandle = page.locator('.cm-table-widget .table-column-resizer').first();
		const before = await columnWidth(page, '.cm-table-widget th');
		await dragHandle(page, firstHandle, 140, () => assertGuideDuringDrag(page, '.cm-table-widget table'));
		if ((await page.locator('.table-column-resizer-guide').count()) !== 0) throw new Error('Guide line remained after the drag');
		pass('drag guide spans the table and is removed afterwards');
		const overflowAfter = await livePreviewOverflow(page);
		if (overflowAfter && (overflowAfter.handlePast || overflowAfter.tablePast || overflowAfter.scrollbar)) {
			throw new Error(`Live Preview wrapper overflows after drag ${JSON.stringify(overflowAfter)}`);
		}
		const after = await columnWidth(page, '.cm-table-widget th');
		if (!(await page.locator('.cm-table-widget table').count())) throw new Error('Table was replaced by source');
		const selected = await page.locator('.cm-table-widget .is-selected').count();
		if (selected !== 0) throw new Error(`Cell stayed selected (${selected})`);
		if (after < before + 40) throw new Error(`Drag did not widen the column (${before} -> ${after})`);
		await waitFor(async () => widthEntries(vault).length > 0, 'saved width');
		const note = fs.readFileSync(path.join(vault, 'LP Test.md'), 'utf8');
		if (/<table|table-column|style\s*=/i.test(note)) throw new Error('Note contains width markup');
		if (!note.includes('| Name |')) throw new Error('Note is no longer a pipe table');
		pass('live preview drag keeps the table rendered, selects nothing, and leaves the note plain');

		const savedAfterFirst = JSON.stringify(readWidths(vault));
		const secondBefore = await columnWidth(page, '.cm-table-widget th');
		await dragHandle(page, page.locator('.cm-table-widget .table-column-resizer').first(), 70);
		const secondAfter = await columnWidth(page, '.cm-table-widget th');
		if (secondAfter < secondBefore + 20) throw new Error(`Second drag did nothing (${secondBefore} -> ${secondAfter})`);
		if (widthEntries(vault).length === 0) throw new Error('Second drag wiped saved widths');
		pass('repeated drag on the same handle still resizes');

		await dragHandle(page, page.locator('.cm-table-widget .table-column-resizer').first(), -800);
		const clamped = await columnWidth(page, '.cm-table-widget th');
		if (clamped < 50) throw new Error(`Column rendered ${clamped}px, below the 50px minimum`);
		if (widthEntries(vault).length === 0) throw new Error('Minimum drag wiped saved widths');
		const afterMinDrag = await columnWidth(page, '.cm-table-widget th');
		await dragHandle(page, page.locator('.cm-table-widget .table-column-resizer').first(), 80);
		const widenedAgain = await columnWidth(page, '.cm-table-widget th');
		if (widenedAgain < afterMinDrag + 30) throw new Error(`Handle was dead after the minimum drag (${afterMinDrag} -> ${widenedAgain})`);
		pass(`minimum clamp holds (rendered ${Math.round(clamped)}px) and the handle still drags`);

		const beforeEdit = JSON.stringify(readWidths(vault));
		await page.locator('.cm-table-widget td', { hasText: 'Ada' }).first().click();
		await page.keyboard.type('X');
		await page.keyboard.press('Control+z');
		await clickOutsideTable(page);
		await sleep(800);
		if (JSON.stringify(readWidths(vault)) === '{}' || widthEntries(vault).length === 0) {
			throw new Error(`Edit+undo wiped widths. Before ${beforeEdit} after ${JSON.stringify(readWidths(vault))}`);
		}
		pass('edit and undo keep widths');
		await assertNoDetachedWatchers(page, 'after a live preview rebuild');
		pass('rebuilding a table releases its observer');

		await page.locator('.cm-table-widget td', { hasText: 'Grace' }).first().click();
		await page.keyboard.type('Z');
		await clickOutsideTable(page);
		await sleep(800);
		const kept = fs.readFileSync(path.join(vault, 'LP Test.md'), 'utf8');
		if (!kept.includes('Z') && !kept.includes('GraceZ')) throw new Error('Edit was not written to the note');
		if (/<table|table-column|style\s*=/i.test(kept)) throw new Error('Kept edit wrote width markup');
		if (widthEntries(vault).length === 0) throw new Error('Keeping an edit wiped widths');
		pass('edit and keep keeps widths and a plain pipe table');

		const lpWidth = await columnWidth(page, '.cm-table-widget th');
		await page.keyboard.press('Control+e');
		await waitFor(async () => (await page.locator('.markdown-reading-view table, .markdown-preview-view table').count()) > 0, 'reading view table');
		const readingSelector = (await page.locator('.markdown-reading-view th').count())
			? '.markdown-reading-view th'
			: '.markdown-preview-view th';
		const readingWidth = await columnWidth(page, readingSelector);
		if (Math.abs(readingWidth - lpWidth) > 20) throw new Error(`Reading width ${readingWidth} does not match Live Preview ${lpWidth}`);
		const readingTable = (await page.locator('.markdown-reading-view table').count())
			? '.markdown-reading-view table'
			: '.markdown-preview-view table';
		const readingRoot = readingTable.startsWith('.markdown-reading-view')
			? '.markdown-reading-view'
			: '.markdown-preview-view';
		const readingHandle = page.locator(`${readingRoot} .table-column-resizer`).first();
		await readingHandle.waitFor({ timeout: 10000 });
		assertCenters(await handleCenters(page, readingTable), 'reading view');
		pass('reading view handle is centered on the column border');
		await assertHandlesFollowLayoutShift(page, readingTable);
		pass('reading view handles stay on the border after a layout shift');
		const readingBefore = readingWidth;
		await dragHandle(page, readingHandle, 90, () => assertGuideDuringDrag(page, readingTable));
		if ((await page.locator('.table-column-resizer-guide').count()) !== 0) throw new Error('Reading-view guide remained after the drag');
		pass('reading view drag guide spans the table and is removed afterwards');
		const readingAfter = await columnWidth(page, readingSelector);
		if (readingAfter < readingBefore + 30) throw new Error(`Reading view drag did nothing (${readingBefore} -> ${readingAfter})`);
		if (widthEntries(vault).length === 0) throw new Error('Reading view drag wiped widths');
		await page.keyboard.press('Control+e');
		await waitFor(async () => (await page.locator('.cm-table-widget th').count()) > 0, 'back to live preview');
		let lpAgain = 0;
		try {
			await waitFor(async () => {
				lpAgain = await columnWidth(page, '.cm-table-widget th');
				return Math.abs(lpAgain - readingAfter) <= 20;
			}, 'live preview to show the reading-view width', 8000);
		} catch (error) {
			throw new Error(`${error.message}. Live Preview ${lpAgain}, reading ${readingAfter}, data ${JSON.stringify(readWidths(vault))}`);
		}
		pass('reading view drag works and matches live preview');

		const beforeSwitch = JSON.stringify(readWidths(vault));
		await openNote(page, 'Other');
		await sleep(500);
		await openNote(page, 'LP Test');
		await waitFor(async () => (await page.locator('.cm-table-widget .table-column-resizer').count()) > 0, 'handles after switching notes');
		if (widthEntries(vault).length === 0) throw new Error(`Switching notes wiped widths. Before ${beforeSwitch}`);
		const afterSwitch = await columnWidth(page, '.cm-table-widget th');
		if (Math.abs(afterSwitch - lpAgain) > 20) throw new Error(`Width changed across notes (${lpAgain} -> ${afterSwitch})`);
		pass('switching notes keeps widths');
		await assertNoDetachedWatchers(page, 'after switching notes');
		pass('switching notes does not keep observers for removed tables');

		const beforeReload = await columnWidth(page, '.cm-table-widget th');
		const saved = JSON.stringify(readWidths(vault));
		await stopObsidian(child);
		child = null;
		await waitFor(async () => {
			try {
				await httpGet(`http://127.0.0.1:${PORT}/json/version`);
				return false;
			} catch {
				return true;
			}
		}, 'CDP port to close', 15000).catch(() => {});
		await sleep(500);
		child = await launchObsidian(appRun, home, vault);
		({ page } = await connect(playwright));
		await sleep(1500);
		await dismissTrust(page);
		await page.keyboard.press('Escape').catch(() => {});
		await openNote(page, 'LP Test');
		await waitFor(async () => (await page.locator('.cm-table-widget .table-column-resizer').count()) > 0, 'handles after reload', 20000);
		let reloaded = 0;
		try {
			await waitFor(async () => {
				reloaded = await columnWidth(page, '.cm-table-widget th');
				return Math.abs(reloaded - beforeReload) <= 20;
			}, 'saved width after reload', 8000);
		} catch (error) {
			throw new Error(`${error.message}. Before ${beforeReload}, now ${reloaded}. data before ${saved} after ${JSON.stringify(readWidths(vault))}`);
		}
		if (widthEntries(vault).length === 0) {
			throw new Error(`Reload wiped data.json. Before ${saved} after ${JSON.stringify(readWidths(vault))}`);
		}
		await page.keyboard.press('Control+e');
		await waitFor(async () => (await page.locator('.markdown-reading-view th, .markdown-preview-view th').count()) > 0, 'reading view after reload');
		const readingSelector2 = (await page.locator('.markdown-reading-view th').count())
			? '.markdown-reading-view th'
			: '.markdown-preview-view th';
		const readingReloaded = await columnWidth(page, readingSelector2);
		if (Math.abs(readingReloaded - beforeReload) > 20) {
			throw new Error(`Reload lost the reading-view width (${beforeReload} -> ${readingReloaded})`);
		}
		pass('reload restores widths in live preview and reading view');

		const keptWidths = JSON.stringify(readWidths(vault));
		await page.evaluate(async () => {
			const plugin = app.plugins.plugins['table-column-resizer'];
			const before = JSON.stringify(plugin.tableWidths);
			plugin.tableWidths['gone.md::dead'] = { 0: 120 };
			plugin.tableSlots['gone.md'] = ['gone.md::dead'];
			const changed = plugin.pruneStaleWidths();
			if (!changed) throw new Error('prune did not drop the deleted note');
			await plugin.persist();
			if (plugin.tableWidths['gone.md::dead'] || plugin.tableSlots['gone.md']) {
				throw new Error('deleted note widths remained after prune');
			}
			if (JSON.stringify(plugin.tableWidths) !== before) throw new Error('prune changed widths for a note that still exists');
		});
		const afterPrune = JSON.stringify(readWidths(vault));
		if (afterPrune.includes('gone.md')) throw new Error(`Deleted note stayed in data.json: ${afterPrune}`);
		if (afterPrune !== keptWidths) throw new Error(`Prune rewrote live widths. Before ${keptWidths} after ${afterPrune}`);
		pass('pruning keeps widths for existing notes and drops deleted ones');

		const finalNote = fs.readFileSync(path.join(vault, 'LP Test.md'), 'utf8');
		if (/<table|table-column|style\s*=/i.test(finalNote)) throw new Error('Final note contains width markup');
		pass('note file never stores width markup');
	} catch (error) {
		if (page) await shot(page, 'failure');
		fail('e2e', error);
	} finally {
		await stopObsidian(child);
	}

	const failed = results.filter((result) => !result.ok);
	console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
	if (failed.length) process.exit(1);
}

main().catch((error) => {
	console.error(error);
	process.exit(1);
});
