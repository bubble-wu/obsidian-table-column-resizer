import { Plugin, MarkdownPostProcessorContext, PluginSettingTab, Setting, SettingDefinitionItem, MarkdownView } from 'obsidian';
import { createLivePreviewExtension } from './live-preview';
import {
	buildTableId,
	clampColumnWidth,
	columnWidthsFromStyles,
	commitColumnWidth,
	mergeMeasuredWidths,
	isLivePreviewTableWidget,
	normalizedCellsContent,
	resolveTableWidths,
	stableTableIdFromRows,
	stylesForColumnWidth,
	TABLE_CHROME_SELECTOR,
	type SlotMap,
	type TableIdSource,
} from './table-resize';

interface PluginSettings {
	enabled: boolean;
	minColumnWidth: number;
	maxColumnWidth: number;
}

const DEFAULT_SETTINGS: PluginSettings = {
	enabled: true,
	minColumnWidth: 50,
	maxColumnWidth: 500,
};

type WidthBound = 'minColumnWidth' | 'maxColumnWidth';

/** Positive finite integer pixel width, or null. Numeric strings must be base-10 digits only. */
function parsePositiveWidth(value: unknown): number | null {
	if (typeof value === 'number') {
		return Number.isInteger(value) && Number.isFinite(value) && value > 0 ? value : null;
	}
	if (typeof value === 'string' && /^[0-9]+$/.test(value.trim())) {
		const parsed = Number(value.trim());
		return Number.isInteger(parsed) && Number.isFinite(parsed) && parsed > 0 ? parsed : null;
	}
	return null;
}

function widthSettingError(value: unknown): string | undefined {
	return parsePositiveWidth(value) === null ? 'Must be a positive integer.' : undefined;
}

/**
 * Keep min <= max. Raising the minimum above the maximum raises the maximum;
 * lowering the maximum below the minimum lowers the minimum.
 * Returns false when value is not a positive finite integer.
 */
function assignWidthBound(settings: PluginSettings, bound: WidthBound, value: unknown): boolean {
	const parsed = parsePositiveWidth(value);
	if (parsed === null) return false;
	if (bound === 'minColumnWidth') {
		settings.minColumnWidth = parsed;
		if (settings.maxColumnWidth < parsed) settings.maxColumnWidth = parsed;
	} else {
		settings.maxColumnWidth = parsed;
		if (settings.minColumnWidth > parsed) settings.minColumnWidth = parsed;
	}
	return true;
}

/**
 * Replace missing or invalid limits with defaults.
 * When both stored limits are valid and min > max, raise max so the stored
 * floor stays reachable. When only one side is valid, keep that side and
 * pull the defaulted side in so it does not overwrite the stored bound.
 */
function normalizeLoadedSettings(raw: Partial<PluginSettings> | undefined): PluginSettings {
	const enabled = typeof raw?.enabled === 'boolean' ? raw.enabled : DEFAULT_SETTINGS.enabled;
	const parsedMin = parsePositiveWidth(raw?.minColumnWidth);
	const parsedMax = parsePositiveWidth(raw?.maxColumnWidth);
	let minColumnWidth = parsedMin ?? DEFAULT_SETTINGS.minColumnWidth;
	let maxColumnWidth = parsedMax ?? DEFAULT_SETTINGS.maxColumnWidth;

	if (minColumnWidth > maxColumnWidth) {
		if (parsedMin !== null && parsedMax === null) maxColumnWidth = parsedMin;
		else if (parsedMin === null && parsedMax !== null) minColumnWidth = parsedMax;
		else if (parsedMin !== null && parsedMax !== null) maxColumnWidth = parsedMin;
	}

	return { enabled, minColumnWidth, maxColumnWidth };
}

/** True when a stored limit was present and normalization changed it. */
function widthLimitsWereRepaired(raw: Partial<PluginSettings> | undefined, settings: PluginSettings): boolean {
	if (!raw) return false;
	if ('minColumnWidth' in raw && raw.minColumnWidth !== settings.minColumnWidth) return true;
	if ('maxColumnWidth' in raw && raw.maxColumnWidth !== settings.maxColumnWidth) return true;
	return false;
}

/** Embed `src` may include a `#subpath` or percent-encoding. The link target does not. */
function embedLinkpath(src: string): string {
	const withoutSubpath = src.split('#')[0]?.trim() ?? '';
	if (!withoutSubpath) return '';
	try {
		return decodeURIComponent(withoutSubpath);
	} catch {
		return withoutSubpath;
	}
}

const ENABLE_NAME = 'Enable column resizing';
const MIN_WIDTH_NAME = 'Minimum column width';
const MAX_WIDTH_NAME = 'Maximum column width';
const ENABLE_DESC =
	'Drag column edges to resize tables in reading view and Live Preview. Turning this on or off applies immediately to tables already open.';
const MIN_WIDTH_DESC =
	'Smallest allowed column width, in pixels. Must be a positive integer. If it exceeds the maximum, the maximum is raised to match.';
const MAX_WIDTH_DESC =
	'Largest allowed column width, in pixels. Must be a positive integer. If it is below the minimum, the minimum is lowered to match.';

function widthControlName(bound: WidthBound): string {
	return bound === 'minColumnWidth' ? MIN_WIDTH_NAME : MAX_WIDTH_NAME;
}

/**
 * Write an input's live value. `tagName` is used instead of `instanceof`:
 * a popout window has its own `HTMLInputElement` constructor.
 */
function writeInputValue(el: Element, value: string): void {
	if (el.tagName !== 'INPUT') return;
	const field = el as HTMLInputElement;
	if (field.value !== value) field.value = value;
}

/** Upper bound on remembered tables per file; keeps data.json from growing without limit. */
const MAX_TABLE_ENTRIES_PER_FILE = 100;

type CssStyles = Parameters<HTMLElement['setCssStyles']>[0];

/**
 * Prefer Obsidian's setCssStyles helper, fall back to direct style assignment
 * on app versions that predate it, so minAppVersion 0.15.0 stays truthful.
 */
function setElementCss(el: HTMLElement, styles: CssStyles): void {
	if (typeof el.setCssStyles === 'function') {
		el.setCssStyles(styles);
	} else {
		Object.assign(el.style, styles);
	}
}

/** Saved column widths, keyed by a stable per-table id. */
interface SavedTableWidths {
	[tableId: string]: { [columnIndex: number]: number };
}

interface PluginData {
	settings?: Partial<PluginSettings>;
	tableWidths?: SavedTableWidths;
	/** Last stable id seen for each table slot in a note. Not written into the note. */
	tableSlots?: SlotMap;
}

