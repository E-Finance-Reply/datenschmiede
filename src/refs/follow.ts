import * as vscode from 'vscode';
import * as path from 'path';
import { WorkspaceIndex } from '../workspaceIndex';
import { Rename, lineEdits, newTableLabel, planRename } from './rename';
import { withTablePath } from './usages';
import { applyRenamePlan, indexedWorkspace, replaceLines, skippedList } from './workspace';

/**
 * Following a rename that has already happened: a table, a column, a list or
 * a chain was renamed in its editor, a generator in its notebook, a `.td` file
 * in the explorer — and what refers to it by the old name is offered to be
 * updated.
 *
 * Whether that happens is the user's choice
 * (`datenschmiede.updateReferencesOnRename`): asked each time, always, or
 * never. Nothing is followed that could mean something else: a name that is
 * still defined elsewhere, or a new name that two things now share.
 */

/** The setting that decides what happens after a rename in an editor. */
type FollowMode = 'prompt' | 'always' | 'never';

function followMode(): FollowMode {
	const value = vscode.workspace.getConfiguration('datenschmiede').get<string>('updateReferencesOnRename', 'prompt');
	return value === 'always' || value === 'never' ? value : 'prompt';
}

/** What a rename leads to, as the user reads it. */
function newName(rename: Rename): string {
	return rename.kind === 'table' ? newTableLabel(rename) : rename.to;
}

let follower: ReferenceFollower | undefined;

/**
 * Offers to update the references to things that were just renamed in an
 * editor (see refs/detect.ts for how an editor tells). Does nothing before
 * {@link registerReferenceFollower} ran.
 */
export function offerReferenceUpdates(renames: Rename[]): void {
	if (renames.length > 0) {
		void follower?.offer(renames);
	}
}

class ReferenceFollower {
	/** Offers are made one after the other: two questions at once would be answered by accident. */
	private queue: Promise<void> = Promise.resolve();
	/** Name of every custom generator and file generator by its file — what a save is compared with. */
	private readonly generatorNames = new Map<string, string>();

	constructor(private readonly index: WorkspaceIndex) {}

	public offer(renames: Rename[]): Promise<void> {
		this.queue = this.queue.then(async () => {
			for (const rename of renames) {
				try {
					await this.follow(rename);
				} catch {
					// A reference that could not be followed is still in the Problems view.
				}
			}
		});
		return this.queue;
	}

	private async follow(rename: Rename): Promise<void> {
		const mode = followMode();
		if (mode === 'never') {
			return;
		}
		const workspace = await indexedWorkspace(this.index);
		const { names } = workspace;
		const to = newName(rename);
		const defined = (list: string[] | undefined, name: string) => (list ?? []).filter((item) => item.trim() === name).length;
		// What still exists under the old name keeps its references; what the new
		// name is shared with would swallow them.
		const [stillThere, sharing] = ((): [number, number] => {
			switch (rename.kind) {
				case 'table':
					return [defined(names.tables, rename.from), defined(names.tables, to)];
				case 'column':
					return [defined(names.columns[rename.table], rename.from), defined(names.columns[rename.table], to)];
				case 'lookup':
					return [defined(names.lookups, rename.from), defined(names.lookups, to)];
				case 'lookupColumn':
					return [defined(names.lookupColumns[rename.lookup], rename.from), defined(names.lookupColumns[rename.lookup], to)];
				case 'generator':
					return [defined(names.generators, rename.from), defined(names.generators, to)];
				case 'fileGenerator':
					return [defined(names.fileGenerators, rename.from), defined(names.fileGenerators, to)];
				case 'chain':
					return [defined(names.chains, rename.from), defined(names.chains, to)];
			}
		})();
		if (stillThere > 0 || sharing > 1) {
			return;
		}

		const plan = planRename(workspace.workspace, rename, false);
		if (plan.edits.length === 0) {
			if (plan.skipped.length > 0) {
				void vscode.window.showWarningMessage(
					vscode.l10n.t('"{0}" is now called "{1}". These files still use the old name and were not changed, because they are hand-written or cannot be read: {2}', rename.from, to, skippedList(plan)),
				);
			}
			return;
		}
		const sites = plan.edits.reduce((sum, edit) => sum + edit.sites, 0);
		if (mode === 'prompt') {
			const update = vscode.l10n.t('Update References');
			const choice = await vscode.window.showInformationMessage(
				vscode.l10n.t('"{0}" is now called "{1}". Update the references to it? ({2} places in {3} files)', rename.from, to, sites, plan.edits.length),
				update,
				vscode.l10n.t("Don't Update"),
			);
			if (choice !== update) {
				return;
			}
		}
		// The workspace may have moved on while the question was open: the plan
		// is made again from what is there now.
		const current = await indexedWorkspace(this.index);
		const fresh = planRename(current.workspace, rename, false);
		if (fresh.edits.length === 0 || !(await applyRenamePlan(fresh, current))) {
			return;
		}
		if (fresh.skipped.length > 0) {
			void vscode.window.showWarningMessage(vscode.l10n.t('Not updated, because they are hand-written or cannot be read: {0}', skippedList(fresh)));
		} else if (mode === 'always') {
			vscode.window.setStatusBarMessage(vscode.l10n.t('References to "{0}" updated in {1} files.', to, fresh.edits.length), 6000);
		}
	}

