import * as vscode from 'vscode';
import * as path from 'path';
import { toUri } from '../sidebar/commands';
import { WorkspaceIndex } from '../workspaceIndex';
import { Rename, RenameProblem, checkRename, newTableLabel, planRename } from './rename';
import { RefSymbol } from './sites';
import { Usage, findUsages, projectsListing } from './usages';
import { IndexedWorkspace, applyRenamePlan, indexedWorkspace, skippedList } from './workspace';

/**
 * The commands around names: "Rename…" (with every reference following),
 * "Show Usages" and "Delete…" (which says what still uses the file).
 *
 * All three start from a file — the entry of the sidebar they were called on,
 * the file clicked in the explorer, or the editor in front — and, where a file
 * defines more than one thing (a table and its columns, a list and its
 * columns), ask which one is meant.
 */

/** File kinds that define something with a name. */
type FileKind = 'td' | 'tdset' | 'lkp' | 'tdgen' | 'filegen' | 'tdproject';

function kindOf(uri: vscode.Uri): FileKind | undefined {
	const match = /\.(tdproject|tdset|td|lkp|tdgen|filegen)$/i.exec(uri.path);
	return match ? (match[1].toLowerCase() as FileKind) : undefined;
}

/** The file a command is about: the one it was started on, else the editor in front. */
function targetFile(argument: unknown): vscode.Uri | undefined {
	const given = toUri(argument);
	if (given) {
		return given;
	}
	const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
	if (input instanceof vscode.TabInputCustom || input instanceof vscode.TabInputText || input instanceof vscode.TabInputNotebook) {
		return input.uri;
	}
	return undefined;
}

/** Something a file defines, as a choice. */
interface Definition {
	symbol: RefSymbol;
	/** The name the user knows it by. */
	name: string;
	/** What it is, in words. */
	kind: string;
}

/** What a file defines: itself first, then its columns. */
function definitionsOf(uri: vscode.Uri, workspace: IndexedWorkspace): Definition[] {
	const key = uri.toString();
	const { snapshot } = workspace;
	switch (kindOf(uri)) {
		case 'td': {
			const entry = snapshot.tables.find((item) => item.uri.toString() === key);
			if (!entry?.table) {
				return [];
			}
			return [
				{ symbol: { kind: 'table', label: entry.label }, name: entry.label, kind: vscode.l10n.t('Table') },
				...entry.table.columns
					.map((column) => column.name.trim())
					.filter((name) => name !== '')
					.map((name): Definition => ({ symbol: { kind: 'column', table: entry.label, column: name }, name, kind: vscode.l10n.t('Column') })),
			];
		}
		case 'tdset': {
			// Named like a table and renamed as one; its columns are those of its result.
			const entry = snapshot.sets.find((item) => item.uri.toString() === key);
			if (!entry?.set || !entry.label) {
				return [];
			}
			return [
				{ symbol: { kind: 'table', label: entry.label }, name: entry.label, kind: vscode.l10n.t('Set operation') },
				...entry.set.columns
					.map((column) => column.trim())
					.filter((name) => name !== '')
					.map((name): Definition => ({ symbol: { kind: 'column', table: entry.label, column: name }, name, kind: vscode.l10n.t('Column') })),
			];
		}
		case 'lkp': {
			const entry = snapshot.lookups.find((item) => item.uri.toString() === key);
			if (!entry?.lookup) {
				return [];
			}
			return [
				{ symbol: { kind: 'lookup', name: entry.name }, name: entry.name, kind: vscode.l10n.t('Lookup list') },
				...entry.lookup.columns
					.map((column) => column.trim())
					.filter((name) => name !== '')
					.map((name): Definition => ({ symbol: { kind: 'lookupColumn', lookup: entry.name, column: name }, name, kind: vscode.l10n.t('Column') })),
			];
		}
		case 'tdgen': {
			const name = snapshot.generators.find((item) => item.uri.toString() === key)?.file?.name.trim();
			return name ? [{ symbol: { kind: 'generator', name }, name, kind: vscode.l10n.t('Generator') }] : [];
		}
		case 'filegen': {
			const name = snapshot.fileGenerators.find((item) => item.uri.toString() === key)?.file?.name.trim();
			return name ? [{ symbol: { kind: 'fileGenerator', name }, name, kind: vscode.l10n.t('File generator') }] : [];
		}
		default:
			return [];
	}
}

/** Asks which of a file's definitions is meant; the only one is taken without asking. */
async function pickDefinition(definitions: Definition[], title: string): Promise<Definition | undefined> {
	if (definitions.length <= 1) {
		return definitions[0];
	}
	const picked = await vscode.window.showQuickPick(
		definitions.map((definition) => ({ label: definition.name, description: definition.kind, definition })),
		{ title, placeHolder: vscode.l10n.t('The table or list itself, or one of its columns?') },
	);
	return picked?.definition;
}