/**
 * The editor or reading view that owns `table`. A replacement widget is
 * created inside this element; tables in other panes are not.
 */
function dragRootForTable(table: HTMLElement): HTMLElement | null {
	const editor = table.closest('.cm-editor');
	if (editor) return editor as HTMLElement;
	const preview = table.closest('.markdown-reading-view');
	if (preview) return preview as HTMLElement;
	const rendered = table.closest('.markdown-preview-view');
	if (rendered) return rendered as HTMLElement;
	return null;
}

const COLUMN_WIDTH_VAR = '--table-column-width';

function markWidthWrapper(table: HTMLElement): void {
	const wrapper = table.parentElement;
	if (wrapper?.classList.contains('table-wrapper')) wrapper.classList.add('table-column-resizer-wrap');
}

function applyColumnBox(el: HTMLElement, px: string, styles: { width: string; minWidth: string; maxWidth: string }): void {
	el.classList.add('table-column-width');
	el.style.setProperty(COLUMN_WIDTH_VAR, px);
	if (el.style.width === styles.width && el.style.minWidth === styles.minWidth && el.style.maxWidth === styles.maxWidth) {
		return;
	}
	setElementCss(el, styles);
}

function paintedWidth(el: HTMLElement): string {
	const variable = el.style.getPropertyValue(COLUMN_WIDTH_VAR).trim();
	if (variable) return variable;
	return el.style.width;
}

function columnElements(table: HTMLTableElement): HTMLElement[] {
	for (let i = 0; i < table.children.length; i++) {
		const child = table.children[i];
		if (child.tagName !== 'COLGROUP') continue;
		const cols: HTMLElement[] = [];
		for (let c = 0; c < child.children.length; c++) {
			const col = child.children[c];
			if (col.tagName === 'COL') cols.push(col as HTMLElement);
		}
		return cols;
	}
	return [];
}

function clearColumnBox(el: HTMLElement): void {
	el.classList.remove('table-column-width');
	el.style.removeProperty(COLUMN_WIDTH_VAR);
	if (!el.style.width && !el.style.minWidth && !el.style.maxWidth) return;
	setElementCss(el, { width: '', minWidth: '', maxWidth: '' });
}

/** One `<col>` per header cell. Created when the table has no colgroup. */
function ensureColumnElements(table: HTMLTableElement): HTMLElement[] {
	const count = table.rows[0]?.cells.length ?? 0;
	let group: HTMLElement | null = null;
	for (let i = 0; i < table.children.length; i++) {
		const child = table.children[i];
		if (child.tagName === 'COLGROUP') {
			group = child as HTMLElement;
			break;
		}
	}
	if (!group) {
		group = table.createEl('colgroup', { cls: 'table-column-resizer-cols' });
		table.insertBefore(group, table.firstChild);
	}
	while (group.children.length < count) group.createEl('col');
	while (group.children.length > count && group.lastElementChild) group.lastElementChild.remove();
	const cols: HTMLElement[] = [];
	for (let i = 0; i < group.children.length; i++) {
		const col = group.children[i];
		if (col.tagName === 'COL') cols.push(col as HTMLElement);
	}
	return cols;
}

/**
 * Text that identifies a cell.
 * Live Preview keeps the previous render in a `display: none` wrapper and
 * puts the real text in a second wrapper (a nested editor while the cell is
 * open). Reading view has only the real text. Hashing both wrappers made the
 * two views disagree, so each view stored its own width.
 */
function cellPlainText(cell: HTMLElement): string {
	const wrappers = cell.querySelectorAll('.table-cell-wrapper');
	if (wrappers.length > 0) {
		const visible: HTMLElement[] = [];
		for (let i = 0; i < wrappers.length; i++) {
			const wrapper = wrappers[i] as HTMLElement;
			if (wrapper.style.display === 'none') continue;
			visible.push(wrapper);
		}
		const pool = visible.length > 0 ? visible : [wrappers[wrappers.length - 1] as HTMLElement];
		const editor = pool.find((wrapper) => wrapper.querySelector('.cm-content'));
		return (editor ?? pool[pool.length - 1]).textContent ?? '';
	}
	const clone = cell.cloneNode(true) as HTMLElement;
	clone.querySelectorAll(`.table-column-resizer, ${TABLE_CHROME_SELECTOR}`).forEach((node) => node.remove());
	return clone.textContent ?? '';
}

/** Trimmed cell texts. Alignment chrome and hidden duplicates are not included. */
function cellGrid(table: HTMLTableElement): string[][] {
	const rows: string[][] = [];
	for (let r = 0; r < table.rows.length; r++) {
		const row = table.rows[r];
		const cells: string[] = [];
		for (let c = 0; c < row.cells.length; c++) cells.push(cellPlainText(row.cells[c]));
		rows.push(cells);
	}
	return rows;
}

/** Drop the purple Live Preview cell highlight if the drag started one. */
function clearLivePreviewSelection(table: HTMLElement): void {
	const root = table.closest('.cm-table-widget') ?? table;
	const selected = root.querySelectorAll('.is-selected');
	for (let i = 0; i < selected.length; i++) selected[i].classList.remove('is-selected');
}

function asTable(el: Element | null): HTMLTableElement | null {
	if (!el || el.tagName !== 'TABLE') return null;
	return el as HTMLTableElement;
}

/** The table this node lives in, or null when it is not inside one. */
function enclosingTable(element: HTMLElement): HTMLTableElement | null {
	let node: HTMLElement | null = element;
	while (node) {
		const table = asTable(node);
		if (table) return table;
		node = node.parentElement;
	}
	return null;
}

function handlesInCell(cell: HTMLElement): HTMLElement[] {
	const found = cell.querySelectorAll('.table-column-resizer');
	const handles: HTMLElement[] = [];
	for (let i = 0; i < found.length; i++) handles.push(found[i] as HTMLElement);
	return handles;
}

const ANCHOR_CLASS = 'table-column-resizer-anchor';

/**
 * The box that moves with the table. Live Preview already wraps the table in
 * `.table-wrapper` (`position: relative; width: fit-content`). Reading view
 * wraps it in `.el-table`. Handles live in that box, absolutely positioned,
 * so a callout or fold above the table carries them along. A handle inside
 * the header cell is covered by the next cell wherever it crosses the border.
 */
function anchorOf(table: HTMLTableElement): HTMLElement | null {
	const parent = table.parentElement;
	if (!parent?.classList.contains(ANCHOR_CLASS)) return null;
	return parent;
}

