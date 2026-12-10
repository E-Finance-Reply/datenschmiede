import * as vscode from 'vscode';
import * as path from 'path';
import { LookupEntry } from '../lookup/repository';
import { Project, ProjectChain, ProjectTable, PythonLink, chainsOf } from './model';
import { chainTablePaths, chainsByName } from './chains';
import { buildProjectChainOptions, buildProjectChainProblems } from './chainsView';
import { buildProjectDiagram } from './diagram';
import { buildOutputFiles } from './outputFiles';
import { buildPickerTree } from './pickerTree';
import { getRunResult, onDidSaveRunResult } from './runResults';
import { parseProjectText, serializeProject } from './toml';
import { fileExists, openRelativeLink } from '../util';
import { encodeUtf8 } from '../encoding';
import { saveDiagram } from '../diagramExport';
import { SelfEdits, editorHtml, formatParseError, replaceDocumentText } from '../editorWebview';
import { getProjectWebviewStrings } from './webviewStrings';
import { TableEntry } from '../table/repository';
import { computeRequiredClosure } from '../table/references';
import { ResolvedPythonStatus, ensurePythonLinked, pickPythonInterpreter, resolveLinkedInterpreter } from './python';
import { GeneratorBase } from '../generator/base';
import { WorkspaceIndex } from '../workspaceIndex';
import { FileGeneratorEntry } from '../filegen/repository';
import { ChainEntry } from '../chain/repository';
import { serializeChain } from '../chain/toml';
import { tableLabel, toFileGeneratorOptions, toGeneratorList } from '../workspace/items';

type WebviewToExtensionMessage =
	| { type: 'ready' }
	// `selectChain`: the edit ticked this chain on the chains tab — the tables it needs come along (see withChainTables).
	| { type: 'edit'; project: Project; selectChain?: string }
	| { type: 'openChain'; path: string }
	| { type: 'newChain' }
	// Chains that are still written into the project move into files of their own (see moveInlineChains).
	| { type: 'moveInlineChains' }
	| { type: 'changePython' }
	| { type: 'openTable'; path: string }
	// The ER diagram as the text of an SVG file, to be saved where the user says.
	| { type: 'exportDiagram'; svg: string }
	// A relative file link in the description (see openRelativeLink in util.ts).
	| { type: 'openRelative'; target: string }
	| { type: 'toggleTable'; path: string; checked: boolean }
	| { type: 'selectTables'; paths: string[] }
	| { type: 'deselectTables'; paths: string[] }
	| { type: 'runGeneration' }
	| { type: 'pickOutputFolder' }
	| { type: 'pickRequirementsFile' }
	| { type: 'columnWidths'; columnWidths: Record<string, number> };

/** Key of the per-machine column widths of the tables tab's picker tree (see table/editorProvider.ts for the table editor counterpart). */
const COLUMN_WIDTHS_STATE_KEY = 'datenschmiede.projectColumnWidths';

/** An icon pair (light/dark theme) as webview URIs — see buildTableIcons. */
interface IconPair {
	dark: string;
	light: string;
}

/** Icons for the tables tab's picker tree: the same SVGs as the file icon in the explorer (icons/), chosen per row state. */
interface ProjectTreeIcons {
	normal: IconPair;
	required: IconPair;
	invalid: IconPair;
	namespace: IconPair;
}

/** Resolves the icon files (icons/) into webview URIs once per webview panel (see getHtml for the same pattern with media/). */
function buildTableIcons(webview: vscode.Webview, extensionUri: vscode.Uri): ProjectTreeIcons {
	const iconUri = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'icons', name)).toString();
	return {
		normal: { dark: iconUri('td-dark.svg'), light: iconUri('td-light.svg') },
		required: { dark: iconUri('td-required-dark.svg'), light: iconUri('td-required-light.svg') },
		invalid: { dark: iconUri('td-invalid-dark.svg'), light: iconUri('td-invalid-light.svg') },
		namespace: { dark: iconUri('schema-dark.svg'), light: iconUri('schema-light.svg') },
	};
}

