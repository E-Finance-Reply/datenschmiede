import * as vscode from 'vscode';
import * as path from 'path';
import { editorHtml } from '../editorWebview';
import { encodeUtf8 } from '../encoding';
import { log } from '../outputChannel';
import { COLUMN_TYPES, SQL_DIALECTS } from '../table/model';
import { WorkspaceIndex, WorkspaceSnapshot } from '../workspaceIndex';
import { IMPORT_FILE_TYPES, ImportDraft, ImportOptions, defaultImportOptions, draftLabel } from './model';
import { ExistingWorkspace, ImportPlan, planImport, safeFileName } from './plan';
import { applyReview, freeName, planView, readOptions } from './review';
import { getImportWebviewStrings } from './webviewStrings';

/**
 * The review of an import: a panel that shows the draft a source yielded and
 * writes the files once the user says so (see media/import.js for the page).
 *
 * The draft stays here. The page works on a copy; of what it sends back only
 * the user's decisions are taken over (see applyReview), and every path comes
 * from the plan computed here (see planImport) — the page names no file.
 */

/** What a source hands to the review. */
export interface ReviewRequest {
	draft: ImportDraft;
	/** What was read, for the subtitle: a file name, a dialect, a number of files. */
	sourceDetail: string;
	/** Workspace folder the import writes into. */
	folder: vscode.WorkspaceFolder;
	/** Folder to propose, as a POSIX path below `folder`; empty for that folder itself. */
	baseFolder: string;
	/** Name proposed for a new project. */
	projectName: string;
}

type ReviewMessage =
	| { type: 'ready' }
	| { type: 'update'; draft: unknown; options: unknown }
	| { type: 'browseFolder' }
	| { type: 'import'; draft: unknown; options: unknown }
	| { type: 'cancel' };

/** A path of the workspace as the plan writes it: below the folder, with forward slashes. */
function relativeTo(folder: vscode.WorkspaceFolder, uri: vscode.Uri): string | null {
	const relative = path.relative(folder.uri.fsPath, uri.fsPath);
	if (relative.startsWith('..') || path.isAbsolute(relative)) {
		return null;
	}
	return relative.split(path.sep).join('/');
}

/** What the workspace folder already holds, for the plan. Files of other folders of a multi-root workspace are not this import's business. */
function existingWorkspace(snapshot: WorkspaceSnapshot, folder: vscode.WorkspaceFolder): ExistingWorkspace {
	const existing: ExistingWorkspace = { tables: [], lookups: [], projects: [] };
	for (const entry of snapshot.tables) {
		const relative = relativeTo(folder, entry.uri);
		if (relative !== null) {
			existing.tables.push({
				label: entry.label,
				path: relative,
				references: (entry.table?.columns ?? []).filter((column) => column.fk && column.fkTable.trim() !== '').map((column) => column.fkTable.trim()),
			});
		}
	}
	for (const entry of snapshot.lookups) {
		const relative = relativeTo(folder, entry.uri);
		if (relative !== null) {
			existing.lookups.push({ name: entry.name, path: relative });
		}
	}
	for (const entry of snapshot.projects) {
		const relative = relativeTo(folder, entry.uri);
		if (relative !== null) {
			existing.projects.push(relative);
		}
	}
	return existing;
}

/**
 * Prepares a fresh draft for this workspace: a table whose name is taken
 * starts unticked — replacing a file is never the default — and a proposed
 * list gets a name that is free.
 */
function fitToWorkspace(draft: ImportDraft, existing: ExistingWorkspace): void {
	const labels = new Set(existing.tables.map((table) => table.label.toLowerCase()));
	for (const table of draft.tables) {
		if (labels.has(draftLabel(table).toLowerCase())) {
			table.include = false;
		}
	}
	const names = new Set(existing.lookups.map((lookup) => lookup.name.toLowerCase()));
	for (const lookup of draft.lookups) {
		lookup.name = freeName(lookup.name, names);
	}
}