	/**
	 * A custom generator or a file generator gets its name in a notebook, and
	 * the file changes when the notebook is saved: the name a file had is
	 * compared with the one it has now.
	 */
	public async generatorsChanged(announce: boolean): Promise<void> {
		const snapshot = await this.index.snapshot();
		const renames: Rename[] = [];
		const seen = new Set<string>();
		const compare = (kind: 'generator' | 'fileGenerator', uri: vscode.Uri, name: string | undefined) => {
			const key = uri.toString();
			seen.add(key);
			const before = this.generatorNames.get(key);
			// A file that does not parse right now keeps the name it had.
			if (name === undefined) {
				return;
			}
			this.generatorNames.set(key, name);
			if (announce && before !== undefined && before !== '' && name !== '' && before !== name) {
				renames.push({ kind, from: before, to: name });
			}
		};
		for (const entry of snapshot.generators) {
			compare('generator', entry.uri, entry.file?.name.trim());
		}
		for (const entry of snapshot.fileGenerators) {
			compare('fileGenerator', entry.uri, entry.file?.name.trim());
		}
		for (const key of [...this.generatorNames.keys()]) {
			if (!seen.has(key)) {
				this.generatorNames.delete(key);
			}
		}
		if (renames.length > 0) {
			await this.offer(renames);
		}
	}

	/**
	 * The edit that keeps the projects in step with `.td` files that are about
	 * to be renamed or moved (alone or with their folder): a project lists its
	 * tables by path.
	 */
	public async projectPathEdit(files: readonly { oldUri: vscode.Uri; newUri: vscode.Uri }[]): Promise<vscode.WorkspaceEdit> {
		const edit = new vscode.WorkspaceEdit();
		if (followMode() === 'never') {
			return edit;
		}
		const snapshot = await this.index.snapshot();
		const relative = (uri: vscode.Uri) => vscode.workspace.asRelativePath(uri, false);
		/** Old path -> new path of every table file that moves. */
		const moved = new Map<string, string>();
		for (const { oldUri, newUri } of files) {
			if (!vscode.workspace.getWorkspaceFolder(oldUri) || !vscode.workspace.getWorkspaceFolder(newUri)) {
				continue;
			}
			const from = relative(oldUri);
			const to = relative(newUri);
			for (const entry of snapshot.tables) {
				if (entry.relativePath === from) {
					moved.set(from, to);
				} else if (entry.relativePath.startsWith(`${from}/`)) {
					// The file moves along with a folder above it.
					moved.set(entry.relativePath, path.posix.join(to, entry.relativePath.slice(from.length + 1)));
				}
			}
		}
		if (moved.size === 0) {
			return edit;
		}
		for (const project of snapshot.projects) {
			let text = project.text;
			for (const [from, to] of moved) {
				text = withTablePath(text, from, to) ?? text;
			}
			if (text !== project.text) {
				replaceLines(edit, project.uri, lineEdits(project.text, text));
				const open = vscode.workspace.textDocuments.find((document) => document.uri.toString() === project.uri.toString());
				if (!open?.isDirty) {
					this.projectsToSave.add(project.uri.toString());
				}
			}
		}
		return edit;
	}

	/**
	 * Projects whose paths were changed along with a rename and that had no
	 * unsaved changes before: saved once the rename is through (see
	 * saveFollowedProjects).
	 */
	private readonly projectsToSave = new Set<string>();

	/**
	 * Saves the projects a file rename changed. VS Code applies the edit of a
	 * rename but leaves the file unsaved when it is the only one — and a
	 * project that is not open would then differ from its file without any
	 * editor showing it.
	 */
	public async saveFollowedProjects(): Promise<void> {
		const pending = [...this.projectsToSave];
		this.projectsToSave.clear();
		if (!vscode.workspace.getConfiguration('files').get<boolean>('refactoring.autoSave', true)) {
			return;
		}
		for (const key of pending) {
			const document = vscode.workspace.textDocuments.find((item) => item.uri.toString() === key);
			if (document?.isDirty) {
				await document.save();
			}
		}
	}
}

/** Starts following renames; call once during activation. */
export function registerReferenceFollower(context: vscode.ExtensionContext, index: WorkspaceIndex): void {
	const instance = new ReferenceFollower(index);
	follower = instance;
	// The names as they are now, without announcing anything.
	void instance.generatorsChanged(false);
	context.subscriptions.push(
		index.onDidChange((changed) => {
			if (changed.has('tdgen') || changed.has('filegen')) {
				void instance.generatorsChanged(true);
			}
		}),
		vscode.workspace.onWillRenameFiles((event) => {
			// Part of the rename itself: its undo takes the paths back too.
			event.waitUntil(instance.projectPathEdit(event.files));
		}),
		vscode.workspace.onDidRenameFiles(() => void instance.saveFollowedProjects()),
		{
			dispose: () => {
				follower = undefined;
			},
		},
	);
}
