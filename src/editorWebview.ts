import * as vscode from 'vscode';
import { ParseError } from './tomlUtil';
import { fullDocumentRange, getNonce, uiLanguage } from './util';

/**
 * What the four custom editors (.td, .tdset, .tdproject, .lkp) do identically around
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
 * A text with LF line endings, for comparing what a serializer wrote with what
 * a document holds. VS Code rewrites the line breaks of every edit to the
 * document's own, so the document of a file with CRLF endings (a checkout with
 * git's autocrlf, for instance) never holds the serializer's characters — only
 * the same text.
 */
function withLf(text: string): string {
	return text.replace(/\r\n?/g, '\n');
}

/**
 * Tells the changes a custom editor made to its own document from those that
 * came from outside (undo, git, the text editor).
 *
 * The form already shows what it wrote: an own change needs no message back,
 * and sending one would cost cursor, focus and any open dialog. Own changes are
 * recognised by their TEXT rather than by counting them — VS Code may coalesce
 * two overlapping edits (the immediate commit of a select while a debounced
 * commit is still running) into one change event, or report one as two. A
 * counter then drifts: the next own edit is taken for an external change and
 * the form is rebuilt mid-input, or a real external change is swallowed.
 *
 * Texts are compared without regard to their line endings (see withLf): taken
 * literally, no edit of a file with CRLF endings would be recognised as the
 * editor's own, and a field that was only entered and left would rewrite the
 * document.
 */
export class SelfEdits {
	/** The text the webview currently shows, with LF line endings. */
	private webviewText: string;
	/**
	 * Texts (with LF line endings) of own edits that are still in flight. Needed
	 * on top of `webviewText`: when two edits overlap, the intermediate state can
	 * arrive as an event of its own, and that one is ours too even though it is
	 * no longer what the webview shows.
	 */
	private readonly pending = new Set<string>();

	constructor(private readonly document: vscode.TextDocument) {
		this.webviewText = withLf(document.getText());
	}

	/** To be called when the webview is sent the document as it is now. */
	public showsDocument(): void {
		this.webviewText = withLf(this.document.getText());
	}

	/**
	 * Writes the text the form produced into the document — unless the form
	 * already shows exactly this text. The comparison is with the most recent
	 * own text: the document itself lags behind while edits are in flight.
	 */
	public async write(newText: string): Promise<void> {
		const text = withLf(newText);
		if (text === this.webviewText) {
			return;
		}
		this.webviewText = text;
		this.pending.add(text);
		const applied = await replaceDocumentText(this.document, newText);
		if (!applied) {
			// Nothing was written - go back to what is really in the file.
			this.pending.delete(text);
			this.webviewText = withLf(this.document.getText());
		}
	}

	/**
	 * To be asked on every change event of the document: `true` if the change
	 * is the editor's own doing. If not, it came from outside, and whatever was
	 * still queued is void.
	 */
	public isOwnChange(): boolean {
		const text = withLf(this.document.getText());
		if (text === this.webviewText) {
			// The final state landed - anything queued before it is done.
			this.pending.clear();
			return true;
		}
		if (this.pending.has(text)) {
			// An intermediate state: it and everything queued before it are done.
			for (const queued of this.pending) {
				this.pending.delete(queued);
				if (queued === text) {
					break;
				}
			}
			return true;
		}
		this.pending.clear();
		return false;
	}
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
