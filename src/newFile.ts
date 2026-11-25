import * as vscode from 'vscode';
import { encodeUtf8 } from './encoding';
import { fileExists } from './util';

/** What a "New …" command knows about the kind of file it creates. */
export interface NewFileKind {
	/** Title and prompt of the name input, already translated. */
	title: string;
	prompt: string;
	/** Example name shown while the input is empty. */
	placeHolder: string;
	/** File extension including the dot, e.g. ".td". */
	extension: string;
	/** Text of the new file for the entered name (without the extension). */
	content: (name: string) => string;
	/** View type of the custom editor, or the notebook type, that opens the new file. */
	editor: string;
}

/**
 * The "New …" commands (table, project, lookup list, generator, file
 * generator): asks for a name, writes the skeleton of that file kind into the
 * target folder and opens it straight away in its editor.
 */
export async function createNewFile(target: vscode.Uri | undefined, kind: NewFileKind): Promise<void> {
	const folder = await resolveTargetFolder(target);
	if (!folder) {
		void vscode.window.showErrorMessage(
			vscode.l10n.t('Please open a folder first, or pick a target folder in the Explorer.'),
		);
		return;
	}

	const input = await vscode.window.showInputBox({
		title: kind.title,
		prompt: kind.prompt,
		placeHolder: kind.placeHolder,
		validateInput: validateNewFileName,
	});
	if (!input) {
		return;
	}

	const fileName = input.trim().endsWith(kind.extension) ? input.trim() : `${input.trim()}${kind.extension}`;
	const fileUri = vscode.Uri.joinPath(folder, fileName);
	if (await fileExists(fileUri)) {
		void vscode.window.showErrorMessage(vscode.l10n.t('"{0}" already exists in this folder.', fileName));
		return;
	}

	const name = fileName.slice(0, -kind.extension.length);
	if (!(await writeNewFile(fileUri, kind.content(name)))) {
		return;
	}
	await vscode.commands.executeCommand('vscode.openWith', fileUri, kind.editor);
}

/**
 * Resolves the target folder: the folder right-clicked in the explorer — or its
 * parent folder if a file was clicked — and otherwise the first workspace
 * folder.
 */
async function resolveTargetFolder(target: vscode.Uri | undefined): Promise<vscode.Uri | undefined> {
	if (target) {
		try {
			const stat = await vscode.workspace.fs.stat(target);
			if (stat.type & vscode.FileType.Directory) {
				return target;
			}
			return vscode.Uri.joinPath(target, '..');
		} catch {
			// Target no longer exists -> fall back to the workspace root.
		}
	}

	if (vscode.workspace.workspaceFolders?.length) {
		return vscode.workspace.workspaceFolders[0].uri;
	}

	return undefined;
}

/**
 * Validation for the name prompt: the typed name becomes a file name directly,
 * so anything a file name cannot contain has to be rejected here rather than
 * surfacing as a raw file-system error afterwards (a `/` would silently mean a
 * subfolder, a `?` fails outright).
 *
 * @returns The message for `validateInput`, or `undefined` when the name is fine.
 */
function validateNewFileName(value: string): string | undefined {
	const name = value.trim();
	if (!name) {
		return vscode.l10n.t('The name must not be empty.');
	}
	// The union of what Windows and POSIX forbid, so a project stays portable.
	const invalid = name.match(/[\\/:*?"<>|]/);
	if (invalid) {
		return vscode.l10n.t('The name must not contain any of these characters: {0}', '\\ / : * ? " < > |');
	}
	// Windows also refuses these device names, with or without an extension.
	if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name)) {
		return vscode.l10n.t('"{0}" is a reserved file name.', name);
	}
	if (name.endsWith('.') || name.endsWith(' ')) {
		return vscode.l10n.t('The name must not end with a dot or a space.');
	}
	return undefined;
}

/**
 * Writes the new file. A failure (no write permission, a path the file system
 * refuses) is reported as a readable message — without this the command would
 * fail with a raw file-system error in a modal "command resulted in an error"
 * dialog.
 *
 * @returns `true` when the file was written.
 */
async function writeNewFile(uri: vscode.Uri, content: string): Promise<boolean> {
	try {
		await vscode.workspace.fs.writeFile(uri, encodeUtf8(content));
		return true;
	} catch (err) {
		const name = uri.path.split('/').pop() ?? uri.fsPath;
		void vscode.window.showErrorMessage(
			vscode.l10n.t('"{0}" could not be created: {1}', name, err instanceof Error ? err.message : String(err)),
		);
		return false;
	}
}
