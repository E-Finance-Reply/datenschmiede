import * as vscode from 'vscode';
import { createEmptySet } from '../model';
import { serializeSet } from '../toml';
import { SetEditorProvider } from '../editorProvider';
import { createNewFile } from '../../newFile';

/** "New Set Operation…" command: creates a `.tdset` file with an empty skeleton and opens it in the set operation editor. */
export function newSetCommand(target?: vscode.Uri): Promise<void> {
	return createNewFile(target, {
		title: vscode.l10n.t('New Set Operation'),
		prompt: vscode.l10n.t('Name of the set operation'),
		placeHolder: 'all_partners',
		extension: '.tdset',
		content: (name) => serializeSet(createEmptySet(name)),
		editor: SetEditorProvider.viewType,
	});
}
