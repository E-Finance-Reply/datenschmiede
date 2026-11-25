import * as vscode from 'vscode';
import { ParseError } from './tomlUtil';
import { fullDocumentRange, getNonce, uiLanguage } from './util';

/**
 * What the three custom editors (.td, .tdproject, .lkp) do identically around
 * their webview: the HTML shell, turning a parse error into a message and
 * writing the state of the form back into the document.
 */

/** Localized "Line x, column y: message" text of a parse error; anything else as its plain text. */
export function formatParseError(err: unknown): string {
	if (!(err instanceof ParseError)) {
		return String(err);
	}
	if (err.line !== undefined && err.column !== undefined) {
		return vscode.l10n.t('Line {0}, column {1}: {2}', err.line, err.column, err.rawMessage);
	}
	return err.rawMessage;
}

/** Replaces the whole document with `newText` via a workspace edit (keeps undo working). */
export function replaceDocumentText(document: vscode.TextDocument, newText: string): Thenable<boolean> {
	const edit = new vscode.WorkspaceEdit();
	edit.replace(document.uri, fullDocumentRange(document), newText);
	return vscode.workspace.applyEdit(edit);
}

/**
 * Builds the webview HTML shell: a Content Security Policy with a nonce per
 * load, the two stylesheets and the unbundled scripts of `media/` in the given
 * order. `images` additionally allows images of the extension (the icons of the
 * project editor).
 */
export function editorHtml(
	webview: vscode.Webview,
	extensionUri: vscode.Uri,
	options: { title: string; scripts: string[]; images?: boolean },
): string {
	const nonce = getNonce();
	const mediaUri = (file: string) => webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', file));
	const imageSource = options.images ? ` img-src ${webview.cspSource};` : '';
	const scriptTags = options.scripts
		.map((file) => `\t<script nonce="${nonce}" src="${mediaUri(file)}"></script>`)
		.join('\n');

	return /* html */ `<!DOCTYPE html>
<html lang="${uiLanguage()}">
<head>
	<meta charset="UTF-8" />
	<meta
		http-equiv="Content-Security-Policy"
		content="default-src 'none';${imageSource} style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource}; script-src 'nonce-${nonce}';"
	/>
	<link href="${mediaUri('main.css')}" rel="stylesheet" />
	<link href="${mediaUri('codicon.css')}" rel="stylesheet" />
	<title>${options.title}</title>
</head>
<body>
	<div id="app"></div>
${scriptTags}
</body>
</html>`;
}
