import * as vscode from 'vscode';
import * as path from 'path';
import { detectLookupRenames } from '../refs/detect';
import { offerReferenceUpdates } from '../refs/follow';
import { LookupList } from './model';
import { parseLookupText, serializeLookup } from './csv';
import { openRelativeLink } from '../util';
import { SelfEdits, editorHtml, formatParseError, replaceDocumentText } from '../editorWebview';
import { appendToLookup, parseClipboardTable } from './import';
import { askLookupImport } from './importFlow';
import { getLookupWebviewStrings } from './webviewStrings';

type WebviewToExtensionMessage =
	| { type: 'ready' }
	// `typing`: sent in a pause while a field is being typed in, not when it was left (see postEdit in media/lookup.js).
	| { type: 'edit'; lookup: LookupList; typing?: boolean }
	// A relative file link in the description (see openRelativeLink in util.ts).
	| { type: 'openRelative'; target: string }
	| { type: 'columnWidths'; columnWidths: Record<string, number> }
	// Text the grid was given by a paste: split into cells here, where the one
	// reader of delimited text lives; `anchor` travels along untouched.
	| { type: 'parseClipboard'; text: string; anchor: unknown }
	// The "Paste Rows" button: the webview cannot read the clipboard itself.
	| { type: 'pasteFromClipboard' }
	| { type: 'importCsv' };

/** Largest text taken from the clipboard as rows — far more than a list one edits by hand holds. */
const MAX_CLIPBOARD_LENGTH = 5_000_000;

/** Key of the grid column widths remembered per machine (across all .lkp files). */
const COLUMN_WIDTHS_STATE_KEY = 'datenschmiede.lookupColumnWidths';

/**
 * Custom text editor for .lkp files (the test data generator's lookup lists).
 *
 * The file on disk stays plain CSV text (see lookup/csv.ts); as in
 * table/editorProvider.ts this class keeps the webview and the VS Code text
 * document in sync. Content problems (missing or invalid weights) are reported
 * in the Problems view by the workspace-wide background validation (see
 * src/diagnostics.ts) — for unopened files as well.
 */
export class LookupEditorProvider implements vscode.CustomTextEditorProvider, vscode.Disposable {
	public static readonly viewType = 'datenschmiede.lookupEditor';

	public static register(context: vscode.ExtensionContext): vscode.Disposable {
		const provider = new LookupEditorProvider(context);
		const providerRegistration = vscode.window.registerCustomEditorProvider(LookupEditorProvider.viewType, provider, {
			webviewOptions: { retainContextWhenHidden: true },
			supportsMultipleEditorsPerDocument: false,
		});
		return vscode.Disposable.from(providerRegistration, provider);
	}

	constructor(private readonly context: vscode.ExtensionContext) {}

	public dispose(): void {}

