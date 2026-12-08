/**
 * Pure table-resize helpers. No Obsidian or DOM globals, so node tests can
 * cover table identity, width persistence, and the Live Preview mode switch.
 */

/** Chrome Obsidian paints inside a Live Preview table that is not cell text. */
export const TABLE_CHROME_SELECTOR = [
	'.table-row-btn',
	'.table-col-btn',
	'.table-row-drag-handle',
	'.table-col-drag-handle',
	'.edit-block-button',
].join(', ');

export interface TableIdSource {
	textContent?: string | null;
	querySelector?: (selector: string) => unknown;
	cloneNode?: (deep?: boolean) => TableIdSource;
	querySelectorAll?: (selector: string) => ArrayLike<{ remove: () => void }>;
}

/**
 * Text hashed into a table id.
 * A source with no DOM (the regression fixtures) uses `textContent` as-is, so
 * existing saved widths keep their ids. A rendered table that contains Live
 * Preview chrome is cloned and that chrome is removed first, so the id matches
 * the same table in reading view.
 */
export function tableContentForId(table: TableIdSource): string {
	const raw = table.textContent ?? '';
	if (typeof table.querySelector !== 'function' || typeof table.cloneNode !== 'function') {
		return raw;
	}
	if (!table.querySelector(TABLE_CHROME_SELECTOR)) return raw;
	const clone = table.cloneNode(true);
	const chrome = typeof clone.querySelectorAll === 'function' ? clone.querySelectorAll(TABLE_CHROME_SELECTOR) : [];
	for (let i = 0; i < chrome.length; i++) chrome[i].remove();
	return clone.textContent ?? '';
}

/**
 * source path + djb2 of the raw table text. This is the 1.1.2 id.
 * The hash loop stays in this function so the bundle check can run it on its own.
 */
export function buildTableId(table: TableIdSource, sourcePath: string): string {
	const content = tableContentForId(table);
	let hash = 5381;
	for (let i = 0; i < content.length; i++) {
		hash = ((hash << 5) + hash + content.charCodeAt(i)) >>> 0;
	}
	return `${sourcePath}::${hash.toString(36)}`;
}

/** djb2, matching the hash inlined in {@link buildTableId}. */
export function hashTableContent(content: string): string {
	let hash = 5381;
	for (let i = 0; i < content.length; i++) {
		hash = ((hash << 5) + hash + content.charCodeAt(i)) >>> 0;
	}
	return hash.toString(36);
}

export function tableIdForContent(sourcePath: string, content: string): string {
	return `${sourcePath}::${hashTableContent(content)}`;
}

/** Trim ends and non-breaking spaces. Internal spaces stay, so words are not joined. */
export function normalizeCellText(text: string): string {
	return text.replace(/\u00a0/g, ' ').trim();
}

/** A markdown separator cell: optional colons and one or more dashes. */
export function isSeparatorCell(text: string): boolean {
	return /^:?-+:?$/.test(normalizeCellText(text));
}

/**
 * Alignment rows (`---`, `:---:`, padded dashes) are not table content.
 * A row of them is ignored so restyling the separator does not change the id.
 */
export function isSeparatorRow(cells: string[]): boolean {
	let sawRule = false;
	for (const cell of cells) {
		const text = normalizeCellText(cell);
		if (!text) continue;
		if (!isSeparatorCell(text)) return false;
		sawRule = true;
	}
	return sawRule;
}

/**
 * Cell text used for the stable id. Separator rows are dropped. Each remaining
 * cell is trimmed, so pipe-padding and alignment spaces do not change the id.
 * With no rows, the raw string is used so the 1.1.2 fixtures stay valid.
 */
export function normalizedCellsContent(rows: string[][], fallbackText = ''): string {
	if (rows.length === 0) return fallbackText;
	let content = '';
	for (const row of rows) {
		if (isSeparatorRow(row)) continue;
		for (const cell of row) content += normalizeCellText(cell);
	}
	return content;
}

export function stableTableIdFromRows(sourcePath: string, rows: string[][], fallbackText = ''): string {
	return tableIdForContent(sourcePath, normalizedCellsContent(rows, fallbackText));
}

export interface SlotMap {
	[sourcePath: string]: string[];
}

export interface WidthResolve {
	id: string;
	widths: ColumnWidths | undefined;
	changed: boolean;
}

/**
 * Find widths for a table and keep them attached when its id changes.
 * A 1.1.2 id (raw text) is moved onto the stable id when that is what is
 * stored. An inline edit at the same slot moves the previous slot's widths
 * onto the new id, including an undo that restores the old text.
 */
