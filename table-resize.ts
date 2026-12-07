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

/** source path + djb2 of the table text. Stable across reading view and Live Preview. */
export function buildTableId(table: TableIdSource, sourcePath: string): string {
	const content = tableContentForId(table);
	let hash = 5381;
	for (let i = 0; i < content.length; i++) {
		hash = ((hash << 5) + hash + content.charCodeAt(i)) >>> 0;
	}
	return `${sourcePath}::${hash.toString(36)}`;
}

export function clampColumnWidth(startWidth: number, deltaX: number, min: number, max: number): number {
	return Math.max(min, Math.min(startWidth + deltaX, max));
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

/** Header cells that have an inline width, in column order. Empty means "forget this table". */
export function columnWidthsFromStyles(cells: Array<{ index: number; styleWidth: string }>): ColumnWidths | null {
	const widths: ColumnWidths = {};
	for (const cell of cells) {
		const width = widthFromStyle(cell.styleWidth);
		if (width === null) continue;
		widths[cell.index] = width;
	}
	return Object.keys(widths).length === 0 ? null : widths;
}

export function storeColumnWidths(store: WidthStore, tableId: string, widths: ColumnWidths | null): void {
	if (!widths) delete store[tableId];
	else store[tableId] = widths;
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
		if (node.classList.contains('markdown-preview-view')) return false;
		if (node.classList.contains('cm-table-widget')) return true;
		node = node.parentElement;
	}
	return false;
}

export function isHtmlTable(el: { tagName?: string }): boolean {
	return el.tagName === 'TABLE';
}
