import type { Extension } from '@codemirror/state';
import { ViewPlugin, type EditorView, type PluginValue } from '@codemirror/view';
import { editorLivePreviewField } from 'obsidian';
import { isHtmlTable, isLivePreviewTableWidget } from './table-resize';

/**
 * Hooks the plugin needs from a CodeMirror view. Kept as callbacks so this
 * file does not import the plugin class.
 */
export interface LivePreviewController {
	isEnabled(): boolean;
	/** Instrument one rendered Live Preview table. The plugin resolves which note it belongs to. */
	attachTable(table: HTMLTableElement): void;
	/** Capture-phase pointerdown. Return true when the event hit a resize handle. */
	onHandlePointerDown(event: PointerEvent): boolean;
	/** Drop handles we added under this editor, for example when Live Preview turns off. */
	stripHandles(root: HTMLElement): void;
}

const HANDLE_SELECTOR = '.table-column-resizer';

function eventTargetElement(event: Event): HTMLElement | null {
	const target = event.target;
	if (!target || typeof (target as Node).nodeType !== 'number') return null;
	const node = target as Node;
	if (node.nodeType === Node.ELEMENT_NODE) return node as HTMLElement;
	return node.parentElement;
}

function handleFromEvent(event: Event): HTMLElement | null {
	const el = eventTargetElement(event);
	if (!el) return null;
	return el.closest(HANDLE_SELECTOR);
}

/**
 * Live Preview tables are CodeMirror widgets (`.cm-table-widget`), not markdown
 * post-processor sections. When the cursor moves into the table, Obsidian
 * removes the widget and shows the pipe-table source; when the cursor leaves,
 * a new widget is built. This extension re-attaches handles on that new widget
 * and swallows pointer events that land on a handle so the click does not
 * count as "edit this table".
 */
export function createLivePreviewExtension(controller: LivePreviewController): Extension {
	return ViewPlugin.fromClass(
		class LivePreviewTables implements PluginValue {
			private readonly observer: MutationObserver;
			private pending = false;
			private dead = false;

			private readonly onPointerDown = (event: Event) => {
				if (event.type !== 'pointerdown') return;
				const pointer = event as PointerEvent;
				if (pointer.button !== 0) return;
				if (!handleFromEvent(event)) return;
				// Stop the editor before it moves the selection into the table.
				// That selection is what swaps the rendered widget for source.
				pointer.preventDefault();
				pointer.stopPropagation();
				controller.onHandlePointerDown(pointer);
			};

			private readonly blockHandleClick = (event: Event) => {
				if (event.type !== 'mousedown' && event.type !== 'click') return;
				const mouse = event as MouseEvent;
				if (typeof mouse.button === 'number' && mouse.button !== 0) return;
				if (!handleFromEvent(event)) return;
				mouse.preventDefault();
				mouse.stopPropagation();
			};

			constructor(private readonly view: EditorView) {
				this.observer = new MutationObserver(() => this.schedule());
				this.observer.observe(view.dom, { childList: true, subtree: true });
				view.dom.addEventListener('pointerdown', this.onPointerDown, true);
				view.dom.addEventListener('mousedown', this.blockHandleClick, true);
				view.dom.addEventListener('click', this.blockHandleClick, true);
				this.schedule();
			}

			/** Decorations have been drawn, so a widget created by this update is in the DOM. */
			docViewUpdate(): void {
				this.schedule();
			}

			destroy(): void {
				this.dead = true;
				this.observer.disconnect();
				this.view.dom.removeEventListener('pointerdown', this.onPointerDown, true);
				this.view.dom.removeEventListener('mousedown', this.blockHandleClick, true);
				this.view.dom.removeEventListener('click', this.blockHandleClick, true);
				controller.stripHandles(this.view.dom);
			}

			private schedule(): void {
				if (this.pending || this.dead) return;
				this.pending = true;
				const win = this.view.dom.ownerDocument.defaultView;
				const run = () => {
					this.pending = false;
					if (!this.dead) this.sync();
				};
				if (win) win.requestAnimationFrame(run);
				else run();
			}

			private sync(): void {
				if (this.dead) return;
				const live = this.view.state.field(editorLivePreviewField, false) === true;
				if (!live || !controller.isEnabled()) {
					controller.stripHandles(this.view.dom);
					return;
				}
				const tables = this.view.dom.getElementsByTagName('table');
				for (let i = 0; i < tables.length; i++) {
					const table = tables[i];
					if (!isHtmlTable(table) || !isLivePreviewTableWidget(table)) continue;
					controller.attachTable(table);
				}
			}
		}
	);
}
