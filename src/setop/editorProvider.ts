import * as vscode from 'vscode';
import { SetForm, SetSourceTable, fromSetForm, toSetForm } from './model';
import { runSetPreview } from './preview';
import { parseSetText, serializeSet } from './toml';
import { SelfEdits, editorHtml, formatParseError } from '../editorWebview';
import { KnownLookupRef, KnownTableRef } from '../generator/types';
import { getWebviewStrings } from '../table/webviewStrings';
import { openRelativeLink } from '../util';
import { FileGeneratorOption, toFileGeneratorOptions, toLookupRefs, toSetSourceTables, toTableOptions } from '../workspace/items';
import { WorkspaceIndex } from '../workspaceIndex';

type WebviewToExtensionMessage =
	| { type: 'ready' }
	// The form of a set operation is a table plus its operands (see SetForm) — hence `table`, as in the table editor.
	| { type: 'edit'; table: Partial<SetForm>; typing?: boolean }
	| { type: 'preview' }
	| { type: 'openRelative'; target: string }
	| { type: 'columnWidths'; columnWidths: Record<string, number> };

/** Key of the grid column widths remembered per machine — shared with the table editor, whose webview this is. */
const COLUMN_WIDTHS_STATE_KEY = 'datenschmiede.columnWidths';

/**
 * Custom text editor for `.tdset` files: a set operation between two or more
 * generated tables (see setop/model.ts).
 *
 * The file on disk stays plain TOML text (see setop/toml.ts). The form is the
 * table editor's own webview (media/table.js) in its set mode: a set operation
 * is written like a table — file name, file type and all its settings — so the
 * overview, the structure tabs and the preview are shared, and only the
 * columns tab gives way to the tables that are combined and the result columns
 * they supply. Problems are reported in the Problems view by the
 * workspace-wide validation (see src/diagnostics.ts); the webview surfaces the
 * same rules inline on the field.
 */
export class SetEditorProvider implements vscode.CustomTextEditorProvider, vscode.Disposable {
	public static readonly viewType = 'datenschmiede.setEditor';

	public static register(context: vscode.ExtensionContext, index: WorkspaceIndex): vscode.Disposable {
		const provider = new SetEditorProvider(context, index);
		const providerRegistration = vscode.window.registerCustomEditorProvider(SetEditorProvider.viewType, provider, {
			webviewOptions: { retainContextWhenHidden: true },
			supportsMultipleEditorsPerDocument: false,
		});
		return vscode.Disposable.from(providerRegistration, provider);
	}

	/** All currently open `.tdset` webviews, so they can be told about changes in the workspace. */
	private readonly panels = new Set<vscode.WebviewPanel>();
	/** The tables of the workspace with the data types of their columns: what the operands are chosen from. */
	private cachedSetTables: SetSourceTable[] = [];
	/** Tables, lookup lists and file generators as the file type card needs them (see table/editorProvider.ts). */
	private cachedTableOptions: KnownTableRef[] = [];
	private cachedLookups: KnownLookupRef[] = [];
	private cachedFileGenerators: FileGeneratorOption[] = [];
	private readonly indexSub: vscode.Disposable;

	constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly index: WorkspaceIndex,
	) {
		this.indexSub = index.onDidChange((kinds) => {
			if (kinds.has('td') || kinds.has('lkp') || kinds.has('filegen')) {
				void this.broadcastOptions();
			}
		});
	}

	public dispose(): void {
		this.indexSub.dispose();
	}

	public async resolveCustomTextEditor(
		document: vscode.TextDocument,
		webviewPanel: vscode.WebviewPanel,
		_token: vscode.CancellationToken,
	): Promise<void> {
		const strings = getWebviewStrings(vscode.env.language);

		webviewPanel.webview.options = {
			enableScripts: true,
			localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')],
		};
		webviewPanel.webview.html = editorHtml(webviewPanel.webview, this.context.extensionUri, {
			title: 'Set Operation Editor',
			scripts: ['common.js', 'table.js'],
		});

		this.panels.add(webviewPanel);

		// What the form writes into the document must not come back as an
		// update: rebuilding the form would cost cursor and focus (see SelfEdits).
		const selfEdits = new SelfEdits(document);

		const postState = () => {
			selfEdits.showsDocument();
			const state = this.readState(document);
			if ('table' in state) {
				void webviewPanel.webview.postMessage({ type: 'update', table: state.table });
			} else {
				void webviewPanel.webview.postMessage({ type: 'parseError', message: state.parseError });
			}
		};

		const changeDocSub = vscode.workspace.onDidChangeTextDocument((e) => {
			if (e.document.uri.toString() !== document.uri.toString() || selfEdits.isOwnChange(e)) {
				return;
			}
			postState();
		});

		webviewPanel.onDidDispose(() => {
			changeDocSub.dispose();
			this.panels.delete(webviewPanel);
		});

		webviewPanel.webview.onDidReceiveMessage(async (message: WebviewToExtensionMessage) => {
			switch (message.type) {
				case 'ready': {
					// Read fresh rather than from a cache that may still be empty:
					// the form would otherwise flash "table not found" on every operand.
					await this.refreshOptionsCache();
					const columnWidths = this.context.globalState.get<Record<string, number>>(COLUMN_WIDTHS_STATE_KEY, {});
					void webviewPanel.webview.postMessage({
						type: 'init',
						mode: 'set',
						strings,
						...this.options(),
						columnWidths,
						...this.readState(document),
					});
					break;
				}
				case 'edit': {
					await selfEdits.write(serializeSet(fromSetForm(message.table)));
					break;
				}
				case 'preview': {
					// The first records of the result, generated like a table
					// preview (see setop/preview.ts); runSetPreview shows any
					// error message itself.
					const result = await runSetPreview(this.context, document);
					if (result) {
						void webviewPanel.webview.postMessage({ type: 'previewResult', ...result });
					} else {
						void webviewPanel.webview.postMessage({ type: 'previewDone' });
					}
					break;
				}
				case 'openRelative': {
					await openRelativeLink(document.uri, message.target);
					break;
				}
				case 'columnWidths': {
					await this.context.globalState.update(COLUMN_WIDTHS_STATE_KEY, message.columnWidths);
					break;
				}
			}
		});
	}

	/**
	 * Reads and parses the document into the state of the form — the set
	 * operation as a table with its operands (see toSetForm) — or a localized
	 * error message.
	 */
	private readState(document: vscode.TextDocument): { table: SetForm } | { parseError: string } {
		try {
			return { table: toSetForm(parseSetText(document.getText()), this.cachedSetTables) };
		} catch (err) {
			return { parseError: formatParseError(err) };
		}
	}

	/** The lists the form picks from, as its messages carry them. No column generators: a set operation generates nothing. */
	private options() {
		return {
			setTables: this.cachedSetTables,
			tableOptions: this.cachedTableOptions,
			generatorOptions: [],
			lookupOptions: this.cachedLookups,
			fileGeneratorOptions: this.cachedFileGenerators,
		};
	}

	/** Pulls the current index snapshot and keeps the picker lists ready for the webviews. */
	private async refreshOptionsCache(): Promise<void> {
		const snapshot = await this.index.snapshot();
		this.cachedSetTables = toSetSourceTables(snapshot.tables);
		this.cachedTableOptions = toTableOptions(snapshot.tables);
		this.cachedLookups = toLookupRefs(snapshot.lookups);
		this.cachedFileGenerators = toFileGeneratorOptions(snapshot.fileGenerators);
	}

	/** Pushes the current picker lists to every open `.tdset` webview (a table was created, renamed, got another column, …). */
	private async broadcastOptions(): Promise<void> {
		await this.refreshOptionsCache();
		for (const panel of this.panels) {
			void panel.webview.postMessage({ type: 'options', ...this.options() });
		}
	}
}
