import * as vscode from 'vscode';
import { createEmptyChain } from '../model';
import { serializeChain } from '../toml';
import { ChainEditorProvider } from '../editorProvider';
import { createNewFile } from '../../newFile';

/** "New Chain…" command: creates a `.tdchain` file with its first, still empty step and opens it in the chain editor. */
export function newChainCommand(target?: vscode.Uri): Promise<void> {
	return createNewFile(target, {
		title: vscode.l10n.t('New Chain'),
		prompt: vscode.l10n.t('Chain name'),
		placeHolder: 'private-customer-with-order',
		extension: '.tdchain',
		content: (name) => serializeChain(createEmptyChain(name)),
		editor: ChainEditorProvider.viewType,
	});
}
