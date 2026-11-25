import * as vscode from 'vscode';
import * as fs from 'fs/promises';
import * as path from 'path';
import { WorkspaceIndex } from '../../workspaceIndex';
import { bigQuerySchemaQuery, isDatasetName } from '../bigquery/query';
import { bigQueryExportToDraft } from '../bigquery/toDraft';
import { HEADER_READ_BYTES, csvHeaderToDraftTable } from '../csvHeader';
import { MAX_DDL_LENGTH, parseDdl } from '../ddl/parser';
import { KnownTable, ddlToDraft } from '../ddl/toDraft';
import { decodeBytes } from '../delimited';
import { ImportDraft } from '../model';
import { runProfile } from '../profile/run';
import { profileToDraft } from '../profile/toDraft';
import { openImportReview, projectNameFrom } from '../reviewPanel';

/**
 * "Import Tables…": creates table definitions from something that already
 * describes tables — an SQL script, an exported BigQuery schema, the header of
 * data files, or the data files themselves.
 *
 * Every source ends in the same place: a draft, shown in the review (see
 * import/reviewPanel.ts), where the user decides what of it becomes files.
 * Nothing is written before that.
 */

/** What an import can read. */
type Source = 'ddl' | 'bigquery' | 'csv' | 'profile';

/** File name extensions offered per source in the file dialog. */
const SCRIPT_EXTENSIONS = ['sql', 'ddl', 'txt'];
const EXPORT_EXTENSIONS = ['csv', 'json', 'jsonl', 'ndjson'];
const DELIMITED_EXTENSIONS = ['csv', 'tsv', 'txt'];
const DATA_EXTENSIONS = [...DELIMITED_EXTENSIONS, 'xlsx', 'xlsm', 'json', 'jsonl', 'ndjson', 'parquet'];

/** Largest saved query result read; a schema is small, and a file beyond this is something else. */
const MAX_EXPORT_BYTES = 50 * 1024 * 1024;

/** How the review names the dialect a script was read as. */
const DIALECT_NAMES: Record<string, string> = {
	ansi: 'Standard SQL',
	bigquery: 'BigQuery',
	postgres: 'PostgreSQL',
	sqlserver: 'SQL Server',
	mysql: 'MySQL / MariaDB',
};

/** Where an import writes to: a workspace folder and a folder below it. */
interface Target {
	folder: vscode.WorkspaceFolder;
	/** POSIX path below the workspace folder; empty for the folder itself. */
	baseFolder: string;
	/** The file the command was started on, if it was started on one. */
	file?: vscode.Uri;
}

/**
 * The workspace folder and the folder in it the command was started on — the
 * folder clicked in the explorer, or the folder of a clicked file. Without
 * one: the only workspace folder, or the one the user picks.
 */
async function resolveTarget(resource: vscode.Uri | undefined): Promise<Target | undefined> {
	if (resource) {
		const folder = vscode.workspace.getWorkspaceFolder(resource);
		if (folder) {
			let isFolder = false;
			try {
				isFolder = ((await vscode.workspace.fs.stat(resource)).type & vscode.FileType.Directory) !== 0;
			} catch {
				// Gone in the meantime: treated like a file, its folder may still be there.
			}
			const directory = isFolder ? resource : vscode.Uri.joinPath(resource, '..');
			const relative = path.relative(folder.uri.fsPath, directory.fsPath).split(path.sep).join('/');
			return { folder, baseFolder: relative.startsWith('..') ? '' : relative, file: isFolder ? undefined : resource };
		}
	}
	const folders = vscode.workspace.workspaceFolders ?? [];
	if (folders.length === 0) {
		void vscode.window.showErrorMessage(vscode.l10n.t('Please open a folder first, or pick a target folder in the Explorer.'));
		return undefined;
	}
	const folder = folders.length === 1 ? folders[0] : await vscode.window.showWorkspaceFolderPick({ placeHolder: vscode.l10n.t('Workspace folder to import into') });
	return folder ? { folder, baseFolder: '' } : undefined;
}