function ensureAnchor(table: HTMLTableElement): HTMLElement | null {
	const parent = table.parentElement;
	if (!parent) return null;
	if (
		parent.classList.contains(ANCHOR_CLASS) ||
		parent.classList.contains('table-wrapper') ||
		parent.classList.contains('el-table')
	) {
		parent.classList.add(ANCHOR_CLASS);
		return parent;
	}
	const anchor = parent.ownerDocument.createElement('div');
	anchor.className = ANCHOR_CLASS;
	parent.insertBefore(anchor, table);
	anchor.appendChild(table);
	return anchor;
}

function directHandles(anchor: HTMLElement): HTMLElement[] {
	const handles: HTMLElement[] = [];
	for (let i = 0; i < anchor.children.length; i++) {
		const child = anchor.children[i];
		if (child.classList.contains('table-column-resizer')) handles.push(child as HTMLElement);
	}
	return handles;
}

function handleForColumn(anchor: HTMLElement, column: number): HTMLElement | null {
	const wanted = String(column);
	const handles = directHandles(anchor);
	for (let i = 0; i < handles.length; i++) {
		if (handles[i].getAttribute('data-col') === wanted) return handles[i];
	}
	return null;
}

/** One handle per column except the last, on the anchor, and none inside a cell. */
function handlesLookRight(table: HTMLTableElement): boolean {
	const header = table.rows[0];
	const anchor = anchorOf(table);
	if (!header || !anchor) return false;
	const expected = header.cells.length - 1;
	if (expected < 0) return false;
	const handles = directHandles(anchor);
	if (handles.length !== expected) return false;
	for (let i = 0; i < expected; i++) {
		const handle = handleForColumn(anchor, i);
		if (!handle) return false;
		if (handle.getAttribute('data-source-path') == null) return false;
	}
	for (let i = 0; i < header.cells.length; i++) {
		if (handlesInCell(header.cells[i]).length) return false;
	}
	return true;
}

/** The handle sits beside the table, on the anchor, so it is not inside the `<table>`. */
function tableForHandle(handle: HTMLElement): HTMLTableElement | null {
	const inside = asTable(handle.closest('table'));
	if (inside) return inside;
	const anchor = handle.parentElement;
	if (!anchor) return null;
	for (let i = 0; i < anchor.children.length; i++) {
		const table = asTable(anchor.children[i]);
		if (table) return table;
	}
	return null;
}

function handleElementFromEvent(event: Event): HTMLElement | null {
	const target = event.target;
	if (!target || typeof (target as Node).nodeType !== 'number') return null;
	const node = target as Node;
	const el = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
	if (!el) return null;
	const handle = el.closest('.table-column-resizer');
	return handle ? (handle as HTMLElement) : null;
}

/**
 * Adapt a table to the id helper. `cloneNode` returns a Node, which the
 * helper does not need; wrap it so chrome can be stripped without a cast
 * inside the hash function.
 */
function tableAsIdSource(table: HTMLTableElement): TableIdSource {
	return {
		get textContent() {
			return table.textContent;
		},
		querySelector: (selector: string) => table.querySelector(selector),
		cloneNode: () => nodeAsIdSource(table.cloneNode(true)),
	};
}

function nodeAsIdSource(node: Node): TableIdSource {
	if (node.nodeType !== Node.ELEMENT_NODE) return { textContent: node.textContent };
	const el = node as Element;
	return {
		get textContent() {
			return el.textContent;
		},
		querySelectorAll: (selector: string) => el.querySelectorAll(selector),
	};
}

export default class TableColumnResizerPlugin extends Plugin {
	settings: PluginSettings;
	tableWidths: SavedTableWidths = {};
	tableSlots: SlotMap = {};

	private isResizing = false;
	private currentTable: HTMLTableElement | null = null;
	private currentSourcePath = '';
	private currentColumn = -1;
	private startX = 0;
	private startWidth = 0;
	/** Id of the table being dragged, so a rebuilt Live Preview widget can be found again. */
	private dragTableId = '';
	/** Latest width applied during the current drag. */
	private dragWidth = 0;
	/** True once the pointer has moved; a click that only opens the source is not saved. */
	private dragMoved = false;
	/** Document the in-progress drag attached listeners and the cursor class to. */
	private dragDoc: Document | null = null;
	/** Full-height line shown only while a drag is in progress. */
	private guideEl: HTMLElement | null = null;
	/**
	 * Editor or reading-view root the drag started in. A rebuilt widget is
	 * looked up only inside this root, so another pane cannot be adopted.
	 */
	private dragRoot: HTMLElement | null = null;

	async onload() {
		const raw: unknown = await this.loadData();
		const data = (raw ?? {}) as PluginData;
		this.settings = normalizeLoadedSettings(data.settings);
		this.tableWidths = data.tableWidths ?? {};
		this.tableSlots = data.tableSlots ?? {};
		if (widthLimitsWereRepaired(data.settings, this.settings)) {
			await this.saveSettings();
		}
		// The file index is empty while the vault is still opening. Pruning then
		// treats every note as deleted and writes `"tableWidths": {}`.
		this.app.workspace.onLayoutReady(() => {
			if (this.pruneStaleWidths()) void this.persist();
		});

		this.registerMarkdownPostProcessor((element, context) => {
			this.processTables(element, context);
		});

		// Live Preview tables are CodeMirror widgets. The post-processor runs on
		// cell contents, which do not contain the `<table>`, so it cannot see them.
		this.registerEditorExtension(
			createLivePreviewExtension({
				isEnabled: () => this.settings.enabled,
				attachTable: (table) => {
					this.makeTableResizable(table, this.sourcePathForTable(table, this.hostPathForTable(table)));
				},
				onHandlePointerDown: (event) => this.onEditorHandlePointerDown(event),
				isResizing: () => this.isResizing,
				stripHandles: (root) => this.stripHandlesUnder(root),
			})
		);

		this.addSettingTab(new TableColumnResizerSettingTab(this.app, this));
	}

	onunload() {
		// Clean up drag state in case the plugin is disabled mid-drag.
		this.endResize();
		this.releaseAllWatchers();
	}

