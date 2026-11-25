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
	/** Name the input starts with — for a file made from something that has a name already. */
	value?: string;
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
	let folder = await clickedFolder(target);
	if (!folder) {
		if (!vscode.workspace.workspaceFolders?.length) {
			void vscode.window.showErrorMessage(
				vscode.l10n.t('Please open a folder first, or pick a target folder in the Explorer.'),
			);
			return;
		}
		folder = await chooseFolder(kind);
		if (!folder) {
			return;
		}
	}

	const input = await vscode.window.showInputBox({
		title: kind.title,
		prompt: kind.prompt,
		placeHolder: kind.placeHolder,
		value: kind.value,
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
 * The folder the command was started on: the folder right-clicked in the
 * explorer, or the folder of the file that was clicked (in the explorer or in
 * the sidebar). `undefined` when it was started without one, or on something
 * that is gone by now.
 */
async function clickedFolder(target: vscode.Uri | undefined): Promise<vscode.Uri | undefined> {
	if (!target) {
		return undefined;
	}
	try {
		const stat = await vscode.workspace.fs.stat(target);
		return stat.type & vscode.FileType.Directory ? target : vscode.Uri.joinPath(target, '..');
	} catch {
		return undefined;
	}
}

/** Upper bound of the files looked at to find the folders of a kind — far more than a workspace has. */
const FOLDER_SCAN_LIMIT = 2000;

/**
 * The folder for a file created without a place to put it (Command Palette,
 * title bar of a sidebar view, the link in an empty view).
 *
 * Offers the folders that already hold files of this kind, the most used
 * first, then the workspace folders, then any other folder. Where there is
 * only one place to offer — an empty workspace, or one that keeps all its
 * tables in a single folder — it is taken without asking.
 *
 * @returns The folder, or `undefined` when the question was dismissed.
 */
async function chooseFolder(kind: NewFileKind): Promise<vscode.Uri | undefined> {
	const roots = vscode.workspace.workspaceFolders ?? [];
	const files = await vscode.workspace.findFiles(`**/*${kind.extension}`, undefined, FOLDER_SCAN_LIMIT);
	const used = new Map<string, { uri: vscode.Uri; count: number }>();
	for (const file of files) {
		const uri = vscode.Uri.joinPath(file, '..');
		const entry = used.get(uri.toString());
		if (entry) {
			entry.count++;
		} else {
			used.set(uri.toString(), { uri, count: 1 });
		}
	}

	interface FolderItem extends vscode.QuickPickItem {
		uri?: vscode.Uri;
	}
	const items: FolderItem[] = [...used.values()]
		.map((entry) => ({ ...entry, path: folderLabel(entry.uri) }))
		.sort((a, b) => b.count - a.count || a.path.localeCompare(b.path))
		.map((entry) => ({ label: entry.path, description: `${entry.count} × ${kind.extension}`, uri: entry.uri }));
	for (const root of roots) {
		if (!used.has(root.uri.toString())) {
			items.push({ label: folderLabel(root.uri), description: vscode.l10n.t('Workspace folder'), uri: root.uri });
		}
	}
	if (items.length === 1) {
		return items[0].uri;
	}

	const other: FolderItem = { label: vscode.l10n.t('Choose another folder…') };
	const picked = await vscode.window.showQuickPick<FolderItem>(
		[...items, { label: '', kind: vscode.QuickPickItemKind.Separator }, other],
		{ title: kind.title, placeHolder: vscode.l10n.t('Folder for the new file') },
	);
	if (picked !== other) {
		return picked?.uri;
	}
	const chosen = await vscode.window.showOpenDialog({
		canSelectFiles: false,
		canSelectFolders: true,
		canSelectMany: false,
		defaultUri: roots[0]?.uri,
		openLabel: vscode.l10n.t('Select Folder'),
	});
	return chosen?.[0];
}

/**
 * How a folder is called in the choice: its path below the workspace folder,
 * and the name of the workspace folder for that folder itself (whose relative
 * path would be empty).
 */
function folderLabel(uri: vscode.Uri): string {
	const root = vscode.workspace.getWorkspaceFolder(uri);
	if (!root) {
		return uri.fsPath;
	}
	const many = (vscode.workspace.workspaceFolders?.length ?? 0) > 1;
	if (root.uri.toString() === uri.toString()) {
		return root.name;
	}
	return vscode.workspace.asRelativePath(uri, many);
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