interface SourceItem extends vscode.QuickPickItem {
	source: Source;
}

/** Asks what to import from. */
async function pickSource(): Promise<Source | undefined> {
	const items: SourceItem[] = [
		{
			source: 'ddl',
			label: `$(database) ${vscode.l10n.t('SQL script')}`,
			detail: vscode.l10n.t('CREATE TABLE statements — Standard SQL, BigQuery, PostgreSQL, SQL Server, MySQL/MariaDB.'),
		},
		{
			source: 'bigquery',
			label: `$(cloud) ${vscode.l10n.t('BigQuery schema export')}`,
			detail: vscode.l10n.t('The saved result of a query on INFORMATION_SCHEMA; the query is ready to be copied. No connection is made.'),
		},
		{
			source: 'csv',
			label: `$(list-flat) ${vscode.l10n.t('Header of data files')}`,
			detail: vscode.l10n.t('One table per CSV file, its columns from the header line, typed by a look at the first rows.'),
		},
		{
			source: 'profile',
			label: `$(graph) ${vscode.l10n.t('Profile of data files')}`,
			detail: vscode.l10n.t('Reads CSV, Excel, JSON or Parquet files with Python: types, ranges, empty shares, value lists, relationships.'),
		},
	];
	const picked = await vscode.window.showQuickPick(items, {
		title: vscode.l10n.t('Import Tables'),
		placeHolder: vscode.l10n.t('What do you want to import from?'),
	});
	return picked?.source;
}

/** Asks for the files of a source, starting in the folder the import was started on. */
async function pickFiles(target: Target, title: string, extensions: string[], label: string, many = true): Promise<vscode.Uri[]> {
	const picked = await vscode.window.showOpenDialog({
		title,
		canSelectMany: many,
		canSelectFiles: true,
		canSelectFolders: false,
		defaultUri: vscode.Uri.joinPath(target.folder.uri, ...target.baseFolder.split('/').filter((segment) => segment !== '')),
		filters: { [label]: extensions, [vscode.l10n.t('All files')]: ['*'] },
	});
	return picked ?? [];
}

/**
 * The first bytes of a file. A local file is not read beyond them — a data
 * file can be gigabytes, and the header is in its first line.
 */
async function readHead(uri: vscode.Uri, limit: number): Promise<{ bytes: Uint8Array; complete: boolean }> {
	if (uri.scheme === 'file') {
		const handle = await fs.open(uri.fsPath, 'r');
		try {
			const buffer = Buffer.alloc(limit + 1);
			const { bytesRead } = await handle.read(buffer, 0, limit + 1, 0);
			return { bytes: buffer.subarray(0, Math.min(bytesRead, limit)), complete: bytesRead <= limit };
		} finally {
			await handle.close();
		}
	}
	const all = await vscode.workspace.fs.readFile(uri);
	return { bytes: all.subarray(0, limit), complete: all.length <= limit };
}

const fileNameOf = (uri: vscode.Uri) => path.posix.basename(uri.path);

/** What the subtitle of the review says was read: the file, or how many. */
function filesDetail(files: vscode.Uri[]): string {
	return files.length === 1 ? fileNameOf(files[0]) : vscode.l10n.t('{0} files', files.length);
}

/** A draft from the header lines of delimited files. */
async function draftFromHeaders(files: vscode.Uri[]): Promise<ImportDraft> {
	const draft: ImportDraft = { source: 'csv', tables: [], lookups: [], warnings: [] };
	for (const file of files) {
		const name = fileNameOf(file);
		try {
			const { bytes, complete } = await readHead(file, HEADER_READ_BYTES);
			const table = csvHeaderToDraftTable(name, bytes, complete);
			if (table) {
				draft.tables.push(table);
			} else {
				draft.warnings.push({ code: 'empty-file', detail: name });
			}
		} catch (err) {
			draft.warnings.push({ code: 'file-unreadable', detail: `${name}: ${err instanceof Error ? err.name : 'Error'}` });
		}
	}
	return draft;
}