/**
 * Custom text editor for .tdproject files.
 *
 * As in table/editorProvider.ts the file on disk stays plain TOML text (see
 * project/toml.ts); this class keeps the webview and the VS Code text document
 * in sync. The tables tab hosts the complete table picker (see
 * ProjectPickerNode/buildPickerTree) directly in the webview — unlike before,
 * no separate view in the explorer sidebar is needed.
 */
export class ProjectEditorProvider implements vscode.CustomTextEditorProvider, vscode.Disposable {
	public static readonly viewType = 'datenschmiede.projectEditor';

	public static register(context: vscode.ExtensionContext, index: WorkspaceIndex): vscode.Disposable {
		const provider = new ProjectEditorProvider(context, index);
		const providerRegistration = vscode.window.registerCustomEditorProvider(ProjectEditorProvider.viewType, provider, {
			webviewOptions: { retainContextWhenHidden: true },
			supportsMultipleEditorsPerDocument: false,
		});
		return vscode.Disposable.from(providerRegistration, provider);
	}

	/** Open project webviews together with their document, so they can be refreshed when .td files change in the workspace (tables tab). */
	private readonly panelDocuments = new Map<vscode.WebviewPanel, vscode.TextDocument>();
	private cachedEntries: TableEntry[] = [];
	/** Most recently determined generator list (built-in + `.tdgen` files), used by computeRequiredClosure. */
	private cachedGenerators: GeneratorBase[] = [];
	private cachedLookups: LookupEntry[] = [];
	/** Most recent `.filegen` files — they declare the extension a `format = "custom:…"` table writes. */
	private cachedFileGenerators: FileGeneratorEntry[] = [];
	/** Most recent `.tdchain` files — what the chains tab offers, and what the chains a project selects are read against. */
	private cachedChains: ChainEntry[] = [];
	private readonly indexSub: vscode.Disposable;
	private readonly runResultSub: vscode.Disposable;
	/**
	 * Resolved interpreter status per linked interpreter (`path|id`): postState
	 * runs on every keystroke in the project (onDidChangeTextDocument) — the
	 * resolution via the Python extension API should not be repeated each time.
	 * Opening a project ('ready') resolves fresh and refreshes the cache.
	 */
	private readonly pythonStatusCache = new Map<string, ResolvedPythonStatus>();

	constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly index: WorkspaceIndex,
	) {
		// The shared workspace index already reports changes debounced; the
		// relevant kinds are .td (the tables themselves), .tdgen (automatic
		// table inclusion also accounts for generator references, see
		// computeRequiredClosure) and .tdchain (the chains a project selects).
		this.indexSub = index.onDidChange((kinds) => {
			if (kinds.has('td') || kinds.has('tdgen') || kinds.has('tdchain')) {
				void this.broadcastPickerTree();
			}
		});
		// After every generator run the diagrams show that run's real record
		// counts (see runResults.ts) — refresh the display.
		this.runResultSub = onDidSaveRunResult(() => {
			void this.broadcastPickerTree();
		});
	}

	public dispose(): void {
		this.indexSub.dispose();
		this.runResultSub.dispose();
	}

	/** Resolves the linked interpreter — from the cache, unless `fresh` forces a re-resolution. */
	private async resolvePythonStatus(link: PythonLink, fresh: boolean): Promise<ResolvedPythonStatus> {
		const key = `${link.path}|${link.id ?? ''}`;
		const cached = this.pythonStatusCache.get(key);
		if (cached && !fresh) {
			return cached;
		}
		const status = await resolveLinkedInterpreter(link);
		this.pythonStatusCache.set(key, status);
		return status;
	}

	public async resolveCustomTextEditor(
		document: vscode.TextDocument,
		webviewPanel: vscode.WebviewPanel,
		_token: vscode.CancellationToken,
	): Promise<void> {
		const strings = getProjectWebviewStrings(vscode.env.language);

		webviewPanel.webview.options = {
			enableScripts: true,
			localResourceRoots: [
				vscode.Uri.joinPath(this.context.extensionUri, 'media'),
				vscode.Uri.joinPath(this.context.extensionUri, 'icons'),
			],
		};
		webviewPanel.webview.html = this.getHtml(webviewPanel.webview);
		const icons = buildTableIcons(webviewPanel.webview, this.context.extensionUri);

		this.panelDocuments.set(webviewPanel, document);

		// What the form writes into the document must not come back as an
		// update: rebuilding the form would cost cursor and focus (see
		// SelfEdits). Changes the extension host makes itself — a table ticked, an
		// interpreter linked, a folder picked — are not the form's and do go out.
		const selfEdits = new SelfEdits(document);

		const postState = async () => {
			selfEdits.showsDocument();
			const state = this.readState(document);
			if ('project' in state) {
				const derived = this.buildDerivedState(state.project, document);
				const pythonStatus = state.project.python ? await this.resolvePythonStatus(state.project.python, false) : null;
				void webviewPanel.webview.postMessage({ type: 'update', project: state.project, ...derived, pythonStatus });
			} else {
				void webviewPanel.webview.postMessage({ type: 'parseError', message: state.parseError });
			}
		};

		// The form shows what it wrote itself, but not what is derived from it
		// here: the file list and the diagram carry the record counts and multiply
		// them along the foreign keys. That goes back on its own, WITHOUT the
		// project — by the time it arrives the form may have moved on, and an
		// older project would take typed characters back. For the same reason
		// the webview fills no input from this message (see recordsOf in
		// media/project.js).
		const postDerivedState = () => {
			const state = this.readState(document);
			if ('project' in state) {
				void webviewPanel.webview.postMessage({ type: 'pickerTree', ...this.buildDerivedState(state.project, document) });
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
			void postState();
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
					// Nothing to derive from a file that does not parse: the
					// webview then shows its error state instead of the form.
					const derived = 'project' in state ? this.buildDerivedState(state.project, document) : {};
					const pythonStatus =
						'project' in state && state.project.python ? await this.resolvePythonStatus(state.project.python, true) : null;
					const columnWidths = this.context.globalState.get<Record<string, number>>(COLUMN_WIDTHS_STATE_KEY, {});
					void webviewPanel.webview.postMessage({ type: 'init', strings, ...derived, pythonStatus, icons, columnWidths, ...state });
					if ('project' in state) {
						void this.maybePromptForPython(document, state.project);
						// Not behind the question above: that one may stay unanswered.
						void this.maybeOfferChainMove(document);
					}
					break;
				}
				case 'edit': {
					const widened =
						typeof message.selectChain === 'string' ? this.withChainTables(message.project, message.selectChain) : null;
					if (widened) {
						// Tables came along that the form does not know of yet: written
						// as a change of the extension host's, it goes back to the form
						// as the document now stands.
						await replaceDocumentText(document, serializeProject(widened));
					} else {
						await selfEdits.write(serializeProject(message.project));
					}
					break;
				}
				case 'openChain': {
					await this.openChainFile(message.path);
					break;
				}
				case 'newChain': {
					// Without a target folder: the command offers the folders that
					// hold chains already (see createNewFile in newFile.ts).
					await vscode.commands.executeCommand('datenschmiede.newChain');
					break;
				}
				case 'moveInlineChains': {
					await this.moveInlineChains(document);
					break;
				}
				case 'changePython': {
					const link = await pickPythonInterpreter();
					if (!link) {
						break;
					}
					const current = this.readState(document);
					if (!('project' in current)) {
						break;
					}
					// Triggers an updated display through the regular
					// onDidChangeTextDocument -> postState() path (including a freshly
					// resolved pythonStatus) — no dedicated reply message needed.
					await replaceDocumentText(document, serializeProject({ ...current.project, python: link }));
					break;
				}
				case 'openTable': {
					await this.openTableFile(message.path);
					break;
				}
				case 'exportDiagram': {
					await saveDiagram(document, message.svg, '-er');
					break;
				}
				case 'openRelative': {
					await openRelativeLink(document.uri, message.target);
					break;
				}
				case 'toggleTable': {
					const applied = await this.setTableChecked(document, message.path, message.checked);
					if (!applied) {
						// Deselection refused (the table is still needed via an FK): the
						// webview's checkbox has already flipped visually — resend the
						// tree so it snaps back to the real state.
						const state = this.readState(document);
						if ('project' in state) {
							void webviewPanel.webview.postMessage({
								type: 'pickerTree',
								pickerTree: buildPickerTree(state.project, this.cachedEntries, this.cachedGenerators),
							});
						}
					}
					break;
				}
				case 'runGeneration': {
					// The run itself lives in the command (see project/run.ts) — the
					// same one the run button in the editor title bar triggers.
					await vscode.commands.executeCommand('datenschmiede.runGeneration', document.uri);
					break;
				}
				case 'pickOutputFolder': {
					// Folder picker for the output folder; the result is inserted into
					// the tag field as constant text (variables can still be added
					// afterwards).
					const projectDir = vscode.Uri.joinPath(document.uri, '..');
					const picked = await vscode.window.showOpenDialog({
						canSelectFiles: false,
						canSelectFolders: true,
						canSelectMany: false,
						defaultUri: projectDir,
						title: vscode.l10n.t('Select Output Folder'),
						openLabel: vscode.l10n.t('Select'),
					});
					if (!picked || picked.length === 0) {
						break;
					}
					const current = this.readState(document);
					if (!('project' in current)) {
						break;
					}
					// Store paths inside the project folder relatively (portable, with
					// forward slashes), anything else absolutely.
					const relative = path.relative(projectDir.fsPath, picked[0].fsPath);
					const outputPath =
						relative && !relative.startsWith('..') && !path.isAbsolute(relative)
							? relative.replace(/\\/g, '/')
							: picked[0].fsPath;
					// Triggers an updated display through the regular
					// onDidChangeTextDocument -> postState() path (as changePython does).
					await replaceDocumentText(document, serializeProject({ ...current.project, outputPath }));
					break;
				}
				case 'pickRequirementsFile': {
					// File picker for the requirements.txt; stored relative to the
					// project folder where possible, so the project stays portable.
					const projectDir = vscode.Uri.joinPath(document.uri, '..');
					const picked = await vscode.window.showOpenDialog({
						canSelectFiles: true,
						canSelectFolders: false,
						canSelectMany: false,
						defaultUri: projectDir,
						filters: { 'requirements.txt': ['txt'], 'All files': ['*'] },
						title: vscode.l10n.t('Select Requirements File'),
						openLabel: vscode.l10n.t('Select'),
					});
					if (!picked || picked.length === 0) {
						break;
					}
					const current = this.readState(document);
					if (!('project' in current)) {
						break;
					}
					const relative = path.relative(projectDir.fsPath, picked[0].fsPath);
					const requirements =
						relative && !relative.startsWith('..') && !path.isAbsolute(relative)
							? relative.replace(/\\/g, '/')
							: picked[0].fsPath;
					await replaceDocumentText(document, serializeProject({ ...current.project, requirements }));
					break;
				}
				case 'selectTables': {
					// "Select all" in a namespace node's context menu (see
					// showGroupContextMenu in media/project.js).
					await this.addTables(document, message.paths);
					break;
				}
				case 'deselectTables': {
					// "Deselect all" in a namespace node's context menu.
					await this.removeTables(document, message.paths);
					break;
				}
				case 'columnWidths': {
					// Remembered per machine across all projects (a personal display
					// preference), analogous to table/editorProvider.ts.
					await this.context.globalState.update(COLUMN_WIDTHS_STATE_KEY, message.columnWidths);
					break;
				}
			}
		});
	}

	/** Opens a table's `.td` file (button on the tables tab, see media/project.js). */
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
		// preview: false opens a tab of its own. Without it the table would land
		// in the group's preview slot and replace the project editor it was
		// opened from - which is exactly the editor one wants to go back to.
		await vscode.commands.executeCommand('vscode.open', entry.uri, { preview: false });
	}

	/** Opens a chain's `.tdchain` file in the chain editor (button on the chains tab, see media/project.js). */
	private async openChainFile(relativePath: string): Promise<void> {
		let entry = this.cachedChains.find((e) => e.relativePath === relativePath);
		if (!entry) {
			await this.refreshEntriesCache();
			entry = this.cachedChains.find((e) => e.relativePath === relativePath);
		}
		if (!entry) {
			void vscode.window.showErrorMessage(vscode.l10n.t('"{0}" was not found.', relativePath));
			return;
		}
		// A tab of its own, so the project editor stays (see openTableFile).
		await vscode.commands.executeCommand('vscode.open', entry.uri, { preview: false });
	}

	/**
	 * The project with the tables a chain needs: selecting a chain on the chains
	 * tab pulls in the tables of its steps (and, as with a table ticked on the
	 * tables tab, everything those reference) — a chain whose tables the project
	 * does not list could not be created.
	 *
	 * @returns The widened project, or `null` when it lists all of them already.
	 */
	private withChainTables(project: Project, chainName: string): Project | null {
		const chain = chainsByName(this.cachedChains).get(chainName.trim())?.chain;
		if (!chain) {
			return null;
		}
		const tables = this.tablesWith(project, chainTablePaths(chain, this.cachedEntries));
		return tables.length === project.tables.length ? null : { ...project, tables };
	}

	/**
	 * Offers, once per opening, to move the chains that are still written into
	 * the project into files of their own — where chains live since they have
	 * an editor (see ProjectChain.steps).
	 */
	private async maybeOfferChainMove(document: vscode.TextDocument): Promise<void> {
		const state = this.readState(document);
		if (!('project' in state)) {
			return;
		}
		const inline = chainsOf(state.project).filter((chain) => Array.isArray(chain.steps)).length;
		if (inline === 0) {
			return;
		}
		const move = vscode.l10n.t('Move');
		const choice = await vscode.window.showInformationMessage(
			inline === 1
				? vscode.l10n.t('A chain of this project is still written into the project file. Chains are files of their own now (.tdchain) — move it into one?')
				: vscode.l10n.t('{0} chains of this project are still written into the project file. Chains are files of their own now (.tdchain) — move them?', inline),
			move,
		);
		if (choice === move) {
			await this.moveInlineChains(document);
		}
	}

	/**
	 * Moves every chain that is still written into the project into a
	 * `.tdchain` file next to it and makes the project select it by name. The
	 * chain keeps its name; one without gets the name of its new file, and one
	 * whose name another chain file carries already gets a number appended, so
	 * that the project means the chain it had.
	 */
	private async moveInlineChains(document: vscode.TextDocument): Promise<void> {
		const state = this.readState(document);
		if (!('project' in state)) {
			return;
		}
		const project = state.project;
		await this.refreshEntriesCache();
		const taken = new Set(this.cachedChains.filter((entry) => entry.chain).map((entry) => entry.name));
		const folder = vscode.Uri.joinPath(document.uri, '..');
		const written: string[] = [];
		const chains: ProjectChain[] = [];
		try {
			for (const [index, selected] of chainsOf(project).entries()) {
				if (!Array.isArray(selected.steps)) {
					chains.push(selected);
					continue;
				}
				const wanted = selected.name.trim() || vscode.l10n.t('Chain {0}', index + 1);
				let name = wanted;
				for (let n = 2; taken.has(name); n++) {
					name = `${wanted} ${n}`;
				}
				taken.add(name);
				// What a file name cannot hold becomes a dash; the name itself stays in the file.
				const base = name.replace(/[\\/:*?"<>|]+/g, '-').replace(/[. ]+$/, '') || `chain-${index + 1}`;
				let uri = vscode.Uri.joinPath(folder, `${base}.tdchain`);
				for (let n = 2; await fileExists(uri); n++) {
					uri = vscode.Uri.joinPath(folder, `${base}-${n}.tdchain`);
				}
				await vscode.workspace.fs.writeFile(uri, encodeUtf8(serializeChain({ name, description: '', steps: selected.steps })));
				written.push(vscode.workspace.asRelativePath(uri, false));
				chains.push({ name, records: selected.records });
			}
		} catch (err) {
			void vscode.window.showErrorMessage(
				vscode.l10n.t('The chains could not be moved: {0}', err instanceof Error ? err.message : String(err)),
			);
			return;
		}
		if (written.length === 0) {
			return;
		}
		await replaceDocumentText(document, serializeProject({ ...project, chains }));
		void vscode.window.showInformationMessage(
			vscode.l10n.t('Moved into files of their own: {0}. The project now selects them by name — save it to keep that.', written.join(', ')),
		);
	}

	/**
	 * Sets whether a table is part of the project (per-row checkbox on the
	 * tables tab, see media/project.js). Checking it automatically pulls in
	 * every table referenced (recursively) through foreign keys; unchecking is
	 * refused as long as another selected table still needs it — the same rule
	 * that shows an automatically included table as locked in the first place
	 * (see buildPickerTree).
	 *
	 * @returns `false` exactly when unchecking was refused — the caller then
	 * resends the unchanged tree to the webview so the already-flipped checkbox
	 * snaps back.
	 */
	private async setTableChecked(document: vscode.TextDocument, relativePath: string, checked: boolean): Promise<boolean> {
		const state = this.readState(document);
		if (!('project' in state)) {
			return true;
		}
		const project = state.project;

		if (checked) {
			await this.addTables(document, [relativePath]);
			return true;
		}

		const remaining = project.tables.filter((t) => t.path !== relativePath);
		const others = new Set(remaining.map((t) => t.path));
		if (computeRequiredClosure(others, this.cachedEntries, this.cachedGenerators).has(relativePath)) {
			const entry = this.cachedEntries.find((e) => e.relativePath === relativePath);
			const label = entry?.table ? tableLabel(entry.table, entry.relativePath) : relativePath;
			void vscode.window.showWarningMessage(
				vscode.l10n.t('"{0}" is required by another selected table’s foreign key and cannot be removed.', label),
			);
			return false;
		}

		await replaceDocumentText(document, serializeProject({ ...project, tables: remaining }));
		return true;
	}

	/**
	 * Adds one or more tables to the project — the shared basis for checking a
	 * single checkbox (setTableChecked) and for "Select all" in a namespace
	 * node's context menu. As with a single check, every table referenced
	 * (recursively) through foreign keys is pulled in automatically.
	 */
	private async addTables(document: vscode.TextDocument, relativePaths: string[]): Promise<void> {
		const state = this.readState(document);
		if (!('project' in state)) {
			return;
		}
		const project = state.project;

		const newText = serializeProject({ ...project, tables: this.tablesWith(project, relativePaths) });
		if (newText === document.getText()) {
			return;
		}
		await replaceDocumentText(document, newText);
	}

	/**
	 * The tables of a project with some more added: those of `relativePaths`
	 * the workspace knows, and every table they reference (recursively) through
	 * foreign keys — sorted by path, each keeping the record count it has.
	 */
	private tablesWith(project: Project, relativePaths: string[]): ProjectTable[] {
		const knownPaths = new Set(this.cachedEntries.filter((e) => e.table).map((e) => e.relativePath));
		const nextExplicit = new Set(project.tables.map((t) => t.path));
		for (const path of relativePaths) {
			if (knownPaths.has(path)) {
				nextExplicit.add(path);
			}
		}
		const required = computeRequiredClosure(nextExplicit, this.cachedEntries, this.cachedGenerators);
		const allPaths = new Set([...nextExplicit, ...required]);
		const existingRecords = new Map(project.tables.map((t) => [t.path, t.records] as const));
		return [...allPaths].sort().map((path) => {
			const records = existingRecords.get(path);
			return records !== undefined ? { path, records } : { path };
		});
	}

	/**
	 * Removes several tables from the project at once ("Deselect all" in a
	 * namespace node's context menu) — the counterpart to addTables. The removed
	 * tables may freely reference each other; only those still needed by a
	 * *remaining* table via its FK chain stay silently selected (the same rule
	 * that refuses deselection of a single checkbox, see setTableChecked).
	 */
	private async removeTables(document: vscode.TextDocument, relativePaths: string[]): Promise<void> {
		const state = this.readState(document);
		if (!('project' in state)) {
			return;
		}
		const project = state.project;
		const toRemove = new Set(relativePaths);

		let keep = project.tables.filter((t) => !toRemove.has(t.path));
		// Fixed point: every table kept back may in turn need further tables
		// slated for removal via its own FK chain.
		for (;;) {
			const keepPaths = new Set(keep.map((t) => t.path));
			const required = computeRequiredClosure(keepPaths, this.cachedEntries, this.cachedGenerators);
			const addBack = project.tables.filter((t) => !keepPaths.has(t.path) && required.has(t.path));
			if (addBack.length === 0) {
				break;
			}
			keep = [...keep, ...addBack];
		}
		// Same ordering as addTables (sorted by path), so keeping individual
		// tables back does not reorder the TOML.
		keep.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

		const newText = serializeProject({ ...project, tables: keep });
		if (newText === document.getText()) {
			return;
		}
		await replaceDocumentText(document, newText);
	}

	/** Asks for a Python interpreter if the project has none linked yet (see project/python.ts#ensurePythonLinked). */
	private async maybePromptForPython(document: vscode.TextDocument, project: Project): Promise<void> {
		await ensurePythonLinked(project.python, async (link) => {
			const current = this.readState(document);
			if (!('project' in current)) {
				return;
			}
			await replaceDocumentText(document, serializeProject({ ...current.project, python: link }));
		});
	}

	/** Reads and parses the document; returns either the project model or a localized error message. */
	private readState(document: vscode.TextDocument): { project: Project } | { parseError: string } {
		try {
			return { project: parseProjectText(document.getText()) };
		} catch (err) {
			return { parseError: formatParseError(err) };
		}
	}

	/**
	 * What is derived here for a project webview: the tree of the tables tab,
	 * the file list of the overview, the diagram, and for the chains tab the
	 * chains to choose from with the problems of the selected ones — with the
	 * time of the last run. Built in one place for every message that carries it — the webview
	 * tells a state it has already drawn from a new one by comparing them (see
	 * hostViewKey in media/project.js), which only works if the same document
	 * and the same workspace always give the same payload.
	 */
	private buildDerivedState(project: Project, document: vscode.TextDocument) {
		const pickerTree = buildPickerTree(project, this.cachedEntries, this.cachedGenerators);
		const lastRun = getRunResult(this.context, document.uri);
		const outputFiles = buildOutputFiles(
			project,
			this.cachedEntries,
			this.cachedLookups,
			lastRun,
			toFileGeneratorOptions(this.cachedFileGenerators),
			this.cachedChains,
		);
		const diagram = buildProjectDiagram(project, this.cachedEntries, outputFiles, lastRun);
		return {
			pickerTree,
			outputFiles,
			diagram,
			// The chains tab: the chains of the workspace, and what is wrong
			// with the ones the project selects — checked here, so the form
			// holds no copy of the rules (see project/chainsView.ts).
			chainOptions: buildProjectChainOptions(this.cachedChains),
			chainProblems: buildProjectChainProblems(project, this.cachedChains, this.cachedEntries),
			lastRunAt: lastRun?.finishedAt,
			// What the last run generated from — the form offers to take both over,
			// which repeats exactly that run.
			lastRunSeed: lastRun?.seed,
			lastRunReferenceDate: lastRun?.referenceDate,
		};
	}

	/** Pulls the current index snapshot into the caches the tables tab and the overview are built from. */
	private async refreshEntriesCache(): Promise<TableEntry[]> {
		const snapshot = await this.index.snapshot();
		this.cachedEntries = snapshot.tables;
		this.cachedGenerators = toGeneratorList(snapshot.generators, snapshot.fileGenerators);
		this.cachedLookups = snapshot.lookups;
		this.cachedFileGenerators = snapshot.fileGenerators;
		this.cachedChains = snapshot.chains;
		return this.cachedEntries;
	}

	/**
	 * Pushes the recomputed picker tree to every open project webview (e.g.
	 * after a `.td` file was created, deleted or renamed, its FK columns
	 * changed, or a chain was edited) — the selection itself (which paths belong to the project) does
	 * not change, only its presentation. Debouncing is handled by the workspace
	 * index (see the constructor).
	 */
	private async broadcastPickerTree(): Promise<void> {
		await this.refreshEntriesCache();
		for (const [panel, document] of this.panelDocuments) {
			const state = this.readState(document);
			if ('project' in state) {
				void panel.webview.postMessage({ type: 'pickerTree', ...this.buildDerivedState(state.project, document) });
			}
		}
	}

	/**
	 * The webview HTML shell: CSP with a per-load nonce, stylesheets and the
	 * unbundled scripts (see editorHtml) — with images allowed, for the icons of
	 * the tables tab.
	 */
	private getHtml(webview: vscode.Webview): string {
		return editorHtml(webview, this.context.extensionUri, {
			title: 'Project Editor',
			scripts: ['common.js', 'diagram.js', 'project.js'],
			images: true,
		});
	}
}