	processTables(element: HTMLElement, context: MarkdownPostProcessorContext) {
		if (!this.settings.enabled) return;
		const seen = new Set<HTMLTableElement>();
		const visit = (table: HTMLTableElement) => {
			if (seen.has(table)) return;
			seen.add(table);
			// The editor extension owns Live Preview widgets, and it can resolve
			// embeds. A cell post-processor would otherwise stamp the host path.
			if (isLivePreviewTableWidget(table)) return;
			this.makeTableResizable(table, context.sourcePath);
		};
		element.querySelectorAll('table').forEach((table) => {
			const found = asTable(table);
			if (found) visit(found);
		});
		// Live Preview runs post-processors on a cell, not on a container that
		// contains the table. Reading view sections are not inside a table, so
		// this walk does nothing there.
		const host = enclosingTable(element);
		if (host) visit(host);
	}

	makeTableResizable(table: HTMLTableElement, sourcePath: string) {
		if (!this.settings.enabled) return;
		const tableId = this.getTableId(table, sourcePath);
		// A drag rewrites widths every pointer move. Reapplying the saved map
		// here would snap the column back.
		if (this.isResizing && this.dragTableId === tableId) return;

		const sameTable = table.getAttribute('data-table-id') === tableId;
		if (!sameTable || !handlesLookRight(table)) {
			this.ensureHandles(table, sourcePath);
			table.setAttribute('data-resizable', 'true');
			table.setAttribute('data-table-id', tableId);
		}
		this.applySavedWidths(table, sourcePath);
		this.positionHandles(table);
		this.observeTable(table);
		this.watchDocument(table.ownerDocument);
	}

	/**
	 * One handle per header cell except the last column, whose right edge is
	 * the table edge. Handles sit on the anchor, not in the cell.
	 */
	private ensureHandles(table: HTMLTableElement, sourcePath: string) {
		const headerRow = table.rows[0];
		if (!headerRow) return;
		const anchor = ensureAnchor(table);
		if (!anchor) return;
		const last = headerRow.cells.length - 1;
		for (let i = 0; i < headerRow.cells.length; i++) {
			handlesInCell(headerRow.cells[i]).forEach((handle) => handle.remove());
			if (i === last) {
				handleForColumn(anchor, i)?.remove();
				continue;
			}
			const existing = handleForColumn(anchor, i);
			if (existing && existing.getAttribute('data-source-path') === sourcePath) continue;
			existing?.remove();
			const handle = anchor.createDiv({
				cls: 'table-column-resizer',
				attr: {
					'data-col': String(i),
					'data-source-path': sourcePath,
					contenteditable: 'false',
					'aria-hidden': 'true',
				},
			});
			handle.addEventListener('pointerdown', (e) => {
				this.onHandlePointerDown(e, handle, table, i, sourcePath);
			});
			// Backup for when the editor capture listener is not the one that
			// sees the event (reading view). Stops a click on the handle from
			// being treated as a click into the cell.
			const swallow = (e: Event) => {
				e.preventDefault();
				e.stopPropagation();
			};
			handle.addEventListener('mousedown', swallow);
			handle.addEventListener('click', swallow);
		}
		directHandles(anchor).forEach((handle) => {
			const column = Number.parseInt(handle.getAttribute('data-col') ?? '', 10);
			if (!Number.isInteger(column) || column < 0 || column >= last) handle.remove();
		});
		this.positionHandles(table);
	}

	/**
	 * Place each handle so its box is centered on the header cell's right
	 * border. Coordinates are relative to the anchor, which moves with the
	 * table when surrounding content expands, collapses, or scrolls.
	 */
	private positionHandles(table: HTMLTableElement) {
		const header = table.rows[0];
		const anchor = anchorOf(table);
		if (!header || !anchor) return;
		const anchorRect = anchor.getBoundingClientRect();
		const anchorStyle = anchor.ownerDocument.defaultView?.getComputedStyle(anchor);
		const borderLeft = Number.parseFloat(anchorStyle?.borderLeftWidth ?? '') || 0;
		const borderTop = Number.parseFloat(anchorStyle?.borderTopWidth ?? '') || 0;
		const last = header.cells.length - 1;
		for (let i = 0; i < last; i++) {
			const cell = header.cells[i];
			const handle = handleForColumn(anchor, i);
			if (!cell || !handle) continue;
			const rect = cell.getBoundingClientRect();
			// The post-processor can run before the section has a box. Writing
			// that empty box leaves a 0-height handle that never receives drags.
			if (rect.width < 1 || rect.height < 1) continue;
			setElementCss(handle, {
				position: 'absolute',
				left: `${rect.right - anchorRect.left - borderLeft - 6}px`,
				top: `${rect.top - anchorRect.top - borderTop}px`,
				width: '12px',
				height: `${rect.height}px`,
				right: 'auto',
			});
		}
	}

	/** Resize observers for tables that are still in the document. */
	tableWatchers = new Map<HTMLTableElement, ResizeObserver>();

	/**
	 * Follow size. A table often has no box on the frame it is first built.
	 * Position-only shifts are handled by the anchor, so this does not need
	 * to see those. The observer is dropped when the table leaves the document.
	 */
	private observeTable(table: HTMLTableElement) {
		if (this.tableWatchers.has(table)) return;
		const Resize = table.ownerDocument.defaultView?.ResizeObserver;
		if (!Resize) return;
		const observer = new Resize(() => {
			if (!table.isConnected) {
				this.releaseTable(table);
				return;
			}
			this.positionHandles(table);
		});
		observer.observe(table);
		this.tableWatchers.set(table, observer);
	}

	private releaseTable(table: HTMLTableElement) {
		const observer = this.tableWatchers.get(table);
		if (!observer) return;
		observer.disconnect();
		this.tableWatchers.delete(table);
	}

	private releaseAllWatchers() {
		for (const table of [...this.tableWatchers.keys()]) this.releaseTable(table);
	}

	/** Drop observers whose tables were removed with this node. */
	private releaseDetachedTablesWithin(node: Node) {
		if (node.nodeType !== Node.ELEMENT_NODE) return;
		const el = node as HTMLElement;
		const tables: HTMLTableElement[] = [];
		if (el.tagName === 'TABLE') tables.push(el as HTMLTableElement);
		const nested = el.getElementsByTagName('table');
		for (let i = 0; i < nested.length; i++) tables.push(nested[i]);
		for (let i = 0; i < tables.length; i++) {
			if (!tables[i].isConnected) this.releaseTable(tables[i]);
		}
	}

	private repositionScheduled = false;

	/** A pane resize can reflow columns. Scroll itself moves the anchor. */
	private scheduleReposition() {
		if (this.repositionScheduled || this.isResizing) return;
		this.repositionScheduled = true;
		const win = window;
		win.requestAnimationFrame(() => {
			this.repositionScheduled = false;
			this.forEachOpenDocument((doc) => {
				doc.querySelectorAll('table[data-resizable]').forEach((node) => {
					const table = asTable(node);
					if (table) this.positionHandles(table);
				});
			});
		});
	}