/**
 * A draft from the profile of data files. Reading real data is announced
 * first: which files, and what happens to what is found in them.
 */
async function draftFromProfile(context: vscode.ExtensionContext, files: vscode.Uri[]): Promise<ImportDraft | undefined> {
	const confirm = vscode.l10n.t('Read Files');
	const choice = await vscode.window.showInformationMessage(
		vscode.l10n.t('Read the selected data files to derive table definitions?'),
		{
			modal: true,
			detail: vscode.l10n.t(
				'Python reads the files on this computer and counts: types, shares of empty values, ranges, how often values occur. Nothing is sent anywhere. Values from the files are only written into the workspace if you accept a proposed lookup list in the next step.\n\n{0}',
				files.map(fileNameOf).join('\n'),
			),
		},
		confirm,
	);
	if (choice !== confirm) {
		return undefined;
	}
	const result = await runProfile(context, files);
	if (!result) {
		return undefined;
	}
	return profileToDraft(result, (fileName) => vscode.l10n.t('Derived from the data file {0}.', fileName));
}

/** The tables of the workspace a foreign key of an imported script may point at. */
async function knownTables(index: WorkspaceIndex): Promise<KnownTable[]> {
	const snapshot = await index.snapshot();
	return snapshot.tables
		.filter((entry) => entry.table)
		.map((entry) => ({
			label: entry.label,
			primaryKey: (entry.table?.columns ?? []).filter((column) => column.pk).map((column) => column.name.trim()),
		}));
}

/** The text of a file, decoded whatever its encoding; `undefined` (with a message) if it is too large or cannot be read. */
async function readText(file: vscode.Uri, maxBytes: number): Promise<string | undefined> {
	const name = fileNameOf(file);
	try {
		if ((await vscode.workspace.fs.stat(file)).size > maxBytes) {
			void vscode.window.showErrorMessage(vscode.l10n.t('"{0}" is too large to be imported.', name));
			return undefined;
		}
		return decodeBytes(await vscode.workspace.fs.readFile(file)).text;
	} catch (err) {
		void vscode.window.showErrorMessage(vscode.l10n.t('"{0}" could not be read: {1}', name, err instanceof Error ? err.message : String(err)));
		return undefined;
	}
}

interface ScriptItem extends vscode.QuickPickItem {
	from: 'file' | 'clipboard' | 'editor';
}

/**
 * The text of an SQL script and what to call it: a file, the clipboard, or
 * the text editor in front (its selection, if it has one).
 */
async function pickScript(target: Target): Promise<{ text: string; name: string } | undefined> {
	const editor = vscode.window.activeTextEditor;
	const items: ScriptItem[] = [
		{ from: 'file', label: `$(folder-opened) ${vscode.l10n.t('Open a script file…')}` },
		{ from: 'clipboard', label: `$(clippy) ${vscode.l10n.t('Take the script from the clipboard')}` },
	];
	if (editor) {
		items.push({
			from: 'editor',
			label: `$(file-code) ${editor.selection.isEmpty ? vscode.l10n.t('Take the text of the active editor') : vscode.l10n.t('Take the selection of the active editor')}`,
			description: fileNameOf(editor.document.uri),
		});
	}
	const picked = await vscode.window.showQuickPick(items, { title: vscode.l10n.t('Import Tables'), placeHolder: vscode.l10n.t('Where is the SQL script?') });
	switch (picked?.from) {
		case 'file': {
			const [file] = await pickFiles(target, vscode.l10n.t('SQL script with CREATE TABLE statements'), SCRIPT_EXTENSIONS, vscode.l10n.t('SQL scripts'), false);
			const text = file ? await readText(file, MAX_DDL_LENGTH) : undefined;
			return file && text !== undefined ? { text, name: fileNameOf(file) } : undefined;
		}
		case 'clipboard':
			return { text: await vscode.env.clipboard.readText(), name: vscode.l10n.t('Clipboard') };
		case 'editor':
			return editor ? { text: editor.document.getText(editor.selection.isEmpty ? undefined : editor.selection), name: fileNameOf(editor.document.uri) } : undefined;
		default:
			return undefined;
	}
}

