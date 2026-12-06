import { Plugin, MarkdownPostProcessorContext, PluginSettingTab, Setting, SettingDefinitionItem, MarkdownView } from 'obsidian';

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
	'Drag column edges to resize tables in reading view. Turning this on or off applies immediately to tables already open.';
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

export default class TableColumnResizerPlugin extends Plugin {
	settings: PluginSettings;
	tableWidths: SavedTableWidths = {};

	private isResizing = false;
	private currentTable: HTMLTableElement | null = null;
	private currentSourcePath = '';
	private currentColumn = -1;
	private startX = 0;
	private startWidth = 0;
	/** Document the in-progress drag attached listeners and the cursor class to. */
	private dragDoc: Document | null = null;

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

		this.addSettingTab(new TableColumnResizerSettingTab(this.app, this));
	}

	onunload() {
		// Clean up drag state in case the plugin is disabled mid-drag.
		this.endResize();
	}

	processTables(element: HTMLElement, context: MarkdownPostProcessorContext) {
		if (!this.settings.enabled) return;
		element.querySelectorAll<HTMLTableElement>('table').forEach((table) => {
			this.makeTableResizable(table, context.sourcePath);
		});
	}

	makeTableResizable(table: HTMLTableElement, sourcePath: string) {
		if (table.hasAttribute('data-resizable')) return;
		table.setAttribute('data-resizable', 'true');

		this.applySavedWidths(table, sourcePath);

		const headerRow = table.rows[0];
		if (!headerRow) return;

		// Attach one handle per header cell (except the last column, whose
		// right edge is the table edge).
		Array.from(headerRow.cells).forEach((cell) => {
			if (cell.cellIndex === headerRow.cells.length - 1) return;

			const handle = cell.createDiv({ cls: 'table-column-resizer' });
			handle.addEventListener('pointerdown', (e) => {
				this.onHandlePointerDown(e, handle, table, cell.cellIndex, sourcePath);
			});
		});
	}

	applySavedWidths(table: HTMLTableElement, sourcePath: string) {
		const widths = this.tableWidths[this.getTableId(table, sourcePath)];
		if (!widths) return;

		setElementCss(table, { tableLayout: 'fixed' });
		// Object.keys keeps each width a number. Object.entries needed a cast
		// that the review reported as an unsafe call.
		for (const columnIndex of Object.keys(widths)) {
			const width = widths[Number(columnIndex)];
			this.setColumnWidth(table, Number.parseInt(columnIndex, 10), width);
		}
	}

	private onHandlePointerDown(e: PointerEvent, handle: HTMLElement, table: HTMLTableElement, columnIndex: number, sourcePath: string) {
		if (this.isResizing || e.button !== 0) return;
		e.preventDefault();

		this.isResizing = true;
		this.currentTable = table;
		this.currentSourcePath = sourcePath;
		this.currentColumn = columnIndex;
		this.startX = e.clientX;

		const headerCell = table.rows[0]?.cells[columnIndex];
		this.startWidth = headerCell ? headerCell.getBoundingClientRect().width : this.settings.minColumnWidth;

		// Fixed layout makes the browser respect the exact widths we set.
		setElementCss(table, { tableLayout: 'fixed' });
		table.setAttribute('data-resizing', 'true');

		// The table's own document, not the global `document`, so a drag in a
		// popout window tracks and clears the cursor in that same window.
		const doc = table.ownerDocument;
		this.dragDoc = doc;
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
		if (!this.isResizing || !this.currentTable) return;

		const deltaX = e.clientX - this.startX;
		const newWidth = Math.max(
			this.settings.minColumnWidth,
			Math.min(this.startWidth + deltaX, this.settings.maxColumnWidth)
		);

		this.setColumnWidth(this.currentTable, this.currentColumn, newWidth);
	};

	handlePointerUp = () => {
		if (!this.isResizing) return;
		const table = this.currentTable;
		const sourcePath = this.currentSourcePath;
		this.endResize();
		if (table) {
			void this.saveWidths(table, sourcePath);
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
	}

	setColumnWidth(table: HTMLTableElement, columnIndex: number, width: number) {
		const px = `${width}px`;
		// `row.cells` is that row's list of cell elements, not visual column
		// slots. Colspan/rowspan are not resolved; the width goes on the cell
		// at this index in each row that has one.
		Array.from(table.rows).forEach((row) => {
			const cell = row.cells[columnIndex];
			if (cell) {
				setElementCss(cell, { width: px, minWidth: px, maxWidth: px });
			}
		});
	}

	async saveWidths(table: HTMLTableElement, sourcePath: string) {
		const tableId = this.getTableId(table, sourcePath);
		const headerRow = table.rows[0];
		if (!headerRow) return;

		const widths: { [columnIndex: number]: number } = {};
		Array.from(headerRow.cells).forEach((cell) => {
			if (cell.style.width) {
				widths[cell.cellIndex] = Number.parseFloat(cell.style.width);
			}
		});

		if (Object.keys(widths).length === 0) {
			delete this.tableWidths[tableId];
		} else {
			this.tableWidths[tableId] = widths;
		}

		await this.saveData({ settings: this.settings, tableWidths: this.tableWidths });
	}

	/**
	 * Stable id: source path + hash of the table's text content.
	 * Widths survive restarts and edits elsewhere in the note; they reset
	 * when the table's own content changes.
	 */
	getTableId(table: HTMLTableElement, sourcePath: string): string {
		const content = table.textContent ?? '';
		let hash = 5381;
		for (let i = 0; i < content.length; i++) {
			hash = ((hash << 5) + hash + content.charCodeAt(i)) >>> 0;
		}
		return `${sourcePath}::${hash.toString(36)}`;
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
		if (value) this.restoreHandlesInReadingViews();
		else this.removeAllHandles();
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
			doc.querySelectorAll('table[data-resizable]').forEach((table) => {
				table.removeAttribute('data-resizable');
			});
			doc.querySelectorAll('.table-column-resizer').forEach((handle) => {
				handle.remove();
			});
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