export function resolveTableWidths(
	store: WidthStore,
	slots: SlotMap,
	sourcePath: string,
	slotIndex: number,
	stableId: string,
	legacyId: string
): WidthResolve {
	let changed = false;
	if (!store[stableId] && legacyId !== stableId && store[legacyId]) {
		store[stableId] = store[legacyId];
		delete store[legacyId];
		changed = true;
	}

	const previous = slots[sourcePath] ? slots[sourcePath].slice() : [];
	const prev = previous[slotIndex];
	if (prev && prev !== stableId && store[prev] && !store[stableId]) {
		const stillUsed = previous.some((id, index) => index !== slotIndex && id === prev);
		if (!stillUsed) {
			store[stableId] = store[prev];
			delete store[prev];
			changed = true;
		}
	}

	if (previous[slotIndex] !== stableId) {
		previous[slotIndex] = stableId;
		slots[sourcePath] = previous;
		changed = true;
	}

	return { id: stableId, widths: store[stableId], changed };
}

export function clampColumnWidth(startWidth: number, deltaX: number, min: number, max: number): number {
	const next = Math.max(min, Math.min(startWidth + deltaX, max));
	const rounded = Math.round(next);
	if (rounded < min) return min;
	if (rounded > max) return max;
	return rounded;
}

export function stylesForColumnWidth(width: number): { width: string; minWidth: string; maxWidth: string } {
	const px = `${width}px`;
	return { width: px, minWidth: px, maxWidth: px };
}

export function widthFromStyle(styleWidth: string): number | null {
	if (!styleWidth) return null;
	const parsed = Number.parseFloat(styleWidth);
	return Number.isFinite(parsed) ? parsed : null;
}

export interface ColumnWidths {
	[columnIndex: number]: number;
}

export interface WidthStore {
	[tableId: string]: ColumnWidths;
}

/** Header cells that have a painted width, in column order. Empty means "nothing new to record". */
export function columnWidthsFromStyles(cells: Array<{ index: number; styleWidth: string }>): ColumnWidths | null {
	const widths: ColumnWidths = {};
	for (const cell of cells) {
		const width = widthFromStyle(cell.styleWidth);
		if (width === null) continue;
		widths[cell.index] = Math.round(width);
	}
	return Object.keys(widths).length === 0 ? null : widths;
}

/**
 * Keep every previously saved column. Measured columns replace their own entry.
 * An empty measurement does not remove the table: a rebuild often has no inline
 * width yet, and deleting here is what wiped data.json.
 */
export function mergeMeasuredWidths(existing: ColumnWidths | undefined, measured: ColumnWidths | null): ColumnWidths | undefined {
	if (!measured) return existing;
	const next: ColumnWidths = {};
	if (existing) {
		for (const key of Object.keys(existing)) next[Number(key)] = existing[Number(key)];
	}
	for (const key of Object.keys(measured)) next[Number(key)] = measured[Number(key)];
	return Object.keys(next).length === 0 ? existing : next;
}

export function storeColumnWidths(store: WidthStore, tableId: string, widths: ColumnWidths | null): void {
	if (!widths) return;
	store[tableId] = widths;
}

/** Merge one dragged column into the stored map. Other columns and the note are left alone. */
export function commitColumnWidth(store: WidthStore, tableId: string, columnIndex: number, width: number): void {
	const prev = store[tableId];
	const next: ColumnWidths = {};
	if (prev) {
		for (const key of Object.keys(prev)) next[Number(key)] = prev[Number(key)];
	}
	next[columnIndex] = width;
	store[tableId] = next;
}

export type TableSurface = 'reading' | 'live-preview' | 'source';

/**
 * Reading view always shows a rendered table.
 * Live Preview shows one only while the cursor is outside the table; with the
 * cursor inside, Obsidian drops the widget and shows Markdown source.
 * Source mode never shows the rendered widget.
 */
export function tableSurface(kind: 'reading' | 'editor', livePreview: boolean, tableRendered: boolean): TableSurface {
	if (kind === 'reading') return 'reading';
	if (!livePreview || !tableRendered) return 'source';
	return 'live-preview';
}

export interface TableSessionPlan {
	surface: TableSurface;
	attachHandles: boolean;
	/** Widths to paint. Null when the table is showing source, or nothing is saved. */
	applyWidths: ColumnWidths | null;
}

export function planTableSession(enabled: boolean, surface: TableSurface, store: WidthStore, tableId: string): TableSessionPlan {
	const attachHandles = enabled && surface !== 'source';
	if (!attachHandles) return { surface, attachHandles: false, applyWidths: null };
	return { surface, attachHandles: true, applyWidths: store[tableId] ?? null };
}

export interface ClassedNode {
	classList: { contains(name: string): boolean };
	parentElement: ClassedNode | null;
}

/**
 * True for a table inside Obsidian's Live Preview table widget.
 * Reading view and embedded reading-view renders return false so they keep
 * using the markdown post-processor (which already knows the embed path).
 */
export function isLivePreviewTableWidget(table: { parentElement: ClassedNode | null }): boolean {
	let node = table.parentElement;
	while (node) {
		if (node.classList.contains('markdown-embed')) return false;
		if (node.classList.contains('markdown-reading-view')) return false;
		if (node.classList.contains('markdown-preview-view')) return false;
		if (node.classList.contains('cm-table-widget')) return true;
		node = node.parentElement;
	}
	return false;
}

export function isHtmlTable(el: { tagName?: string }): boolean {
	return el.tagName === 'TABLE';
}