/** Reads a script and opens the review for it. */
async function importScript(context: vscode.ExtensionContext, index: WorkspaceIndex, target: Target, script: { text: string; name: string }): Promise<void> {
	const parsed = parseDdl(script.text);
	const draft = ddlToDraft(parsed, await knownTables(index));
	// A project is named after what the tables have in common, where they have something: their schema.
	const schema = draft.tables[0]?.schema ?? '';
	await review(context, index, target, draft, `${script.name} · ${DIALECT_NAMES[parsed.flavor] ?? parsed.flavor}`, schema || script.name);
}

/**
 * "Copy BigQuery Schema Query": asks for the dataset and puts the query on the
 * clipboard (see bigquery/query.ts). The dataset name is only ever text in
 * that query — nothing is sent to BigQuery from here.
 *
 * @returns `true` if the query was copied.
 */
export async function copyBigQuerySchemaQueryCommand(): Promise<boolean> {
	const dataset = await vscode.window.showInputBox({
		title: vscode.l10n.t('Copy BigQuery Schema Query'),
		prompt: vscode.l10n.t('Dataset whose tables are to be imported'),
		placeHolder: 'my-project.my_dataset',
		validateInput: (value) => (isDatasetName(value) ? undefined : vscode.l10n.t('Enter a dataset as "dataset" or "project.dataset".')),
	});
	if (!dataset) {
		return false;
	}
	const counts = await vscode.window.showQuickPick(
		[
			{ value: false, label: vscode.l10n.t('Schema only'), detail: vscode.l10n.t('Reads INFORMATION_SCHEMA.TABLES of the dataset.') },
			{
				value: true,
				label: vscode.l10n.t('Schema and row counts'),
				detail: vscode.l10n.t('Also reads __TABLES__ of the dataset, so a new project starts with the real number of records per table.'),
			},
		],
		{ title: vscode.l10n.t('Copy BigQuery Schema Query'), placeHolder: vscode.l10n.t('What should the query ask for?') },
	);
	if (!counts) {
		return false;
	}
	await vscode.env.clipboard.writeText(bigQuerySchemaQuery(dataset, counts.value));
	return true;
}

interface ExportItem extends vscode.QuickPickItem {
	step: 'copy' | 'open';
}

/** The BigQuery source: copy the query, or open a result that was saved from it. */
async function importBigQueryExport(context: vscode.ExtensionContext, index: WorkspaceIndex, target: Target): Promise<void> {
	const items: ExportItem[] = [
		{
			step: 'open',
			label: `$(folder-opened) ${vscode.l10n.t('Open a saved query result…')}`,
			detail: vscode.l10n.t('CSV or JSON, as saved from the BigQuery console or written by "bq query --format=…".'),
		},
		{
			step: 'copy',
			label: `$(copy) ${vscode.l10n.t('Copy the schema query first')}`,
			detail: vscode.l10n.t('Puts a query for your dataset on the clipboard. You run it and save its result; no connection is made from here.'),
		},
	];
	const picked = await vscode.window.showQuickPick(items, { title: vscode.l10n.t('Import Tables'), placeHolder: vscode.l10n.t('BigQuery schema export') });
	if (!picked) {
		return;
	}
	if (picked.step === 'copy') {
		if (!(await copyBigQuerySchemaQueryCommand())) {
			return;
		}
		const open = vscode.l10n.t('Open the Saved Result…');
		const next = await vscode.window.showInformationMessage(
			vscode.l10n.t('The query is on the clipboard. Run it in BigQuery, save the result as CSV or JSON, then open the saved file here.'),
			open,
		);
		if (next !== open) {
			return;
		}
	}
	const [file] = await pickFiles(target, vscode.l10n.t('Saved result of the schema query'), EXPORT_EXTENSIONS, vscode.l10n.t('Query results'), false);
	const text = file ? await readText(file, MAX_EXPORT_BYTES) : undefined;
	if (!file || text === undefined) {
		return;
	}
	const draft = bigQueryExportToDraft(text, await knownTables(index));
	await review(context, index, target, draft, `${fileNameOf(file)} · BigQuery`, draft.tables[0]?.schema || fileNameOf(file));
}

