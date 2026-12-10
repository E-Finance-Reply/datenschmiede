import * as vscode from 'vscode';
import { Chain, chainFileName, chainNameOf } from './model';
import { buildChainDiagram } from './diagram';
import { parseChainText, serializeChain } from './toml';
import { buildChainProblems, buildChainTableOptions } from './view';
import { getChainWebviewStrings } from './webviewStrings';
import { saveDiagram } from '../diagramExport';
import { SelfEdits, editorHtml, formatParseError } from '../editorWebview';
import { detectChainRenames } from '../refs/detect';
import { offerReferenceUpdates } from '../refs/follow';
import { TableEntry } from '../table/repository';
import { openRelativeLink } from '../util';
import { WorkspaceIndex } from '../workspaceIndex';

type WebviewToExtensionMessage =
	| { type: 'ready' }
	// `typing`: sent in a pause while a field is being typed in, not when it was left (see postEdit in media/chain.js).
	| { type: 'edit'; chain: Chain; typing?: boolean }
	| { type: 'openTable'; path: string }
	// The diagram as the text of an SVG file, to be saved where the user says.
	| { type: 'exportDiagram'; svg: string }
	// A relative file link in the description (see openRelativeLink in util.ts).
	| { type: 'openRelative'; target: string };

/**
 * Custom text editor for .tdchain files (chains of linked records).
 *
 * As in table/editorProvider.ts the file on disk stays plain TOML text (see
 * chain/toml.ts); this class keeps the webview and the VS Code text document
 * in sync. A chain names tables, columns and foreign keys of the workspace, so
 * the webview is also handed what there is to choose from and what is wrong
 * with the chain as it stands — both derived here (see buildDerivedState) and
 * derived again whenever a table of the workspace changes.
 */
export class ChainEditorProvider implements vscode.CustomTextEditorProvider, vscode.Disposable {
	public static readonly viewType = 'datenschmiede.chainEditor';

	public static register(context: vscode.ExtensionContext, index: WorkspaceIndex): vscode.Disposable {
		const provider = new ChainEditorProvider(context, index);
		const providerRegistration = vscode.window.registerCustomEditorProvider(ChainEditorProvider.viewType, provider, {
			webviewOptions: { retainContextWhenHidden: true },
			supportsMultipleEditorsPerDocument: false,
		});
		return vscode.Disposable.from(providerRegistration, provider);
	}

	/** Open chain webviews together with their document, so they can be refreshed when .td files change in the workspace. */
	private readonly panelDocuments = new Map<vscode.WebviewPanel, vscode.TextDocument>();
	private cachedEntries: TableEntry[] = [];
	private readonly indexSub: vscode.Disposable;

	constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly index: WorkspaceIndex,
	) {
		// The shared workspace index already reports changes debounced; a chain
		// reads nothing of the workspace but its tables.
		this.indexSub = index.onDidChange((kinds) => {
			if (kinds.has('td')) {
				void this.broadcastDerivedState();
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
		const strings = getChainWebviewStrings(vscode.env.language);

		webviewPanel.webview.options = {
			enableScripts: true,
			localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')],
		};
		webviewPanel.webview.html = this.getHtml(webviewPanel.webview);

		this.panelDocuments.set(webviewPanel, document);

		// What the form writes into the document must not come back as an
		// update: rebuilding the form would cost cursor and focus (see SelfEdits).
		const selfEdits = new SelfEdits(document);

		// The chain as of the last finished input — what a changed name is
		// compared with to tell a rename (see refs/detect.ts); changes from
		// outside move it along.
		let settled: Chain | null = null;
		/** The name projects refer to the chain by: its own, or the file's where it has none. */
		const referenceName = (chain: Chain) => chainNameOf(chain, vscode.workspace.asRelativePath(document.uri, false));

		const postState = () => {
			selfEdits.showsDocument();
			const state = this.readState(document);
			settled = 'chain' in state ? state.chain : null;
			if ('chain' in state) {
				void webviewPanel.webview.postMessage({ type: 'update', chain: state.chain, ...this.buildDerivedState(state.chain, document) });
			} else {
				void webviewPanel.webview.postMessage({ type: 'parseError', message: state.parseError });
			}
		};

		// The form shows what it wrote itself, but not what is derived from it
		// here: the problems and the diagram. That goes back on its own, WITHOUT
		// the chain — by the time it arrives the form may have moved on, and an
		// older chain would take typed characters back.
		const postDerivedState = () => {
			const state = this.readState(document);
			if ('chain' in state) {
				void webviewPanel.webview.postMessage({ type: 'derived', ...this.buildDerivedState(state.chain, document) });
			}
		};

		const changeDocSub = vscode.workspace.onDidChangeTextDocument((e) => {
			if (e.document.uri.toString() !== document.uri.toString()) {
				return;
			}
			if (selfEdits.isOwnChange()) {
				// A save arrives here as well: the dirty state changed, the text
				// did not, and nothing derived from it can differ.
				if (e.contentChanges.length > 0) {
					postDerivedState();
				}
				return;
			}
			postState();
		});

		webviewPanel.onDidDispose(() => {
			changeDocSub.dispose();
			this.panelDocuments.delete(webviewPanel);
		});

		webviewPanel.webview.onDidReceiveMessage(async (message: WebviewToExtensionMessage) => {
			switch (message.type) {
				case 'ready': {
					await this.refreshEntriesCache();
					const state = this.readState(document);
					settled = 'chain' in state ? state.chain : null;
					// Nothing to derive from a file that does not parse: the
					// webview then shows its error state instead of the form.
					const derived = 'chain' in state ? this.buildDerivedState(state.chain, document) : {};
					void webviewPanel.webview.postMessage({ type: 'init', strings, ...derived, ...state });
					break;
				}
				case 'edit': {
					await selfEdits.write(serializeChain(message.chain));
					if (!message.typing) {
						const state = this.readState(document);
						const now = 'chain' in state ? state.chain : null;
						const renames = settled && now ? detectChainRenames(referenceName(settled), referenceName(now)) : [];
						settled = now;
						offerReferenceUpdates(renames);
					}
					break;
				}
				case 'openTable': {
					await this.openTableFile(message.path);
					break;
				}
				case 'exportDiagram': {
					await saveDiagram(document, message.svg, '');
					break;
				}
				case 'openRelative': {
					await openRelativeLink(document.uri, message.target);
					break;
				}
			}
		});
	}

	/** Opens the `.td` file of a step's table (a box of the diagram tab, see media/chain.js). */
	private async openTableFile(relativePath: string): Promise<void> {
		let entry = this.cachedEntries.find((e) => e.relativePath === relativePath);
		if (!entry) {
			// The cache may be stale (e.g. the file was only just added) -> re-read once.
			entry = (await this.refreshEntriesCache()).find((e) => e.relativePath === relativePath);
		}
		if (!entry) {
			void vscode.window.showErrorMessage(vscode.l10n.t('"{0}" was not found.', relativePath));
			return;
		}
		// preview: false opens a tab of its own, so the chain editor it was
		// opened from stays (see openTableFile in project/editorProvider.ts).
		await vscode.commands.executeCommand('vscode.open', entry.uri, { preview: false });
	}

	/** Reads and parses the document; returns either the chain model or a localized error message. */
	private readState(document: vscode.TextDocument): { chain: Chain } | { parseError: string } {
		try {
			return { chain: parseChainText(document.getText()) };
		} catch (err) {
			return { parseError: formatParseError(err) };
		}
	}

	/**
	 * What is derived here for a chain webview: the tables a step can name, the
	 * problems of the chain as it stands, its diagram, and the name of its file
	 * (what it is called while it has no name of its own). Built in one place
	 * for every message that carries it — the webview tells a state it has
	 * already drawn from a new one by comparing them (see hostViewKey in
	 * media/chain.js).
	 */
	private buildDerivedState(chain: Chain, document: vscode.TextDocument) {
		const relativePath = vscode.workspace.asRelativePath(document.uri, false);
		return {
			tables: buildChainTableOptions(this.cachedEntries),
			problems: buildChainProblems(chain, this.cachedEntries, chainNameOf(chain, relativePath)),
			diagram: buildChainDiagram(chain, this.cachedEntries),
			fileName: chainFileName(relativePath),
		};
	}

	/** Pulls the tables of the current index snapshot into the cache everything derived is built from. */
	private async refreshEntriesCache(): Promise<TableEntry[]> {
		this.cachedEntries = (await this.index.snapshot()).tables;
		return this.cachedEntries;
	}

	/**
	 * Pushes what is derived to every open chain webview — after a `.td` file
	 * was created, deleted, renamed or changed. Debouncing is handled by the
	 * workspace index (see the constructor).
	 */
	private async broadcastDerivedState(): Promise<void> {
		await this.refreshEntriesCache();
		for (const [panel, document] of this.panelDocuments) {
			const state = this.readState(document);
			if ('chain' in state) {
				void panel.webview.postMessage({ type: 'derived', ...this.buildDerivedState(state.chain, document) });
			}
		}
	}

	/** The webview HTML shell: CSP with a per-load nonce, stylesheets and the unbundled scripts (see editorHtml). */
	private getHtml(webview: vscode.Webview): string {
		return editorHtml(webview, this.context.extensionUri, {
			title: 'Chain Editor',
			scripts: ['common.js', 'diagram.js', 'chain.js'],
		});
	}
}