/** Says why there is nothing to do for a file. */
function nothingDefined(uri: vscode.Uri | undefined): void {
	void vscode.window.showInformationMessage(
		uri && kindOf(uri)
			? vscode.l10n.t('"{0}" defines nothing with a name: it is empty or cannot be read.', path.posix.basename(uri.path))
			: vscode.l10n.t('Select a table, a set operation, a lookup list or a generator first — in the Datenschmiede sidebar, in the Explorer, or by opening it.'),
	);
}

/** The rename of a definition to what was typed. A table's name is typed with its schema: everything up to the last dot. */
function renameTo(symbol: RefSymbol, typed: string): Rename {
	const text = typed.trim();
	switch (symbol.kind) {
		case 'table': {
			const cut = text.lastIndexOf('.');
			return { kind: 'table', from: symbol.label, schema: cut < 0 ? '' : text.slice(0, cut), name: cut < 0 ? text : text.slice(cut + 1) };
		}
		case 'column':
			return { kind: 'column', table: symbol.table, from: symbol.column, to: text };
		case 'lookup':
			return { kind: 'lookup', from: symbol.name, to: text };
		case 'lookupColumn':
			return { kind: 'lookupColumn', lookup: symbol.lookup, from: symbol.column, to: text };
		case 'generator':
			return { kind: 'generator', from: symbol.name, to: text };
		case 'fileGenerator':
			return { kind: 'fileGenerator', from: symbol.name, to: text };
	}
}

function problemText(problem: RenameProblem, name: string): string {
	switch (problem) {
		case 'empty':
			return vscode.l10n.t('The name must not be empty.');
		case 'taken':
			return vscode.l10n.t('"{0}" already exists.', name);
		case 'reserved':
			return vscode.l10n.t('A value column cannot be called "weight": that is the list\'s own last column.');
		case 'invalid':
			return vscode.l10n.t('A column name must not contain { or }.');
		case 'unchanged':
			return vscode.l10n.t('That is its name already.');
	}
}

/** "Rename…": renames what a file defines and follows the name into every reference. */
async function renameCommand(index: WorkspaceIndex, argument: unknown): Promise<void> {
	const uri = targetFile(argument);
	const workspace = await indexedWorkspace(index);
	const definition = uri ? await pickDefinition(definitionsOf(uri, workspace), vscode.l10n.t('Rename')) : undefined;
	if (!uri || !definition) {
		if (!uri || definitionsOf(uri, workspace).length === 0) {
			nothingDefined(uri);
		}
		return;
	}
	const { symbol } = definition;

	// A name two files define is not one thing: which of them the references
	// mean cannot be told, so neither can be renamed for them.
	const occurrences =
		symbol.kind === 'table'
			? workspace.names.tables.filter((name) => name === symbol.label).length
			: symbol.kind === 'lookup'
				? workspace.names.lookups.filter((name) => name === symbol.name).length
				: symbol.kind === 'generator'
					? workspace.names.generators.filter((name) => name === symbol.name).length
					: symbol.kind === 'fileGenerator'
						? workspace.names.fileGenerators.filter((name) => name === symbol.name).length
						: 1;
	if (occurrences > 1) {
		void vscode.window.showWarningMessage(vscode.l10n.t('"{0}" is defined by {1} files. Give them different names first (see the Problems view).', definition.name, occurrences));
		return;
	}
	// The name of a generator lives in its notebook; changing the file under an open notebook would fight it.
	if ((symbol.kind === 'generator' || symbol.kind === 'fileGenerator') && vscode.workspace.notebookDocuments.some((notebook) => notebook.uri.toString() === uri.toString())) {
		void vscode.window.showInformationMessage(
			vscode.l10n.t('"{0}" is open as a notebook: change the heading of its first cell and save. The references are then offered to be updated.', definition.name),
		);
		return;
	}

	const typed = await vscode.window.showInputBox({
		title: vscode.l10n.t('Rename {0} "{1}"', definition.kind, definition.name),
		prompt: symbol.kind === 'table' ? vscode.l10n.t('New name, with its schema in front: schema.name') : vscode.l10n.t('New name'),
		value: definition.name,
		validateInput: (value) => {
			const problem = checkRename(renameTo(symbol, value), workspace.names);
			if (!problem) {
				return undefined;
			}
			const text = problemText(problem, value.trim());
			return problem === 'unchanged' ? { message: text, severity: vscode.InputBoxValidationSeverity.Info } : text;
		},
	});
	if (typed === undefined) {
		return;
	}
	const rename = renameTo(symbol, typed);
	if (checkRename(rename, workspace.names) !== null) {
		return;
	}

	// The name may have been typed for a while: plan from what is there now.
	const current = await indexedWorkspace(index);
	const plan = planRename(current.workspace, rename, true);
	const to = rename.kind === 'table' ? newTableLabel(rename) : rename.to;
	if (plan.edits.length === 0) {
		void vscode.window.showWarningMessage(
			plan.skipped.length > 0
				? vscode.l10n.t('"{0}" was not renamed: its file is hand-written or cannot be read ({1}).', definition.name, skippedList(plan))
				: vscode.l10n.t('"{0}" was not found any more.', definition.name),
		);
		return;
	}
	if (!(await applyRenamePlan(plan, current))) {
		void vscode.window.showErrorMessage(vscode.l10n.t('"{0}" could not be renamed. Nothing was changed.', definition.name));
		return;
	}
	const places = plan.edits.reduce((sum, edit) => sum + edit.sites, 0);
	if (plan.skipped.length > 0) {
		void vscode.window.showWarningMessage(
			vscode.l10n.t('"{0}" is now "{1}" ({2} places in {3} files). Not updated, because they are hand-written or cannot be read: {4}', definition.name, to, places, plan.edits.length, skippedList(plan)),
		);
	} else {
		void vscode.window.showInformationMessage(vscode.l10n.t('"{0}" is now "{1}" ({2} places in {3} files).', definition.name, to, places, plan.edits.length));
	}
}

