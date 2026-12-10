import * as vscode from 'vscode';
import { toGeneratorList } from '../workspace/items';
import { WorkspaceIndex, WorkspaceSnapshot } from '../workspaceIndex';
import { ExistingNames, LineEdit, RefFile, RefWorkspace, RenamePlan, lineEdits } from './rename';

/**
 * The workspace as the reference engine sees it (see refs/rename.ts), built
 * from the shared index — the same texts every editor and the diagnostics
 * read, unsaved changes of open editors included.
 */
export interface IndexedWorkspace {
	workspace: RefWorkspace;
	projects: RefFile[];
	/** The file behind each path the engine names. */
	uris: Map<string, vscode.Uri>;
	names: ExistingNames;
	snapshot: WorkspaceSnapshot;
}

export async function indexedWorkspace(index: WorkspaceIndex): Promise<IndexedWorkspace> {
	const snapshot = await index.snapshot();
	const uris = new Map<string, vscode.Uri>();
	const files = (entries: { uri: vscode.Uri; relativePath: string; text: string }[]): RefFile[] =>
		entries.map((entry) => {
			uris.set(entry.relativePath, entry.uri);
			return { path: entry.relativePath, text: entry.text };
		});

	const names: ExistingNames = { tables: [], columns: {}, lookups: [], lookupColumns: {}, generators: [], fileGenerators: [] };
	for (const entry of snapshot.tables) {
		if (entry.table) {
			names.tables.push(entry.label);
			names.columns[entry.label] = entry.table.columns.map((column) => column.name.trim()).filter((name) => name !== '');
		}
	}
	// A set operation is named like a table: a table must not take its name.
	for (const entry of snapshot.sets) {
		if (entry.set && entry.label) {
			names.tables.push(entry.label);
			names.columns[entry.label] = entry.set.columns.map((column) => column.trim()).filter((name) => name !== '');
		}
	}
	for (const entry of snapshot.lookups) {
		names.lookups.push(entry.name);
		names.lookupColumns[entry.name] = (entry.lookup?.columns ?? []).map((column) => column.trim());
	}
	for (const entry of snapshot.generators) {
		const name = entry.file?.name.trim();
		if (name) {
			names.generators.push(name);
		}
	}
	for (const entry of snapshot.fileGenerators) {
		const name = entry.file?.name.trim();
		if (name) {
			names.fileGenerators.push(name);
		}
	}

	return {
		workspace: {
			tables: files(snapshot.tables),
			sets: files(snapshot.sets),
			lookups: files(snapshot.lookups),
			generators: files(snapshot.generators),
			fileGenerators: files(snapshot.fileGenerators),
			generatorList: toGeneratorList(snapshot.generators, snapshot.fileGenerators),
		},
		projects: files(snapshot.projects),
		uris,
		names,
		snapshot,
	};
}

/** Adds the replacement of whole lines to a workspace edit. */
export function replaceLines(edit: vscode.WorkspaceEdit, uri: vscode.Uri, changes: LineEdit[]): void {
	for (const change of changes) {
		edit.replace(uri, new vscode.Range(change.start, 0, change.end, 0), change.text);
	}
}

/**
 * Applies a planned rename as ONE workspace edit: every file changes in the
 * same step, and one undo takes all of it back. Marked as a refactoring, so
 * that the files are saved if the user has set VS Code to do that for
 * refactorings.
 *
 * @returns Whether the edit was applied.
 */
export async function applyRenamePlan(plan: RenamePlan, workspace: IndexedWorkspace): Promise<boolean> {
	const edit = new vscode.WorkspaceEdit();
	const texts = new Map<string, string>();
	const { tables, sets, lookups, generators, fileGenerators } = workspace.workspace;
	for (const file of [...tables, ...sets, ...lookups, ...generators, ...fileGenerators]) {
		texts.set(file.path, file.text);
	}
	const changed: vscode.Uri[] = [];
	for (const planned of plan.edits) {
		const uri = workspace.uris.get(planned.path);
		const before = texts.get(planned.path);
		if (uri && before !== undefined) {
			replaceLines(edit, uri, lineEdits(before, planned.newText));
			changed.push(uri);
		}
	}
	// Files the user has unsaved changes in stay theirs to save.
	const dirtyBefore = new Set(vscode.workspace.textDocuments.filter((document) => document.isDirty).map((document) => document.uri.toString()));
	if (!(await vscode.workspace.applyEdit(edit, { isRefactoring: true }))) {
		return false;
	}
	// VS Code saves the files of a refactoring by itself only when there are
	// several of them. A rename that reaches one other file would leave that
	// file changed but unsaved, without an editor to show it — so the rule is
	// applied to every file here, under the same setting.
	if (vscode.workspace.getConfiguration('files').get<boolean>('refactoring.autoSave', true)) {
		for (const uri of changed) {
			const document = vscode.workspace.textDocuments.find((item) => item.uri.toString() === uri.toString());
			if (document?.isDirty && !dirtyBefore.has(uri.toString())) {
				await document.save();
			}
		}
	}
	return true;
}

/** How the files a rename left alone are named to the user: their paths, a few of them. */
export function skippedList(plan: RenamePlan): string {
	const paths = plan.skipped.map((file) => file.path);
	return paths.length > 5 ? `${paths.slice(0, 5).join(', ')}, …` : paths.join(', ');
}
