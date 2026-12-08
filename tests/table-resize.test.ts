import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import {
	buildTableId,
	clampColumnWidth,
	columnWidthsFromStyles,
	commitColumnWidth,
	isLivePreviewTableWidget,
	isSeparatorRow,
	mergeMeasuredWidths,
	normalizedCellsContent,
	planTableSession,
	resolveTableWidths,
	stableTableIdFromRows,
	storeColumnWidths,
	stylesForColumnWidth,
	tableContentForId,
	tableIdForContent,
	tableSurface,
	type ClassedNode,
	type ColumnWidths,
	type SlotMap,
	type TableIdSource,
	type WidthStore,
} from '../table-resize';

/** The id function shipped in 1.1.2. Fixtures must keep producing these ids. */
function legacyTableId(textContent: string, sourcePath: string): string {
	let hash = 5381;
	for (let i = 0; i < textContent.length; i++) {
		hash = ((hash << 5) + hash + textContent.charCodeAt(i)) >>> 0;
	}
	return `${sourcePath}::${hash.toString(36)}`;
}

const LEGACY_SAMPLES = [
	{ textContent: 'Name|Age\nAlice|30', sourcePath: 'notes/test.md' },
	{ textContent: '中文表格 内容 测试', sourcePath: 'daily/2026-10-05.md' },
	{ textContent: '', sourcePath: 'untitled.md' },
	{ textContent: 'x'.repeat(1000) + '😀 emoji', sourcePath: 'a b/c d.md' },
	{ textContent: 'same content', sourcePath: 'file with ::in name.md' },
];

function textOnly(text: string): TableIdSource {
	return { textContent: text };
}

/**
 * A rendered table whose cell text is `cellText` and which also contains a
 * Live Preview control with its own text. Removing that control must leave
 * the cell text, which is what reading view hashes.
 */
function tableWithChrome(cellText: string, chromeText: string): TableIdSource {
	let removed = false;
	const chrome = {
		remove() {
			removed = true;
		},
	};
	const source: TableIdSource = {
		get textContent() {
			return removed ? cellText : cellText + chromeText;
		},
		querySelector() {
			return removed ? null : chrome;
		},
		querySelectorAll() {
			return removed ? [] : [chrome];
		},
		cloneNode() {
			return tableWithChrome(cellText, chromeText);
		},
	};
	return source;
}

function chain(classes: string[], parent: ClassedNode | null): ClassedNode {
	return {
		classList: { contains: (name) => classes.includes(name) },
		parentElement: parent,
	};
}

test('table ids match the 1.1.2 hash for text-only tables', () => {
	for (const sample of LEGACY_SAMPLES) {
		assert.equal(buildTableId(textOnly(sample.textContent), sample.sourcePath), legacyTableId(sample.textContent, sample.sourcePath));
	}
});

test('trimmed cells keep the 1.1.2 id, padding and separator rows do not change it', () => {
	const plain = ['Name', 'Age', 'John', '25'];
	const rows = [
		['Name', 'Age'],
		['------', ':---:'],
		[' John ', ' 25 '],
	];
	const paddedRows = [
		['Name', 'Age'],
		['---', ':-------:'],
		['John', '25'],
	];
	assert.equal(isSeparatorRow(['------', ':---:']), true);
	assert.equal(isSeparatorRow(['Name', '---']), false);
	assert.equal(normalizedCellsContent(rows), 'NameAgeJohn25');
	assert.equal(normalizedCellsContent(paddedRows), normalizedCellsContent(rows));
	const path = 'notes/people.md';
	const stable = stableTableIdFromRows(path, rows);
	assert.equal(stable, stableTableIdFromRows(path, paddedRows));
	assert.equal(stable, buildTableId(textOnly(plain.join('')), path));
	assert.equal(stable, tableIdForContent(path, 'NameAgeJohn25'));
	assert.notEqual(stable, buildTableId(textOnly(' Name  Age  John  25 '), path));
});

test('a 1.1.2 id and an edited slot both keep their widths', () => {
	const path = 'lp-test.md';
	const store: WidthStore = {};
	const slots: SlotMap = {};
	const legacy = buildTableId(textOnly(' Name Age '), path);
	store[legacy] = { 0: 50 };
	const stable = stableTableIdFromRows(path, [['Name', 'Age']]);
	const first = resolveTableWidths(store, slots, path, 0, stable, legacy);
	assert.equal(first.changed, true);
	assert.deepEqual(first.widths, { 0: 50 });
	assert.equal(store[legacy], undefined);
	assert.deepEqual(slots[path], [stable]);

	const edited = stableTableIdFromRows(path, [['Namexyz', 'Age']]);
	const duringEdit = resolveTableWidths(store, slots, path, 0, edited, edited);
	assert.deepEqual(duringEdit.widths, { 0: 50 });
	assert.equal(store[stable], undefined);
	assert.deepEqual(slots[path], [edited]);

	const undone = resolveTableWidths(store, slots, path, 0, stable, stable);
	assert.deepEqual(undone.widths, { 0: 50 });
	assert.deepEqual(slots[path], [stable]);

	store[stable] = { 0: 50 };
	slots[path] = [stable, stable];
	const stolen = resolveTableWidths(store, slots, path, 1, edited, edited);
	assert.equal(stolen.widths, undefined);
	assert.deepEqual(store[stable], { 0: 50 });
	assert.equal(store[edited], undefined);
});

test('the same rendered text in another note is a different table', () => {
	const text = 'NameAgeJohn25';
	const dragId = buildTableId(textOnly(text), 'notes/a.md');
	assert.equal(buildTableId(textOnly(text), 'notes/a.md'), dragId);
	assert.notEqual(buildTableId(textOnly(text), 'notes/b.md'), dragId);
	assert.notEqual(buildTableId(tableWithChrome(text, 'Add row'), 'notes/b.md'), dragId);
});