/** What kind of place a usage is, in words. */
function placeText(usage: Usage): string {
	switch (usage.field) {
		case 'fk_table':
			return vscode.l10n.t('foreign key');
		case 'fk_column':
			return vscode.l10n.t('column of a foreign key');
		case 'fk_condition':
			return vscode.l10n.t('condition of relationship "{0}"', usage.detail);
		case 'relation_key':
			return vscode.l10n.t('foreign key of relationship "{0}"', usage.detail);
		case 'generator':
			return vscode.l10n.t('generator of the column');
		case 'param':
			return vscode.l10n.t('generator parameter "{0}"', usage.detail);
		case 'placeholder':
			return vscode.l10n.t('placeholder in generator parameter "{0}"', usage.detail);
		case 'driving_lookup':
			return vscode.l10n.t('driving lookup list');
		case 'format':
			return vscode.l10n.t('file type');
		case 'output_param':
			return vscode.l10n.t('file generator parameter "{0}"', usage.detail);
		case 'file_name':
			return vscode.l10n.t('file name');
		case 'sheet_name':
			return vscode.l10n.t('sheet name');
		case 'sql_table_name':
			return vscode.l10n.t('table name of the SQL script');
		case 'structure':
			return vscode.l10n.t('target structure: {0}', usage.detail);
		case 'fixed_field':
			return vscode.l10n.t('record layout, field {0}', usage.detail);
		case 'set_table':
			return vscode.l10n.t('table {0} of the set operation', usage.detail);
		case 'set_column':
			return vscode.l10n.t('column from table {0} of the set operation', usage.detail);
		case 'mention':
			return vscode.l10n.t('named in code, line {0}', usage.line + 1);
		case 'project':
			return usage.detail === 'set' ? vscode.l10n.t('set operation of the project') : vscode.l10n.t('table of the project');
	}
}

/** A usage as one line of a list. */
function usageLine(usage: Usage): string {
	const where = usage.field === 'mention' ? usage.path : usage.column ? `${usage.owner} · ${usage.column}` : usage.owner;
	return `${where} — ${placeText(usage)}`;
}

interface UsageItem extends vscode.QuickPickItem {
	usage?: Usage;
}

/** Shows usages in a list: Enter opens the file in its editor, the button its text at the line. */
async function showUsages(title: string, usages: Usage[], uris: Map<string, vscode.Uri>): Promise<void> {
	const openText: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('go-to-file'), tooltip: vscode.l10n.t('Open as text at this line') };
	const toItem = (usage: Usage): UsageItem => ({
		label: usage.field === 'mention' ? usage.path : usage.column ? `${usage.owner} · ${usage.column}` : usage.owner,
		description: placeText(usage),
		detail: usage.field === 'mention' ? undefined : usage.path,
		buttons: [openText],
		usage,
	});
	const references = usages.filter((usage) => usage.field !== 'mention');
	const mentions = usages.filter((usage) => usage.field === 'mention');
	const items: UsageItem[] = [...references.map(toItem)];
	if (mentions.length > 0) {
		items.push({ label: vscode.l10n.t('Named in code (not changed by a rename)'), kind: vscode.QuickPickItemKind.Separator }, ...mentions.map(toItem));
	}

	const openAsText = async (usage: Usage) => {
		const uri = uris.get(usage.path);
		if (uri) {
			await vscode.commands.executeCommand('vscode.openWith', uri, 'default', { selection: new vscode.Range(usage.line, 0, usage.line, 0), preview: false });
		}
	};
	const pick = vscode.window.createQuickPick<UsageItem>();
	pick.title = title;
	pick.items = items;
	pick.matchOnDescription = true;
	pick.matchOnDetail = true;
	pick.onDidTriggerItemButton((event) => {
		if (event.item.usage) {
			void openAsText(event.item.usage);
		}
	});
	pick.onDidAccept(() => {
		const usage = pick.selectedItems[0]?.usage;
		const uri = usage ? uris.get(usage.path) : undefined;
		pick.hide();
		if (usage && uri) {
			// Code has no visual editor that could show the line.
			void (usage.field === 'mention' ? openAsText(usage) : vscode.commands.executeCommand('vscode.open', uri, { preview: false }));
		}
	});
	pick.onDidHide(() => pick.dispose());
	pick.show();
}

