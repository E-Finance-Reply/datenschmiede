import * as vscode from 'vscode';
import { detectTableRenames } from '../refs/detect';
import { offerReferenceUpdates } from '../refs/follow';
import { Table } from './model';
import { parseTableText, serializeTable } from './toml';
import { openRelativeLink } from '../util';
import { SelfEdits, editorHtml, formatParseError } from '../editorWebview';
import { getWebviewStrings } from './webviewStrings';
import { GeneratorBase } from '../generator/base';
import { FileGeneratorOption, toFileGeneratorOptions, toGeneratorList, toLookupRefs, toTableOptions } from '../workspace/items';
import { GeneratorParameter, KnownLookupRef, KnownTableRef } from '../generator/types';
import { isCustomGeneratorId } from '../generator/custom';
import { runTablePreview } from './preview';
import { WorkspaceIndex } from '../workspaceIndex';

type WebviewToExtensionMessage =
	| { type: 'ready' }
	// `typing`: sent in a pause while a field is being typed in, not when it was left (see postEdit in media/table.js).
	| { type: 'edit'; table: Table; typing?: boolean }
	| { type: 'preview' }
	// A relative file link in a description (see openRelativeLink in util.ts).
	| { type: 'openRelative'; target: string }
	| { type: 'columnWidths'; columnWidths: Record<string, number> };

/** Key of the grid column widths remembered per machine (across all .td files). */
const COLUMN_WIDTHS_STATE_KEY = 'datenschmiede.columnWidths';

/**
 * A generator as the webview needs it (a serializable description instead of
 * the GeneratorBase instance): the picker list, the parameter dialog and the
 * display text are built from it on the client side (see media/table.js).
 */
export interface GeneratorOption {
	id: string;
	label: string;
	description: string;
	parameters: GeneratorParameter[];
	/** Display template with `{param}` placeholders (see fillDisplayTemplate in generator/types.ts). */
	displayTemplate?: string;
	/** Pairs of parameters of which the first must not be greater than the second (see GeneratorSpec.orderedPairs). */
	orderedPairs: [string, string][];
	/** `true` for custom generators coming from `.tdgen` files. */
	custom: boolean;
	/** `true` for the foreign key generator — selectable on FK columns only. */
	fkOnly: boolean;
}

/**
 * Maps the generators a column can select to their serializable webview
 * description. The file generators among them are handed over on their own
 * (see toFileGeneratorOptions): they belong to the file type card.
 */
function toGeneratorOptions(generators: GeneratorBase[]): GeneratorOption[] {
	return generators.filter((generator) => generator.scope === 'column').map((generator) => ({
		id: generator.id,
		label: generator.name,
		description: generator.description,
		parameters: generator.parameters,
		displayTemplate: generator.displayTemplate,
		orderedPairs: generator.orderedPairs,
		custom: isCustomGeneratorId(generator.id),
		fkOnly: generator.id === 'foreign-key',
	}));
}

/**
 * Custom text editor for .td files.
 *
 * The file on disk stays plain TOML text (see toml.ts). This class keeps the
 * webview (the form) and the VS Code text document in sync: changes made in the
 * form are written back as TOML, while external changes to the text (undo, git,
 * manual editing) are re-parsed and pushed to the webview. Content problems
 * (e.g. a foreign key column without a referenced table) are reported in the
 * Problems view by the workspace-wide background validation (see
 * src/diagnostics.ts) — for unopened files as well; the webview surfaces the
 * same rules inline on the field.
 */
export class TableEditorProvider implements vscode.CustomTextEditorProvider, vscode.Disposable {
	public static readonly viewType = 'datenschmiede.tableEditor';

	public static register(context: vscode.ExtensionContext, index: WorkspaceIndex): vscode.Disposable {
		const provider = new TableEditorProvider(context, index);
		const providerRegistration = vscode.window.registerCustomEditorProvider(TableEditorProvider.viewType, provider, {
			webviewOptions: { retainContextWhenHidden: true },
			supportsMultipleEditorsPerDocument: false,
		});
		return vscode.Disposable.from(providerRegistration, provider);
	}

	/** All currently open .td webviews, so they can be notified about file changes in the workspace. */
	private readonly panels = new Set<vscode.WebviewPanel>();
	/**
	 * Most recently determined table list of the workspace, used to validate FK
	 * references (see validateTable). It is refreshed on every broadcast (file
	 * changes in the workspace, reported by the shared workspace index), so by
	 * construction it is at most a few hundred milliseconds stale — which the
	 * fast, synchronous validation on every keystroke (onDidChangeTextDocument)
	 * requires, as re-reading all .td files there would be far too expensive.
	 */
	private cachedTableOptions: KnownTableRef[] = [];
	/** Most recently determined generator list (built-in + `.tdgen` files), analogous to cachedTableOptions. */
	private cachedGenerators: GeneratorBase[] = [];
	/** Most recently determined lookup lists (.lkp), analogous to cachedTableOptions. */
	private cachedLookups: KnownLookupRef[] = [];
	/** Most recently determined custom file generators (.filegen) for the file type picker. */
	private cachedFileGenerators: FileGeneratorOption[] = [];
	private readonly indexSub: vscode.Disposable;

	constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly index: WorkspaceIndex,
	) {
		// The shared workspace index watches all Datenschmiede files (no own
		// watchers needed) and already reports changes debounced — .td/.tdgen/.lkp
		// are the ones affecting the three picker lists.
		this.indexSub = index.onDidChange((kinds) => {
			if (kinds.has('td') || kinds.has('tdgen') || kinds.has('lkp') || kinds.has('filegen')) {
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
		webviewPanel.webview.html = this.getHtml(webviewPanel.webview);

		this.panels.add(webviewPanel);
		// Read fresh instead of using the (possibly still empty or stale) cache,
		// so that opening the editor does not briefly flash a wrong "table not
		// found" before the first broadcast has run.
		void this.refreshOptionsCache();

		// What the form writes into the document must not come back as an
		// update: rebuilding the form would cost cursor, focus and any open
		// parameter dialog (see SelfEdits).
		const selfEdits = new SelfEdits(document);

		// The table as of the last finished input — what a changed name is
		// compared with to tell a rename (see refs/detect.ts). Changes from
		// outside (undo, git, a rename that was followed into this file) move it
		// along: they are not something this editor did.
		let settled: Table | null = null;

		const postState = () => {
			selfEdits.showsDocument();
			const state = this.readState(document);
			settled = 'table' in state ? state.table : null;
			if ('table' in state) {
				void webviewPanel.webview.postMessage({ type: 'update', table: state.table });
			} else {
				void webviewPanel.webview.postMessage({ type: 'parseError', message: state.parseError });
			}
		};

		const changeDocSub = vscode.workspace.onDidChangeTextDocument((e) => {
			if (e.document.uri.toString() !== document.uri.toString()) {
				return;
			}
			// The workspace index keeps the picker lists current (it also watches
			// typing in open editors) — only our own state is handled here.
			if (selfEdits.isOwnChange(e)) {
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
					const state = this.readState(document);
					settled = 'table' in state ? state.table : null;
					await this.refreshOptionsCache();
					const columnWidths = this.context.globalState.get<Record<string, number>>(COLUMN_WIDTHS_STATE_KEY, {});
					void webviewPanel.webview.postMessage({
						type: 'init',
						strings,
						tableOptions: this.cachedTableOptions,
						generatorOptions: toGeneratorOptions(this.cachedGenerators),
						lookupOptions: this.cachedLookups,
						fileGeneratorOptions: this.cachedFileGenerators,
						columnWidths,
						...state,
					});
					break;
				}
				case 'edit': {
					await selfEdits.write(serializeTable(message.table));
					if (!message.typing) {
						// Read back from the document rather than taken from the
						// message: what counts is what was written.
						const state = this.readState(document);
						const now = 'table' in state ? state.table : null;
						const renames = settled && now ? detectTableRenames(settled, now) : [];
						settled = now;
						offerReferenceUpdates(renames);
					}
					break;
				}
				case 'preview': {
					// Generates 20 records with the current configuration through
					// the Python runner (see table/preview.ts); runTablePreview
					// shows any error message itself.
					const result = await runTablePreview(this.context, document);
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
					// Remembered per machine across all .td files (a personal display
					// preference, not part of the table definition itself).
					await this.context.globalState.update(COLUMN_WIDTHS_STATE_KEY, message.columnWidths);
					break;
				}
			}
		});
	}

	/** Reads and parses the document; returns either the table model or a localized error message. */
	private readState(document: vscode.TextDocument): { table: Table } | { parseError: string } {
		try {
			return { table: parseTableText(document.getText()) };
		} catch (err) {
			return { parseError: formatParseError(err) };
		}
	}

	/** Pulls the current index snapshot and keeps the three picker lists ready for the webviews. */
	private async refreshOptionsCache(): Promise<void> {
		const snapshot = await this.index.snapshot();
		this.cachedTableOptions = toTableOptions(snapshot.tables);
		this.cachedGenerators = toGeneratorList(snapshot.generators, snapshot.fileGenerators);
		this.cachedLookups = toLookupRefs(snapshot.lookups);
		this.cachedFileGenerators = toFileGeneratorOptions(snapshot.fileGenerators);
	}

	/**
	 * Pushes the current picker lists to every open .td webview (e.g. after a
	 * table, generator or lookup list was created, deleted or renamed); the
	 * Problems view is kept up to date by the workspace-wide background
	 * validation (see src/diagnostics.ts). Debouncing is handled by the
	 * workspace index (see the constructor).
	 */
	private async broadcastOptions(): Promise<void> {
		await this.refreshOptionsCache();
		const generatorOptions = toGeneratorOptions(this.cachedGenerators);
		for (const panel of this.panels) {
			void panel.webview.postMessage({
				type: 'options',
				tableOptions: this.cachedTableOptions,
				generatorOptions,
				lookupOptions: this.cachedLookups,
				fileGeneratorOptions: this.cachedFileGenerators,
			});
		}
	}

	/** The webview HTML shell: CSP with a per-load nonce, stylesheets and the unbundled scripts (see editorHtml). */
	private getHtml(webview: vscode.Webview): string {
		return editorHtml(webview, this.context.extensionUri, { title: 'Table Editor', scripts: ['common.js', 'table.js'] });
	}
}