	private watchedDocs = new Set<Document>();

	private watchDocument(doc: Document) {
		if (this.watchedDocs.has(doc)) return;
		this.watchedDocs.add(doc);
		const onMove = () => this.scheduleReposition();
		doc.addEventListener('scroll', onMove, true);
		doc.defaultView?.addEventListener('resize', onMove);
		const Mutation = doc.defaultView?.MutationObserver;
		const mutations = Mutation
			? new Mutation((records) => {
					for (let r = 0; r < records.length; r++) {
						const removed = records[r].removedNodes;
						for (let i = 0; i < removed.length; i++) this.releaseDetachedTablesWithin(removed[i]);
					}
				})
			: null;
		if (mutations && doc.body) mutations.observe(doc.body, { childList: true, subtree: true });
		this.register(() => {
			doc.removeEventListener('scroll', onMove, true);
			doc.defaultView?.removeEventListener('resize', onMove);
			mutations?.disconnect();
			this.watchedDocs.delete(doc);
		});
	}

	applySavedWidths(table: HTMLTableElement, sourcePath: string) {
		// A widget mid-rebuild has no cell text. Migrating or clearing now
		// would park the widths on a throwaway id, then the next save could drop them.
		if (normalizedCellsContent(cellGrid(table), '') === '') return;
		const stableId = this.getTableId(table, sourcePath);
		const legacyId = buildTableId(tableAsIdSource(table), sourcePath);
		const resolved = resolveTableWidths(
			this.tableWidths,
			this.tableSlots,
			sourcePath,
			this.slotIndex(table, sourcePath),
			stableId,
			legacyId
		);
		if (resolved.changed) void this.persist();
		const widths = resolved.widths;
		if (!widths) {
			// Do not clear pixels or stored widths here. A render that cannot see
			// an inline width used to wipe the map on the next save.
			return;
		}

		table.setAttribute('data-column-widths', 'true');
		setElementCss(table, { tableLayout: 'fixed' });
		markWidthWrapper(table);
		// Object.keys keeps each width a number. Object.entries needed a cast
		// that the review reported as an unsafe call.
		for (const columnIndex of Object.keys(widths)) {
			const width = widths[Number(columnIndex)];
			this.setColumnWidth(table, Number.parseInt(columnIndex, 10), width);
		}
	}

	/**
	 * Capture-phase handler for Live Preview. The editor would otherwise treat
	 * the press as a click into the table and replace the widget with source.
	 */
	private onEditorHandlePointerDown(e: PointerEvent): boolean {
		const handle = handleElementFromEvent(e);
		if (!handle) return false;
		const table = tableForHandle(handle);
		if (!table) return false;
		const column = Number.parseInt(handle.getAttribute('data-col') ?? '', 10);
		if (!Number.isInteger(column) || column < 0) return false;
		const sourcePath = handle.getAttribute('data-source-path') ?? '';
		this.onHandlePointerDown(e, handle, table, column, sourcePath);
		return true;
	}

	private onHandlePointerDown(e: PointerEvent, handle: HTMLElement, table: HTMLTableElement, columnIndex: number, sourcePath: string) {
		if (this.isResizing || e.button !== 0) return;
		e.preventDefault();
		e.stopPropagation();

		this.isResizing = true;
		this.dragMoved = false;
		this.currentTable = table;
		this.currentSourcePath = sourcePath;
		this.currentColumn = columnIndex;
		this.dragTableId = this.getTableId(table, sourcePath);
		this.startX = e.clientX;

		const headerCell = table.rows[0]?.cells[columnIndex];
		this.startWidth = headerCell ? headerCell.getBoundingClientRect().width : this.settings.minColumnWidth;
		this.dragWidth = this.startWidth;

		// Fixed layout makes the browser respect the exact widths we set.
		table.setAttribute('data-column-widths', 'true');
		setElementCss(table, { tableLayout: 'fixed' });
		table.setAttribute('data-resizing', 'true');

		// The table's own document, not the global `document`, so a drag in a
		// popout window tracks and clears the cursor in that same window.
		const doc = table.ownerDocument;
		this.dragDoc = doc;
		this.dragRoot = dragRootForTable(table);
		doc.body.classList.add('table-resizing');

		// Capture on the handle that received the event. The handle has no
		// children, and capturing it avoids `e.target instanceof Element`,
		// which is false for a node that belongs to a popout window.
		try {
			handle.setPointerCapture(e.pointerId);
		} catch {
			// Best-effort; the document listeners below still work.
		}

		// Capture phase, and stopped below, so the table widget does not treat
		// the gesture as a cell selection. Reading view uses the same listeners.
		doc.addEventListener('pointermove', this.handlePointerMove, true);
		doc.addEventListener('pointerup', this.handlePointerUp, true);
		doc.addEventListener('pointercancel', this.handlePointerUp, true);
		clearLivePreviewSelection(table);
		this.placeGuide(table);
	}

	handlePointerMove = (e: PointerEvent) => {
		if (!this.isResizing) return;
		e.preventDefault();
		e.stopPropagation();
		const table = this.connectedDragTable();
		if (!table) return;

		this.dragMoved = true;
		const deltaX = e.clientX - this.startX;
		const newWidth = clampColumnWidth(
			this.startWidth,
			deltaX,
			this.settings.minColumnWidth,
			this.settings.maxColumnWidth
		);
		this.dragWidth = newWidth;
		this.setColumnWidth(table, this.currentColumn, newWidth);
		this.placeGuide(table);
		clearLivePreviewSelection(table);
	};

	handlePointerUp = (e: PointerEvent) => {
		if (!this.isResizing) return;
		e.preventDefault();
		e.stopPropagation();
		const table = this.connectedDragTable();
		const sourcePath = this.currentSourcePath;
		const tableId = this.dragTableId;
		const column = this.currentColumn;
		const width = this.dragWidth;
		const moved = this.dragMoved;
		const doc = this.dragDoc;
		if (table) clearLivePreviewSelection(table);
		this.suppressClickAfterDrag(doc, table);
		this.endResize();
		if (moved && column >= 0 && width > 0 && tableId) {
			// Record the drag even when the rebuilt cells have no inline width yet.
			commitColumnWidth(this.tableWidths, tableId, column, Math.round(width));
		}
		if (table) {
			void this.saveWidths(table, sourcePath);
		} else if (moved && tableId) {
			void this.persist();
		}
	};

