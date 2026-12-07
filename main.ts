import { Plugin, MarkdownPostProcessorContext, PluginSettingTab, Setting, SettingDefinitionItem, MarkdownView } from 'obsidian';
import { createLivePreviewExtension } from './live-preview';
import {
	buildTableId,
	clampColumnWidth,
	columnWidthsFromStyles,
	commitColumnWidth,
	isLivePreviewTableWidget,
	storeColumnWidths,
	stylesForColumnWidth,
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
}

/**
 * The editor or reading view that owns `table`. A replacement widget is
 * created inside this element; tables in other panes are not.
 */
function dragRootForTable(table: HTMLElement): HTMLElement | null {
	const editor = table.closest('.cm-editor');
	if (editor) return editor as HTMLElement;
	const preview = table.closest('.markdown-preview-view');
	if (preview) return preview as HTMLElement;
	return null;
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

function directHandle(cell: HTMLElement): HTMLElement | null {
	for (let i = 0; i < cell.children.length; i++) {
		const child = cell.children[i];
		if (child.classList.contains('table-column-resizer')) return child as HTMLElement;
	}
	return null;
}

/** Header handles match the columns. The last column has none. */
function handlesLookRight(table: HTMLTableElement): boolean {
	const header = table.rows[0];
	if (!header) return false;
	const last = header.cells.length - 1;
	for (let i = 0; i < header.cells.length; i++) {
		const handle = directHandle(header.cells[i]);
		if (i === last) {
			if (handle) return false;
			continue;
		}
		if (!handle) return false;
		if (handle.getAttribute('data-col') !== String(i)) return false;
	}
	return true;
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
		const removedWidths = this.pruneStaleWidths();
		if (removedWidths || widthLimitsWereRepaired(data.settings, this.settings)) {
			await this.saveSettings();
		}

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
				stripHandles: (root) => this.stripHandlesUnder(root),
			})
		);

		this.addSettingTab(new TableColumnResizerSettingTab(this.app, this));
	}

	onunload() {
		// Clean up drag state in case the plugin is disabled mid-drag.
		this.endResize();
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
	}

	/**
	 * One handle per header cell except the last column, whose right edge is
	 * the table edge. Existing handles are kept when they already match.
	 */
	private ensureHandles(table: HTMLTableElement, sourcePath: string) {
		const headerRow = table.rows[0];
		if (!headerRow) return;
		const last = headerRow.cells.length - 1;
		for (let i = 0; i < headerRow.cells.length; i++) {
			const cell = headerRow.cells[i];
			const existing = directHandle(cell);
			if (i === last) {
				existing?.remove();
				continue;
			}
			if (
				existing &&
				existing.getAttribute('data-col') === String(i) &&
				existing.getAttribute('data-source-path') === sourcePath
			) {
				continue;
			}
			existing?.remove();
			const handle = cell.createDiv({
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
	}

	applySavedWidths(table: HTMLTableElement, sourcePath: string) {
		const widths = this.tableWidths[this.getTableId(table, sourcePath)];
		if (!widths) {
			// The widget element can be reused for a different table. Drop widths
			// we painted earlier so the new table is not stuck with them.
			if (table.hasAttribute('data-column-widths')) this.clearColumnWidths(table);
			return;
		}

		table.setAttribute('data-column-widths', 'true');
		setElementCss(table, { tableLayout: 'fixed' });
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
		const table = asTable(handle.closest('table'));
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

		doc.addEventListener('pointermove', this.handlePointerMove);
		doc.addEventListener('pointerup', this.handlePointerUp);
		doc.addEventListener('pointercancel', this.handlePointerUp);
	}

	handlePointerMove = (e: PointerEvent) => {
		if (!this.isResizing) return;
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
	};

	handlePointerUp = () => {
		if (!this.isResizing) return;
		const table = this.connectedDragTable();
		const sourcePath = this.currentSourcePath;
		const tableId = this.dragTableId;
		const column = this.currentColumn;
		const width = this.dragWidth;
		const moved = this.dragMoved;
		this.endResize();
		if (table) {
			void this.saveWidths(table, sourcePath);
		} else if (moved && tableId && column >= 0 && width > 0) {
			// The widget was swapped for Markdown source mid-drag. Keep the
			// width in plugin data; the note is not modified.
			void this.saveDraggedColumn(tableId, column, width);
		}
	};

	private endResize() {
		this.isResizing = false;
		const doc = this.dragDoc;
		this.dragDoc = null;
		if (doc) {
			doc.removeEventListener('pointermove', this.handlePointerMove);
			doc.removeEventListener('pointerup', this.handlePointerUp);
			doc.removeEventListener('pointercancel', this.handlePointerUp);
			doc.body.classList.remove('table-resizing');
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
		// `row.cells` is that row's list of cell elements, not visual column
		// slots. Colspan/rowspan are not resolved; the width goes on the cell
		// at this index in each row that has one.
		Array.from(table.rows).forEach((row) => {
			const cell = row.cells[columnIndex];
			if (!cell) return;
			if (cell.style.width === styles.width && cell.style.minWidth === styles.minWidth && cell.style.maxWidth === styles.maxWidth) {
				return;
			}
			setElementCss(cell, styles);
		});
	}

	private clearColumnWidths(table: HTMLTableElement) {
		table.removeAttribute('data-column-widths');
		setElementCss(table, { tableLayout: '' });
		Array.from(table.rows).forEach((row) => {
			Array.from(row.cells).forEach((cell) => {
				if (!cell.style.width && !cell.style.minWidth && !cell.style.maxWidth) return;
				setElementCss(cell, { width: '', minWidth: '', maxWidth: '' });
			});
		});
	}

	async saveWidths(table: HTMLTableElement, sourcePath: string) {
		const tableId = this.getTableId(table, sourcePath);
		const headerRow = table.rows[0];
		if (!headerRow) return;

		const measured: Array<{ index: number; styleWidth: string }> = [];
		Array.from(headerRow.cells).forEach((cell) => {
			measured.push({ index: cell.cellIndex, styleWidth: cell.style.width });
		});
		storeColumnWidths(this.tableWidths, tableId, columnWidthsFromStyles(measured));
		await this.saveData({ settings: this.settings, tableWidths: this.tableWidths });
	}

	/** Persist one column when the rendered table is already gone. Does not touch the note. */
	private async saveDraggedColumn(tableId: string, column: number, width: number) {
		commitColumnWidth(this.tableWidths, tableId, column, width);
		await this.saveData({ settings: this.settings, tableWidths: this.tableWidths });
	}

	/**
	 * Stable id: source path + hash of the table's text content.
	 * Widths survive restarts and edits elsewhere in the note; they reset
	 * when the table's own content changes.
	 */
	getTableId(table: HTMLTableElement, sourcePath: string): string {
		return buildTableId(tableAsIdSource(table), sourcePath);
	}

	/** Drop saved widths for files that no longer exist, and cap entries per file. */
	private pruneStaleWidths(): boolean {
		const ids = Object.keys(this.tableWidths);
		if (ids.length === 0) return false;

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

		return removed;
	}

	async saveSettings() {
		await this.saveData({ settings: this.settings, tableWidths: this.tableWidths });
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
		root.querySelectorAll('table[data-resizable], table[data-table-id], table[data-column-widths]').forEach((table) => {
			table.removeAttribute('data-resizable');
			table.removeAttribute('data-resizing');
			table.removeAttribute('data-table-id');
			table.removeAttribute('data-column-widths');
		});
		root.querySelectorAll('.table-column-resizer').forEach((handle) => {
			handle.remove();
		});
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
