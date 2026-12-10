import * as vscode from 'vscode';
import * as path from 'path';
import { encodeUtf8 } from './encoding';

/** Upper bound of an exported diagram, in characters — a few hundred tables with all their columns stay far below it. */
const MAX_DIAGRAM_SVG_LENGTH = 20_000_000;

/**
 * Saves a diagram a webview drew (see sceneAsSvg in media/diagram.js) as an
 * SVG file — next to the document it shows by default, wherever the user
 * says. Shared by the editors that have a diagram tab (project, chain).
 *
 * The text comes from the webview, so it is looked at before it is written:
 * it has to be the SVG document that function produces, and of a size a
 * diagram can have.
 *
 * @param suffix What the default file name appends to the name of the document (`-er` for a project's ER diagram).
 */
export async function saveDiagram(document: vscode.TextDocument, svg: unknown, suffix: string): Promise<void> {
	if (typeof svg !== 'string' || svg.length > MAX_DIAGRAM_SVG_LENGTH || !/^<\?xml [^>]*\?>\s*<svg[\s>]/.test(svg)) {
		return;
	}
	const name = path.basename(document.uri.fsPath, path.extname(document.uri.fsPath));
	const target = await vscode.window.showSaveDialog({
		title: vscode.l10n.t('Save Diagram'),
		defaultUri: vscode.Uri.joinPath(document.uri, '..', `${name}${suffix}.svg`),
		filters: { [vscode.l10n.t('SVG image')]: ['svg'] },
	});
	if (!target) {
		return;
	}
	try {
		await vscode.workspace.fs.writeFile(target, encodeUtf8(svg));
	} catch (err) {
		void vscode.window.showErrorMessage(
			vscode.l10n.t('The diagram could not be saved: {0}', err instanceof Error ? err.message : String(err)),
		);
		return;
	}
	const open = vscode.l10n.t('Open');
	const choice = await vscode.window.showInformationMessage(
		vscode.l10n.t('Diagram saved: {0}', vscode.workspace.asRelativePath(target)),
		open,
	);
	if (choice === open) {
		await vscode.commands.executeCommand('vscode.open', target);
	}
}
