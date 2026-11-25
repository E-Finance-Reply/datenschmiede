import * as vscode from 'vscode';

/**
 * Commands that act on one file of the sidebar (or of the explorer): open it as
 * text, show it in the explorer. A command started from a tree view gets the
 * tree's own entry as its argument, one started from the explorer a URI — see
 * {@link toUri}, which every command that can be started from both goes
 * through.
 */

/**
 * The file a command was started on: the URI itself (explorer, keyboard), or
 * the URI of the sidebar entry it was started from. `undefined` when it was
 * started without one — from the Command Palette, say.
 */
export function toUri(argument: unknown): vscode.Uri | undefined {
	if (argument instanceof vscode.Uri) {
		return argument;
	}
	const uri = (argument as { uri?: unknown } | undefined)?.uri;
	return uri instanceof vscode.Uri ? uri : undefined;
}

/** Registers the commands of this file; call once during activation. */
export function registerSidebarCommands(context: vscode.ExtensionContext): void {
	context.subscriptions.push(
		vscode.commands.registerCommand('datenschmiede.openAsText', async (argument: unknown) => {
			const uri = toUri(argument);
			if (uri) {
				// "default" is VS Code's own text editor, whatever editor the file
				// type would open in.
				await vscode.commands.executeCommand('vscode.openWith', uri, 'default');
			}
		}),
		vscode.commands.registerCommand('datenschmiede.revealInExplorer', async (argument: unknown) => {
			const uri = toUri(argument);
			if (uri) {
				await vscode.commands.executeCommand('revealInExplorer', uri);
			}
		}),
	);
}
