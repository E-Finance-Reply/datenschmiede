import * as vscode from 'vscode';
import * as path from 'path';

/** Generates a random nonce for the webview's Content Security Policy. */
export function getNonce(): string {
	let text = '';
	const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
	for (let i = 0; i < 32; i++) {
		text += possible.charAt(Math.floor(Math.random() * possible.length));
	}
	return text;
}

/** Language of the webviews and of the notebook hints: German in a German VS Code, English otherwise. */
export function uiLanguage(): 'de' | 'en' {
	return vscode.env.language.toLowerCase().startsWith('de') ? 'de' : 'en';
}

/** Range covering the whole document (used to replace its text wholesale). */
export function fullDocumentRange(document: vscode.TextDocument): vscode.Range {
	const lastLine = document.lineCount - 1;
	return new vscode.Range(0, 0, lastLine, document.lineAt(lastLine).text.length);
}

/** Returns whether the given URI points at an existing file or folder. */
export async function fileExists(uri: vscode.Uri): Promise<boolean> {
	try {
		await vscode.workspace.fs.stat(uri);
		return true;
	} catch {
		return false;
	}
}

/**
 * Opens a file that a description links relatively (see renderMarkdownInline in
 * media/common.js). The target is resolved against the folder of the file
 * showing the description, so `../../lookups/laender.lkp` works exactly as
 * written — a webview cannot do this itself, as it knows neither the document
 * nor the file system. Each file opens in its own editor, which for `.td`,
 * `.tdset`, `.tdproject`, `.lkp`, `.tdgen` and `.filegen` is the matching
 * visual one.
 *
 * A missing target is reported instead of being swallowed: a typo in a
 * description would otherwise look like a link that simply does nothing.
 *
 * The description is text from a workspace file, so its links open files of
 * the workspace and nothing else on the machine: a target that leaves every
 * workspace folder (`../../../somewhere/else`) is refused. A document opened
 * without a folder has no such boundary.
 */
export async function openRelativeLink(documentUri: vscode.Uri, target: string): Promise<void> {
	// Anchors and query strings belong to web links; for a file they are noise.
	const relative = target.trim().split('#')[0].split('?')[0].trim();
	if (!relative) {
		return;
	}
	const joined = vscode.Uri.joinPath(documentUri, '..', relative);
	// Normalized the way the file system reads the path (on Windows a backslash
	// separates folders too), so the check below and the file that opens are
	// the same place.
	const uri = joined.scheme === 'file' ? vscode.Uri.file(path.normalize(joined.fsPath)) : joined;
	if (vscode.workspace.getWorkspaceFolder(documentUri) && !vscode.workspace.getWorkspaceFolder(uri)) {
		void vscode.window.showWarningMessage(
			vscode.l10n.t(
				'"{0}" lies outside the workspace — a link in a description only opens files of the workspace.',
				relative,
			),
		);
		return;
	}
	if (!(await fileExists(uri))) {
		void vscode.window.showWarningMessage(
			vscode.l10n.t('"{0}" was not found — the link points at a file that does not exist.', relative),
		);
		return;
	}
	await vscode.commands.executeCommand('vscode.open', uri);
}