	private endResize() {
		this.isResizing = false;
		const doc = this.dragDoc;
		this.removeGuide();
		this.dragDoc = null;
		if (doc) {
			doc.removeEventListener('pointermove', this.handlePointerMove, true);
			doc.removeEventListener('pointerup', this.handlePointerUp, true);
			doc.removeEventListener('pointercancel', this.handlePointerUp, true);
			doc.body.classList.remove('table-resizing');
			doc.querySelectorAll('.table-column-resizer-guide').forEach((guide) => guide.remove());
		}

		if (this.currentTable) {
			this.currentTable.removeAttribute('data-resizing');
		}
		this.currentTable = null;
		this.currentSourcePath = '';
		this.currentColumn = -1;
		this.dragTableId = '';
		this.dragWidth = 0;
		this.dragMoved = false;
		this.dragRoot = null;
	}

	/** A 2px line centered on the column border, from the table top to its bottom. */
	private placeGuide(table: HTMLTableElement) {
		const header = table.rows[0]?.cells[this.currentColumn];
		if (!header) return;
		const doc = table.ownerDocument;
		if (!this.guideEl || !this.guideEl.isConnected || this.guideEl.ownerDocument !== doc) {
			this.guideEl?.remove();
			this.guideEl = doc.body.createDiv({ cls: 'table-column-resizer-guide' });
		}
		const tableRect = table.getBoundingClientRect();
		const borderX = header.getBoundingClientRect().right;
		setElementCss(this.guideEl, {
			top: `${tableRect.top}px`,
			left: `${borderX - 1}px`,
			height: `${tableRect.height}px`,
		});
	}

	private removeGuide() {
		this.guideEl?.remove();
		this.guideEl = null;
	}

	/**
	 * The Live Preview widget is often rebuilt while the pointer is down.
	 * Follow the table by its id so the drag keeps painting the replacement.
	 * The search stays inside the editor the drag started in, and each
	 * candidate is identified with its own note path. Using the drag's path
	 * for every table would make another note's identical table match.
	 */
	private connectedDragTable(): HTMLTableElement | null {
		if (this.currentTable?.isConnected) return this.currentTable;
		const root = this.dragRoot;
		const id = this.dragTableId;
		if (!root?.isConnected || !id) return null;
		const tables = root.getElementsByTagName('table');
		for (let i = 0; i < tables.length; i++) {
			const table = tables[i];
			const sourcePath = this.sourcePathForTable(table, this.hostPathForTable(table));
			if (this.getTableId(table, sourcePath) !== id) continue;
			this.currentTable = table;
			this.currentSourcePath = sourcePath;
			// The replacement widget has no inline widths yet. Paint the saved
			// columns, then the width from this drag, so pointerup does not
			// persist a map that only contains the column being dragged.
			this.applySavedWidths(table, this.currentSourcePath);
			table.setAttribute('data-column-widths', 'true');
			table.setAttribute('data-resizing', 'true');
			if (table.style.tableLayout !== 'fixed') setElementCss(table, { tableLayout: 'fixed' });
			if (this.dragMoved) this.setColumnWidth(table, this.currentColumn, this.dragWidth);
			return table;
		}
		return null;
	}

	setColumnWidth(table: HTMLTableElement, columnIndex: number, width: number) {
		const styles = stylesForColumnWidth(width);
		const px = styles.width;
		const cols = ensureColumnElements(table);
		const col = cols[columnIndex];
		if (col) applyColumnBox(col, px, styles);
		// `row.cells` is that row's list of cell elements, not visual column
		// slots. Colspan/rowspan are not resolved; the width goes on the cell
		// at this index in each row that has one.
		Array.from(table.rows).forEach((row) => {
			const cell = row.cells[columnIndex];
			if (!cell) return;
			applyColumnBox(cell, px, styles);
		});
		this.positionHandles(table);
	}

	private clearColumnWidths(table: HTMLTableElement) {
		table.removeAttribute('data-column-widths');
		setElementCss(table, { tableLayout: '' });
		const wrapper = table.parentElement;
		if (wrapper?.classList.contains('table-column-resizer-wrap')) {
			wrapper.classList.remove('table-column-resizer-wrap');
		}
		for (let i = 0; i < table.children.length; i++) {
			const child = table.children[i];
			if (child.tagName !== 'COLGROUP') continue;
			if (child.classList.contains('table-column-resizer-cols')) {
				child.remove();
				break;
			}
			for (let c = 0; c < child.children.length; c++) {
				const col = child.children[c];
				if (col.tagName === 'COL') clearColumnBox(col as HTMLElement);
			}
		}
		Array.from(table.rows).forEach((row) => {
			Array.from(row.cells).forEach((cell) => clearColumnBox(cell));
		});
	}

	async saveWidths(table: HTMLTableElement, sourcePath: string) {
		const tableId = this.getTableId(table, sourcePath);
		const headerRow = table.rows[0];
		if (!headerRow) {
			await this.persist();
			return;
		}

		const cols = columnElements(table);
		const measured: Array<{ index: number; styleWidth: string }> = [];
		Array.from(headerRow.cells).forEach((cell) => {
			const painted = paintedWidth(cell) || (cols[cell.cellIndex] ? paintedWidth(cols[cell.cellIndex]) : '');
			measured.push({ index: cell.cellIndex, styleWidth: painted });
		});
		const merged = mergeMeasuredWidths(this.tableWidths[tableId], columnWidthsFromStyles(measured));
		if (merged) this.tableWidths[tableId] = merged;
		await this.persist();
	}

	/** Persist one column when the rendered table is already gone. Does not touch the note. */
	private async saveDraggedColumn(tableId: string, column: number, width: number) {
		commitColumnWidth(this.tableWidths, tableId, column, width);
		await this.persist();
	}

	/**
	 * Stable id: source path + hash of trimmed cell text, ignoring alignment
	 * rows. Pipe padding does not change it. A table with no rows falls back
	 * to the raw text, which is the 1.1.2 id.
	 */
	getTableId(table: HTMLTableElement, sourcePath: string): string {
		return stableTableIdFromRows(sourcePath, cellGrid(table), table.textContent ?? '');
	}

	/** Index of this table among tables from the same note in its editor or preview. */
	private slotIndex(table: HTMLTableElement, sourcePath: string): number {
		const root = dragRootForTable(table);
		if (!root) return 0;
		const tables = root.getElementsByTagName('table');
		let index = 0;
		for (let i = 0; i < tables.length; i++) {
			const candidate = tables[i];
			if (candidate === table) return index;
			const path = this.sourcePathForTable(candidate, this.hostPathForTable(candidate));
			if (path === sourcePath) index++;
		}
		return index;
	}