test('live preview chrome does not change the id shared with reading view', () => {
	const reading = textOnly('NameAgeJohn25');
	const live = tableWithChrome('NameAgeJohn25', 'Add row');
	const path = 'notes/people.md';
	assert.equal(tableContentForId(live), 'NameAgeJohn25');
	assert.equal(buildTableId(live, path), buildTableId(reading, path));
	assert.equal(buildTableId(live, path), legacyTableId('NameAgeJohn25', path));
});

test('empty live preview chrome keeps the raw text content', () => {
	const live = tableWithChrome('NameAge', '');
	assert.equal(tableContentForId(live), 'NameAge');
	assert.equal(buildTableId(live, 'a.md'), legacyTableId('NameAge', 'a.md'));
});

test('an empty measurement does not wipe saved widths', () => {
	const existing = { 0: 248, 1: 120 };
	assert.deepEqual(mergeMeasuredWidths(existing, null), existing);
	assert.deepEqual(mergeMeasuredWidths(existing, columnWidthsFromStyles([{ index: 0, styleWidth: '' }])), existing);
	assert.deepEqual(mergeMeasuredWidths(existing, { 0: 386 }), { 0: 386, 1: 120 });
	const store: WidthStore = { 'note.md::abc': existing };
	storeColumnWidths(store, 'note.md::abc', null);
	assert.deepEqual(store['note.md::abc'], existing);
});

test('column width clamps to the configured limits', () => {
	assert.equal(clampColumnWidth(100, 40, 50, 500), 140);
	assert.equal(clampColumnWidth(100, 1000, 50, 500), 500);
	assert.equal(clampColumnWidth(80, -100, 50, 500), 50);
});

test('styles round-trip through the saved width map', () => {
	const styles = stylesForColumnWidth(180);
	assert.deepEqual(styles, { width: '180px', minWidth: '180px', maxWidth: '180px' });
	const stored = columnWidthsFromStyles([
		{ index: 0, styleWidth: styles.width },
		{ index: 1, styleWidth: '' },
		{ index: 2, styleWidth: '40px' },
	]);
	assert.deepEqual(stored, { 0: 180, 2: 40 });
	assert.equal(columnWidthsFromStyles([{ index: 0, styleWidth: '' }]), null);
	assert.deepEqual(columnWidthsFromStyles([{ index: 0, styleWidth: '50.6px' }]), { 0: 51 });
});

test('widths saved in reading view apply in live preview and the other way around', () => {
	const store: WidthStore = {};
	const id = buildTableId(textOnly('NameAge'), 'notes/people.md');
	const reading = planTableSession(true, tableSurface('reading', false, true), store, id);
	assert.equal(reading.attachHandles, true);
	assert.equal(reading.applyWidths, null);

	const measured = columnWidthsFromStyles([
		{ index: 0, styleWidth: '160px' },
		{ index: 1, styleWidth: '90px' },
	]);
	storeColumnWidths(store, id, measured);

	const cursorInside = planTableSession(true, tableSurface('editor', true, false), store, id);
	assert.equal(cursorInside.surface, 'source');
	assert.equal(cursorInside.attachHandles, false);
	assert.equal(cursorInside.applyWidths, null);
	assert.deepEqual(store[id], { 0: 160, 1: 90 });

	const cursorOutside = planTableSession(true, tableSurface('editor', true, true), store, id);
	assert.equal(cursorOutside.surface, 'live-preview');
	assert.equal(cursorOutside.attachHandles, true);
	assert.deepEqual(cursorOutside.applyWidths, { 0: 160, 1: 90 });

	commitColumnWidth(store, id, 0, 220);
	const backToReading = planTableSession(true, tableSurface('reading', false, true), store, id);
	assert.deepEqual(backToReading.applyWidths, { 0: 220, 1: 90 });

	const sourceMode = planTableSession(true, tableSurface('editor', false, true), store, id);
	assert.equal(sourceMode.attachHandles, false);
	const disabled = planTableSession(false, tableSurface('editor', true, true), store, id);
	assert.equal(disabled.attachHandles, false);
	assert.deepEqual(store[id], { 0: 220, 1: 90 } satisfies ColumnWidths);
	assert.equal(Object.prototype.hasOwnProperty.call(store, 'markdown'), false);
});

test('a drag that ends after the widget unmounts keeps the other columns', () => {
	const store: WidthStore = {};
	const id = 'notes/people.md::abc';
	storeColumnWidths(store, id, { 0: 100, 1: 80 });
	commitColumnWidth(store, id, 1, 140);
	assert.deepEqual(store[id], { 0: 100, 1: 140 });
});

test('live preview widget detection ignores reading view and embeds', () => {
	const widget = chain(['cm-table-widget'], chain(['cm-content'], null));
	const wrapper = chain(['table-wrapper'], widget);
	assert.equal(isLivePreviewTableWidget({ parentElement: wrapper }), true);

	const embed = chain(['markdown-embed'], chain(['cm-table-widget'], null));
	const embeddedTable = chain(['table-wrapper'], embed);
	assert.equal(isLivePreviewTableWidget({ parentElement: embeddedTable }), false);

	const reading = chain(['el-table'], chain(['markdown-preview-view'], null));
	assert.equal(isLivePreviewTableWidget({ parentElement: reading }), false);
	const readingView = chain(['el-table'], chain(['markdown-reading-view'], null));
	assert.equal(isLivePreviewTableWidget({ parentElement: readingView }), false);
	assert.equal(isLivePreviewTableWidget({ parentElement: null }), false);
});