	public async resolveCustomTextEditor(
		document: vscode.TextDocument,
		webviewPanel: vscode.WebviewPanel,
		_token: vscode.CancellationToken,
	): Promise<void> {
		const strings = getLookupWebviewStrings(vscode.env.language);

		webviewPanel.webview.options = {
			enableScripts: true,
			localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')],
		};
		webviewPanel.webview.html = this.getHtml(webviewPanel.webview);

		// What the form writes into the document must not come back as an
		// update: rebuilding the grid would cost cursor and focus (see SelfEdits).
		const selfEdits = new SelfEdits(document);

		// The list as of the last finished input — what a changed name is
		// compared with to tell a rename (see refs/detect.ts); changes from
		// outside move it along.
		let settled: LookupList | null = null;
		/** The name others refer to the list by: its own, or the file's where it has none (see buildLookupEntry). */
		const referenceName = (list: LookupList) => list.name.trim() || path.posix.basename(document.uri.path).replace(/\.lkp$/, '');

		const postState = () => {
			selfEdits.showsDocument();
			const state = this.readState(document);
			settled = 'lookup' in state ? state.lookup : null;
			if ('lookup' in state) {
				void webviewPanel.webview.postMessage({ type: 'update', lookup: state.lookup });
			} else {
				void webviewPanel.webview.postMessage({ type: 'parseError', message: state.parseError });
			}
		};

		const changeDocSub = vscode.workspace.onDidChangeTextDocument((e) => {
			if (e.document.uri.toString() !== document.uri.toString()) {
				return;
			}
			if (selfEdits.isOwnChange(e)) {
				return;
			}
			postState();
		});

		webviewPanel.onDidDispose(() => {
			changeDocSub.dispose();
		});

		webviewPanel.webview.onDidReceiveMessage(async (message: WebviewToExtensionMessage) => {
			switch (message.type) {
				case 'ready': {
					const state = this.readState(document);
					settled = 'lookup' in state ? state.lookup : null;
					const columnWidths = this.context.globalState.get<Record<string, number>>(COLUMN_WIDTHS_STATE_KEY, {});
					void webviewPanel.webview.postMessage({ type: 'init', strings, columnWidths, ...state });
					break;
				}
				case 'edit': {
					await selfEdits.write(serializeLookup(message.lookup));
					if (!message.typing) {
						const state = this.readState(document);
						const now = 'lookup' in state ? state.lookup : null;
						const renames = settled && now ? detectLookupRenames(referenceName(settled), settled, referenceName(now), now) : [];
						settled = now;
						offerReferenceUpdates(renames);
					}
					break;
				}
				case 'openRelative': {
					await openRelativeLink(document.uri, message.target);
					break;
				}
				case 'columnWidths': {
					// Remembered per machine across all .lkp files (a personal display
					// preference, not part of the list itself).
					await this.context.globalState.update(COLUMN_WIDTHS_STATE_KEY, message.columnWidths);
					break;
				}
				case 'parseClipboard': {
					if (typeof message.text === 'string' && message.text.length <= MAX_CLIPBOARD_LENGTH) {
						void webviewPanel.webview.postMessage({
							type: 'clipboardTable',
							records: parseClipboardTable(message.text),
							anchor: message.anchor,
						});
					}
					break;
				}
				case 'pasteFromClipboard': {
					const text = await vscode.env.clipboard.readText();
					const records = text.length <= MAX_CLIPBOARD_LENGTH ? parseClipboardTable(text) : [];
					if (records.length === 0) {
						void vscode.window.showInformationMessage(vscode.l10n.t('The clipboard holds no rows to paste.'));
						break;
					}
					void webviewPanel.webview.postMessage({ type: 'clipboardTable', records, anchor: null });
					break;
				}
				case 'importCsv': {
					await this.importCsv(document);
					break;
				}
			}
		});
	}

	/**
	 * "Import CSV…" of the editor: rows from a delimited file, in place of the
	 * list's rows or after them. Written as one edit of the document, which
	 * reaches the grid the way any change from outside does.
	 */
	private async importCsv(document: vscode.TextDocument): Promise<void> {
		const state = this.readState(document);
		if (!('lookup' in state)) {
			return;
		}
		const imported = await askLookupImport(undefined, vscode.Uri.joinPath(document.uri, '..'));
		if (!imported) {
			return;
		}
		const list = state.lookup;
		let next: LookupList = { ...list, columns: imported.columns, rows: imported.rows };
		if (list.rows.length > 0) {
			const replace = vscode.l10n.t('Replace the Rows');
			const append = vscode.l10n.t('Append');
			const choice = await vscode.window.showInformationMessage(
				vscode.l10n.t('The list already has {0} rows.', list.rows.length),
				{
					modal: true,
					detail: vscode.l10n.t('Appended rows are matched to the columns by name; their weights are taken as they are, so check the total afterwards.'),
				},
				append,
				replace,
			);
			if (!choice) {
				return;
			}
			if (choice === append) {
				next = appendToLookup(list, imported);
			}
		}
		await replaceDocumentText(document, serializeLookup(next));
	}

	/** Reads and parses the document; returns either the list model or a localized error message. */
	private readState(document: vscode.TextDocument): { lookup: LookupList } | { parseError: string } {
		try {
			return { lookup: parseLookupText(document.getText()) };
		} catch (err) {
			return { parseError: formatParseError(err) };
		}
	}

	/** The webview HTML shell: CSP with a per-load nonce, stylesheets and the unbundled scripts (see editorHtml). */
	private getHtml(webview: vscode.Webview): string {
		return editorHtml(webview, this.context.extensionUri, {
			title: 'Lookup List Editor',
			scripts: ['common.js', 'lookup.js'],
		});
	}
}