	/**
	 * The click that follows a drag lands on whatever cell is under the pointer
	 * (often the first cell) and Obsidian selects it. Swallow that click.
	 */
	private suppressClickAfterDrag(doc: Document | null, table: HTMLElement | null): void {
		if (!doc) return;
		const stop = (event: Event) => {
			event.preventDefault();
			event.stopPropagation();
			if (table) clearLivePreviewSelection(table);
		};
		// mouseup and click are separate events. Removing both on mouseup would
		// let the click through, and that click is what selects cell A1.
		const onMouseUp = (event: Event) => {
			stop(event);
			doc.removeEventListener('mouseup', onMouseUp, true);
		};
		const onClick = (event: Event) => {
			stop(event);
			doc.removeEventListener('click', onClick, true);
		};
		doc.addEventListener('mouseup', onMouseUp, true);
		doc.addEventListener('click', onClick, true);
		const win = doc.defaultView;
		if (table && win) {
			win.requestAnimationFrame(() => clearLivePreviewSelection(table));
			// The widget can apply .is-selected after the click event returns.
			win.setTimeout(() => clearLivePreviewSelection(table), 0);
		}
	}

	/** Drop saved widths for files that no longer exist, and cap entries per file. */
	private pruneStaleWidths(): boolean {
		if (this.app.vault.getMarkdownFiles().length === 0) return false;
		const ids = Object.keys(this.tableWidths);
		const idsByFile = new Map<string, string[]>();
		for (const id of ids) {
			const sep = id.lastIndexOf('::');
			const path = sep === -1 ? id : id.slice(0, sep);
			if (!path) continue; // untitled/new files: keep
			const list = idsByFile.get(path);
			if (list) list.push(id);
			else idsByFile.set(path, [id]);
		}

		let removed = false;
		idsByFile.forEach((fileIds, path) => {
			if (!this.app.vault.getAbstractFileByPath(path)) {
				fileIds.forEach((id) => delete this.tableWidths[id]);
				delete this.tableSlots[path];
				removed = true;
				return;
			}
			if (fileIds.length > MAX_TABLE_ENTRIES_PER_FILE) {
				fileIds
					.slice(0, fileIds.length - MAX_TABLE_ENTRIES_PER_FILE)
					.forEach((id) => delete this.tableWidths[id]);
				removed = true;
			}
		});

		for (const path of Object.keys(this.tableSlots)) {
			if (!path) continue;
			if (!this.app.vault.getAbstractFileByPath(path)) {
				delete this.tableSlots[path];
				removed = true;
			}
		}

		return removed;
	}

	async saveSettings() {
		await this.persist();
	}

	/** Settings, widths, and slot map. Nothing here is written into the note. */
	private async persist() {
		await this.saveData({
			settings: this.settings,
			tableWidths: this.tableWidths,
			tableSlots: this.tableSlots,
		});
	}

	async setEnabled(value: boolean) {
		this.settings.enabled = value;
		if (value) {
			this.restoreHandlesInReadingViews();
			this.restoreHandlesInLivePreview();
		} else {
			const table = this.currentTable;
			const sourcePath = this.currentSourcePath;
			const wasResizing = this.isResizing && table !== null && table.isConnected;
			this.endResize();
			if (wasResizing && table) await this.saveWidths(table, sourcePath);
			this.removeAllHandles();
		}
		await this.saveSettings();
	}

	/**
	 * Reading view does not re-render when the toggle turns back on, so put
	 * handles and saved widths back on tables already in the DOM.
	 */
	private restoreHandlesInReadingViews() {
		const seen = new Set<HTMLTableElement>();
		this.app.workspace.iterateAllLeaves((leaf) => {
			const view = leaf.view;
			if (!(view instanceof MarkdownView) || view.getMode() !== 'preview') return;
			const root = view.previewMode?.containerEl;
			if (!root) return;
			const hostPath = view.file?.path ?? '';
			root.querySelectorAll<HTMLTableElement>('table').forEach((table) => {
				if (seen.has(table)) return;
				seen.add(table);
				this.makeTableResizable(table, this.sourcePathForTable(table, hostPath));
			});
		});
	}

	/**
	 * Note that owns this editor table. `editorInfoField` arrived in Obsidian
	 * 0.16.0, after this plugin's minAppVersion, so the leaf that contains the
	 * table is used instead.
	 */
	private hostPathForTable(table: HTMLElement): string {
		let found = '';
		this.app.workspace.iterateAllLeaves((leaf) => {
			const view = leaf.view;
			if (!(view instanceof MarkdownView)) return;
			if (!view.containerEl.contains(table)) return;
			found = view.file?.path ?? '';
		});
		return found;
	}

	/** Tables already rendered in Live Preview. Reading view has its own restore. */
	private restoreHandlesInLivePreview() {
		this.app.workspace.iterateAllLeaves((leaf) => {
			const view = leaf.view;
			if (!(view instanceof MarkdownView) || view.getMode() !== 'source') return;
			const hostPath = view.file?.path ?? '';
			const tables = view.containerEl.getElementsByTagName('table');
			for (let i = 0; i < tables.length; i++) {
				const table = tables[i];
				if (!isLivePreviewTableWidget(table)) continue;
				this.makeTableResizable(table, this.sourcePathForTable(table, hostPath));
			}
		});
	}

	/**
	 * Embeds render another note inside the host preview. Walk from the
	 * outermost embed inward so each link resolves against the file that
	 * contains it; otherwise saved widths would be looked up on the wrong note.
	 */
	private sourcePathForTable(table: HTMLElement, hostPath: string): string {
		const embeds: HTMLElement[] = [];
		let node: HTMLElement | null = table.parentElement;
		while (node) {
			if (node.classList.contains('markdown-embed')) embeds.push(node);
			node = node.parentElement;
		}

		let path = hostPath;
		for (let i = embeds.length - 1; i >= 0; i--) {
			const src = embeds[i].getAttribute('src');
			if (!src) continue;
			const linkpath = embedLinkpath(src);
			if (!linkpath) continue;
			const target = this.app.metadataCache.getFirstLinkpathDest(linkpath, path);
			if (target) path = target.path;
		}
		return path;
	}

	/** Make disabling take effect immediately instead of waiting for the next render. */
	private removeAllHandles() {
		this.forEachOpenDocument((doc) => {
			this.stripHandlesUnder(doc);
		});
	}

