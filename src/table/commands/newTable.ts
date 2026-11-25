import * as vscode from 'vscode';
import { createEmptyTable } from '../model';
import { serializeTable } from '../toml';
import { TableEditorProvider } from '../editorProvider';
import { createNewFile } from '../../newFile';

/** "New Table…" command: creates a `.td` file with an empty skeleton and opens it in the table editor. */
export function newTableCommand(target?: vscode.Uri): Promise<void> {
	return createNewFile(target, {
		title: vscode.l10n.t('New Table'),
		prompt: vscode.l10n.t('Table name'),
		placeHolder: 'customers',
		extension: '.td',
		content: (name) => serializeTable(createEmptyTable(name)),
		editor: TableEditorProvider.viewType,
	});
}
