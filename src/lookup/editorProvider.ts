import * as vscode from 'vscode';
import { LookupList } from './model';
import { parseLookupText, serializeLookup } from './csv';
import { openRelativeLink } from '../util';
import { editorHtml, formatParseError, replaceDocumentText } from '../editorWebview';
import { getLookupWebviewStrings } from './webviewStrings';

type WebviewToExtensionMessage =
	| { type: 'ready' }
	| { type: 'edit'; lookup: LookupList }
	// A relative file link in the description (see openRelativeLink in util.ts).
	| { type: 'openRelative'; target: string }
	| { type: 'columnWidths'; columnWidths: Record<string, number> };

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

		// Self-initiated WorkspaceEdits are counted, so that the change events
		// they cause are not taken for external changes (a simple flag would lose
		// track of overlapping edits). The table editor compares texts instead
		// (see table/editorProvider.ts): VS Code may merge or split the events of
		// overlapping edits, and a count then drifts.
		let selfEditsPending = 0;
		/** Most recent self-initiated document text — the comparison base while edits are in flight. */
		let lastQueuedText: string | null = null;

		const postState = () => {
			const state = this.readState(document);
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
			if (selfEditsPending > 0) {
				selfEditsPending--;
				if (selfEditsPending === 0) {
					lastQueuedText = null;
				}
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
					const columnWidths = this.context.globalState.get<Record<string, number>>(COLUMN_WIDTHS_STATE_KEY, {});
					void webviewPanel.webview.postMessage({ type: 'init', strings, columnWidths, ...state });
					break;
				}
				case 'edit': {
					const newText = serializeLookup(message.lookup);
					// Compare against the most recent self-initiated text while edits
					// are in flight — document.getText() lags behind in that case.
					if (newText === (lastQueuedText ?? document.getText())) {
						break;
					}
					lastQueuedText = newText;
					selfEditsPending++;
					const applied = await replaceDocumentText(document, newText);
					if (!applied) {
						selfEditsPending = Math.max(0, selfEditsPending - 1);
						lastQueuedText = null;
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
			}
		});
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