/** "Show Usages": where what a file defines is used. */
async function usagesCommand(index: WorkspaceIndex, argument: unknown): Promise<void> {
	const uri = targetFile(argument);
	const workspace = await indexedWorkspace(index);
	const definitions = uri ? definitionsOf(uri, workspace) : [];
	const definition = await pickDefinition(definitions, vscode.l10n.t('Show Usages'));
	if (!uri || !definition) {
		if (definitions.length === 0) {
			nothingDefined(uri);
		}
		return;
	}
	const usages = findUsages(workspace.workspace, definition.symbol);
	// A project names the file, not the table in it — which is the same thing to someone asking where a table is used.
	if (definition.symbol.kind === 'table') {
		usages.push(...projectsListing(workspace.projects, vscode.workspace.asRelativePath(uri, false)));
	}
	if (usages.length === 0) {
		void vscode.window.showInformationMessage(vscode.l10n.t('{0} "{1}" is not used anywhere.', definition.kind, definition.name));
		return;
	}
	await showUsages(vscode.l10n.t('Usages of {0} "{1}"', definition.kind, definition.name), usages, workspace.uris);
}

/** Usages listed in a confirmation before the rest is summed up. */
const USAGES_IN_WARNING = 10;

/** "Delete…": moves a file to the trash, after saying what still uses what it defines. */
async function deleteCommand(index: WorkspaceIndex, argument: unknown): Promise<void> {
	const uri = targetFile(argument);
	if (!uri || !kindOf(uri)) {
		nothingDefined(uri);
		return;
	}
	const workspace = await indexedWorkspace(index);
	const [definition] = definitionsOf(uri, workspace);
	const usages = definition ? findUsages(workspace.workspace, definition.symbol) : [];
	if (kindOf(uri) === 'td' || kindOf(uri) === 'tdset') {
		usages.push(...projectsListing(workspace.projects, vscode.workspace.asRelativePath(uri, false)));
	}
	// A table's own reference to itself goes with it.
	const others = usages.filter((usage) => workspace.uris.get(usage.path)?.toString() !== uri.toString());

	const name = path.posix.basename(uri.path);
	const remove = vscode.l10n.t('Move to Trash');
	const show = vscode.l10n.t('Show Usages');
	const lines = others.slice(0, USAGES_IN_WARNING).map(usageLine);
	if (others.length > USAGES_IN_WARNING) {
		lines.push(vscode.l10n.t('… and {0} more', others.length - USAGES_IN_WARNING));
	}
	const choice = await vscode.window.showWarningMessage(
		vscode.l10n.t('Delete "{0}"?', name),
		{
			modal: true,
			detail:
				others.length > 0
					? vscode.l10n.t('It is still used in {0} places, which will then be reported as problems:\n\n{1}', others.length, lines.join('\n'))
					: vscode.l10n.t('Nothing in the workspace uses it.'),
		},
		...(others.length > 0 ? [remove, show] : [remove]),
	);
	if (choice === show && definition) {
		await showUsages(vscode.l10n.t('Usages of {0} "{1}"', definition.kind, definition.name), others, workspace.uris);
		return;
	}
	if (choice !== remove) {
		return;
	}
	try {
		await vscode.workspace.fs.delete(uri, { useTrash: true });
	} catch (err) {
		void vscode.window.showErrorMessage(vscode.l10n.t('"{0}" could not be deleted: {1}', name, err instanceof Error ? err.message : String(err)));
	}
}

/** Registers the commands of this file; call once during activation. */
export function registerReferenceCommands(context: vscode.ExtensionContext, index: WorkspaceIndex): void {
	context.subscriptions.push(
		vscode.commands.registerCommand('datenschmiede.renameSymbol', (argument: unknown) => renameCommand(index, argument)),
		vscode.commands.registerCommand('datenschmiede.findUsages', (argument: unknown) => usagesCommand(index, argument)),
		vscode.commands.registerCommand('datenschmiede.deleteFile', (argument: unknown) => deleteCommand(index, argument)),
	);
}
