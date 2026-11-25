import * as vscode from 'vscode';
import { runCommandLine } from '../../cli/commandLine';
import { activeProjectUri } from '../run';

/**
 * "Copy Command Line" command: puts the call on the clipboard that generates
 * this project without the editor — `node <extension>/dist/cli.js run …` (see
 * src/cli). The path of the installed extension changes with every version, so
 * the editor is the one place that knows it.
 */
export async function copyCommandLineCommand(context: vscode.ExtensionContext, resource?: vscode.Uri): Promise<void> {
	const uri = resource ?? activeProjectUri();
	if (!uri) {
		void vscode.window.showErrorMessage(vscode.l10n.t('Open a test data project (.tdproject) first.'));
		return;
	}
	const cliPath = vscode.Uri.joinPath(context.extensionUri, 'dist', 'cli.js').fsPath;
	const root = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
	await vscode.env.clipboard.writeText(runCommandLine(cliPath, uri.fsPath, root, process.platform));
	void vscode.window.showInformationMessage(
		vscode.l10n.t(
			'The command line is on the clipboard. It generates this project without the editor and needs Node.js; "--help" in place of "run" lists its options.',
		),
	);
}