	/** Remove handles and width flags under `root` (a document or an editor). */
	private stripHandlesUnder(root: ParentNode) {
		root.querySelectorAll('table').forEach((node) => {
			const table = asTable(node);
			if (!table) return;
			this.releaseTable(table);
			this.releaseAnchor(table);
			table.removeAttribute('data-resizable');
			table.removeAttribute('data-resizing');
			table.removeAttribute('data-table-id');
			table.removeAttribute('data-column-widths');
		});
		root.querySelectorAll('.table-column-resizer').forEach((handle) => {
			handle.remove();
		});
	}

	/** Take our wrapper away. An Obsidian wrapper (`.el-table`, `.table-wrapper`) stays. */
	private releaseAnchor(table: HTMLTableElement) {
		const parent = table.parentElement;
		if (!parent?.classList.contains(ANCHOR_CLASS)) return;
		directHandles(parent).forEach((handle) => handle.remove());
		if (parent.className !== ANCHOR_CLASS) {
			parent.classList.remove(ANCHOR_CLASS);
			return;
		}
		const grand = parent.parentElement;
		if (!grand) return;
		grand.insertBefore(table, parent);
		parent.remove();
	}

	/** Main window, plus any popout whose workspace leaf is open. */
	private forEachOpenDocument(visit: (doc: Document) => void): void {
		const seen = new Set<Document>();
		const visitDoc = (doc: Document | null) => {
			if (doc === null || seen.has(doc)) return;
			seen.add(doc);
			visit(doc);
		};
		visitDoc(window.document);
		this.app.workspace.iterateAllLeaves((leaf) => {
			visitDoc(leaf.view.containerEl.ownerDocument);
		});
	}
}

class TableColumnResizerSettingTab extends PluginSettingTab {
	plugin: TableColumnResizerPlugin;

	/** Declarative settings (Obsidian 1.13.0+): powers the settings search. */
	getSettingDefinitions(): SettingDefinitionItem[] {
		return [
			{
				name: ENABLE_NAME,
				desc: ENABLE_DESC,
				control: {
					type: 'toggle',
					key: 'enabled',
					defaultValue: DEFAULT_SETTINGS.enabled,
				},
			},
			{
				name: MIN_WIDTH_NAME,
				desc: MIN_WIDTH_DESC,
				control: {
					type: 'number',
					key: 'minColumnWidth',
					defaultValue: DEFAULT_SETTINGS.minColumnWidth,
					step: 1,
					validate: (value) => widthSettingError(value),
				},
			},
			{
				name: MAX_WIDTH_NAME,
				desc: MAX_WIDTH_DESC,
				control: {
					type: 'number',
					key: 'maxColumnWidth',
					defaultValue: DEFAULT_SETTINGS.maxColumnWidth,
					step: 1,
					validate: (value) => widthSettingError(value),
				},
			},
		];
	}

	getControlValue(key: string): unknown {
		return this.plugin.settings[key as keyof PluginSettings];
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		switch (key) {
			case 'enabled':
				await this.plugin.setEnabled(Boolean(value));
				return;
			case 'minColumnWidth':
			case 'maxColumnWidth':
				await this.commitWidthBound(key, value);
				return;
			default:
				return;
		}
	}

	/**
	 * Persist one limit. Returns false when `value` is not a positive integer.
	 * When the other limit has to move to keep min <= max, its input is updated
	 * in place. `SettingTab.update()` arrived in Obsidian 1.13.0, after this
	 * plugin's minAppVersion of 0.15.0, so it is not called.
	 */
	private async commitWidthBound(bound: WidthBound, value: unknown): Promise<boolean> {
		const beforeMin = this.plugin.settings.minColumnWidth;
		const beforeMax = this.plugin.settings.maxColumnWidth;
		if (!assignWidthBound(this.plugin.settings, bound, value)) return false;
		const minChanged = this.plugin.settings.minColumnWidth !== beforeMin;
		const maxChanged = this.plugin.settings.maxColumnWidth !== beforeMax;
		if (minChanged || maxChanged) await this.plugin.saveSettings();
		const pairedChanged = bound === 'minColumnWidth' ? maxChanged : minChanged;
		if (pairedChanged) {
			this.syncWidthInput(bound === 'minColumnWidth' ? 'maxColumnWidth' : 'minColumnWidth');
		}
		return true;
	}

	/** Show a stored limit in the open settings tab, declarative or legacy. */
	private syncWidthInput(bound: WidthBound): void {
		const label = widthControlName(bound);
		const value = String(this.plugin.settings[bound]);
		const items = this.containerEl.querySelectorAll('.setting-item');
		for (let i = 0; i < items.length; i++) {
			const item = items[i];
			if (item.querySelector('.setting-item-name')?.textContent !== label) continue;
			const input = item.querySelector('input');
			if (input) writeInputValue(input, value);
			return;
		}
	}

	/**
	 * Imperative settings UI for Obsidian versions before 1.13.0.
	 * 1.13 and later render {@link getSettingDefinitions} instead and do not
	 * call this method. It stays because minAppVersion is 0.15.0. Nothing in
	 * this tab calls `display()`; that method has been deprecated since 1.13.0.
	 */
	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl)
			.setName(ENABLE_NAME)
			.setDesc(ENABLE_DESC)
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.enabled).onChange(async (value) => {
					await this.plugin.setEnabled(value);
				})
			);

		new Setting(containerEl)
			.setName(MIN_WIDTH_NAME)
			.setDesc(MIN_WIDTH_DESC)
			.addText((text) =>
				text
					.setValue(String(this.plugin.settings.minColumnWidth))
					.onChange(async (value) => {
						if (!(await this.commitWidthBound('minColumnWidth', value))) return;
						// display() would rebuild the tab to show the stored integer.
						// Write it on this field instead; commitWidthBound updates the other.
						const canonical = String(this.plugin.settings.minColumnWidth);
						if (text.getValue() !== canonical) text.setValue(canonical);
					})
			);

		new Setting(containerEl)
			.setName(MAX_WIDTH_NAME)
			.setDesc(MAX_WIDTH_DESC)
			.addText((text) =>
				text
					.setValue(String(this.plugin.settings.maxColumnWidth))
					.onChange(async (value) => {
						if (!(await this.commitWidthBound('maxColumnWidth', value))) return;
						const canonical = String(this.plugin.settings.maxColumnWidth);
						if (text.getValue() !== canonical) text.setValue(canonical);
					})
			);
	}
}