/** Why a source yielded no table, as far as it said. */
function nothingFound(draft: ImportDraft): string {
	const [first] = draft.warnings;
	switch (first?.code) {
		case 'export-unknown':
			return vscode.l10n.t('Nothing to import: the file is no result of a schema query. It needs a "ddl" column, or the columns of INFORMATION_SCHEMA.COLUMNS.');
		case 'too-large':
			return vscode.l10n.t('Nothing to import: the script is too large to be read.');
		case 'table-from-query':
			return vscode.l10n.t('Nothing to import: table {0} is created from a query, and the script does not list its columns.', first.detail ?? '');
		case 'empty-file':
		case 'file-unreadable':
			return vscode.l10n.t('Nothing to import: no table was found ({0}).', first.detail ?? '');
		default:
			return vscode.l10n.t('Nothing to import: no table definition was found.');
	}
}

/** Opens the review, or says that the source held nothing to import. */
async function review(context: vscode.ExtensionContext, index: WorkspaceIndex, target: Target, draft: ImportDraft, detail: string, projectName: string): Promise<void> {
	if (draft.tables.length === 0) {
		void vscode.window.showWarningMessage(nothingFound(draft));
		return;
	}
	await openImportReview(context, index, {
		draft,
		sourceDetail: detail,
		folder: target.folder,
		baseFolder: target.baseFolder,
		projectName: projectNameFrom(projectName),
	});
}

/** The command. `resource` is what it was started on in the explorer or the sidebar, if anything. */
export async function importTablesCommand(context: vscode.ExtensionContext, index: WorkspaceIndex, resource?: vscode.Uri): Promise<void> {
	const target = await resolveTarget(resource);
	if (!target) {
		return;
	}
	// Started on a script in the explorer: that script is what to import.
	if (target.file && /\.(sql|ddl)$/i.test(target.file.path)) {
		const text = await readText(target.file, MAX_DDL_LENGTH);
		if (text !== undefined) {
			await importScript(context, index, target, { text, name: fileNameOf(target.file) });
		}
		return;
	}
	const source = await pickSource();
	if (!source) {
		return;
	}
	switch (source) {
		case 'ddl': {
			const script = await pickScript(target);
			if (script) {
				await importScript(context, index, target, script);
			}
			break;
		}
		case 'bigquery': {
			await importBigQueryExport(context, index, target);
			break;
		}
		case 'csv': {
			const files = await pickFiles(target, vscode.l10n.t('Data files whose header becomes a table'), DELIMITED_EXTENSIONS, vscode.l10n.t('Delimited text'));
			if (files.length > 0) {
				await review(context, index, target, await draftFromHeaders(files), filesDetail(files), fileNameOf(files[0]));
			}
			break;
		}
		case 'profile': {
			const files = await pickFiles(target, vscode.l10n.t('Data files to read'), DATA_EXTENSIONS, vscode.l10n.t('Data files'));
			if (files.length > 0) {
				const draft = await draftFromProfile(context, files);
				if (draft) {
					await review(context, index, target, draft, filesDetail(files), fileNameOf(files[0]));
				}
			}
			break;
		}
	}
}