/** Opens the review for a draft. Resolves once the panel is open; the import itself happens when the user presses the button. */
export async function openImportReview(context: vscode.ExtensionContext, index: WorkspaceIndex, request: ReviewRequest): Promise<void> {
	const strings = getImportWebviewStrings(vscode.env.language);
	const { folder } = request;
	let draft = request.draft;
	const start = existingWorkspace(await index.snapshot(), folder);
	fitToWorkspace(draft, start);
	let options: ImportOptions = defaultImportOptions(draft, request.baseFolder);
	options.projectName = freeName(request.projectName, new Set(start.projects.map((project) => path.posix.basename(project, '.tdproject').toLowerCase())));

	const describeList = (table: string, column: string) => vscode.l10n.t('Values of the column {0} of {1}, with their shares there.', column, table);
	const plan = async (): Promise<ImportPlan> => planImport(draft, options, existingWorkspace(await index.snapshot(), folder), describeList);

	const panel = vscode.window.createWebviewPanel('datenschmiede.importReview', strings.title, vscode.ViewColumn.Active, {
		enableScripts: true,
		retainContextWhenHidden: true,
		localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')],
	});
	panel.iconPath = {
		light: vscode.Uri.joinPath(context.extensionUri, 'icons', 'td-light.svg'),
		dark: vscode.Uri.joinPath(context.extensionUri, 'icons', 'td-dark.svg'),
	};
	panel.webview.html = editorHtml(panel.webview, context.extensionUri, { title: strings.title, scripts: ['common.js', 'import.js'] });

	const postPlan = async () => {
		void panel.webview.postMessage({ type: 'plan', plan: planView(await plan()) });
	};
	// A file created or renamed beside the review changes what is taken.
	const indexSub = index.onDidChange(() => void postPlan());
	panel.onDidDispose(() => indexSub.dispose());

	panel.webview.onDidReceiveMessage(async (message: ReviewMessage) => {
		switch (message.type) {
			case 'ready': {
				void panel.webview.postMessage({
					type: 'init',
					strings,
					draft,
					options,
					plan: planView(await plan()),
					meta: {
						columnTypes: [...COLUMN_TYPES],
						sqlDialects: [...SQL_DIALECTS],
						fileTypes: [...IMPORT_FILE_TYPES],
						sourceDetail: request.sourceDetail,
					},
				});
				break;
			}
			case 'update': {
				draft = applyReview(draft, message.draft);
				options = readOptions(message.options, options);
				await postPlan();
				break;
			}
			case 'browseFolder': {
				const picked = await vscode.window.showOpenDialog({
					canSelectFiles: false,
					canSelectFolders: true,
					canSelectMany: false,
					defaultUri: folder.uri,
					openLabel: vscode.l10n.t('Select Folder'),
				});
				if (!picked?.[0]) {
					break;
				}
				const relative = relativeTo(folder, picked[0]);
				if (relative === null) {
					void vscode.window.showErrorMessage(vscode.l10n.t('The folder has to lie in the workspace folder "{0}".', folder.name));
					break;
				}
				void panel.webview.postMessage({ type: 'baseFolder', baseFolder: relative });
				break;
			}
			case 'import': {
				draft = applyReview(draft, message.draft);
				options = readOptions(message.options, options);
				const final = await plan();
				if (final.problems.length > 0 || !(await writeImport(folder, final))) {
					void panel.webview.postMessage({ type: 'plan', plan: planView(final) });
					void panel.webview.postMessage({ type: 'importFailed' });
					break;
				}
				panel.dispose();
				await showResult(folder, final);
				break;
			}
			case 'cancel': {
				panel.dispose();
				break;
			}
		}
	});
}

/**
 * Writes the files of a plan as ONE workspace edit, so that one undo takes the
 * whole import back. Replacing existing files is confirmed first.
 *
 * @returns `false` if the user declined or the edit was not applied.
 */
async function writeImport(folder: vscode.WorkspaceFolder, plan: ImportPlan): Promise<boolean> {
	const replaced = plan.files.filter((file) => file.overwrite);
	if (replaced.length > 0) {
		const confirm = vscode.l10n.t('Replace');
		const choice = await vscode.window.showWarningMessage(
			vscode.l10n.t('The import replaces {0} existing table definitions.', replaced.length),
			{
				modal: true,
				detail: vscode.l10n.t(
					'Their columns, generators and output settings are overwritten by what was imported:\n\n{0}',
					replaced.map((file) => file.path).join('\n'),
				),
			},
			confirm,
		);
		if (choice !== confirm) {
			return false;
		}
	}

	const edit = new vscode.WorkspaceEdit();
	for (const file of plan.files) {
		const uri = vscode.Uri.joinPath(folder.uri, ...file.path.split('/'));
		// Never over a file the plan did not mean to replace: one that appeared
		// since the plan was made stops the import rather than being lost.
		edit.createFile(uri, { overwrite: file.overwrite, ignoreIfExists: false, contents: encodeUtf8(file.text) });
	}
	let applied = false;
	try {
		applied = await vscode.workspace.applyEdit(edit);
	} catch (err) {
		log(`ERROR: import not written: ${err instanceof Error ? err.message : String(err)}`);
	}
	if (!applied) {
		void vscode.window.showErrorMessage(vscode.l10n.t('The import could not be written. Nothing was changed.'));
		return false;
	}
	log(`Import: ${plan.files.length} files written to ${folder.name}${plan.files.map((file) => `\n    ${file.path}`).join('')}`);
	return true;
}

/** Opens what was imported — the project if there is one, else the first table — and says what was written. */
async function showResult(folder: vscode.WorkspaceFolder, plan: ImportPlan): Promise<void> {
	const first = plan.files.find((file) => file.kind === 'project') ?? plan.files.find((file) => file.kind === 'table');
	if (first) {
		await vscode.commands.executeCommand('vscode.open', vscode.Uri.joinPath(folder.uri, ...first.path.split('/')), { preview: false });
	}
	const tables = plan.files.filter((file) => file.kind === 'table').length;
	const lists = plan.files.filter((file) => file.kind === 'lookup').length;
	void vscode.window.showInformationMessage(
		lists > 0
			? vscode.l10n.t('Import finished — tables: {0}, lookup lists: {1}.', tables, lists)
			: vscode.l10n.t('Import finished — tables: {0}.', tables),
	);
}

/** A name for a new project from the name of what was imported: a file, a dataset, a schema. */
export function projectNameFrom(text: string): string {
	return safeFileName(text.replace(/\.[^.]+$/, '')) || 'import';
}
