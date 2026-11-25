import * as vscode from 'vscode';
import { createEmptyLookup } from '../model';
import { serializeLookup } from '../csv';
import { LookupEditorProvider } from '../editorProvider';
import { createNewFile } from '../../newFile';

/** "New Lookup List…" command: creates a `.lkp` file with an empty skeleton and opens it in the lookup editor. */
export function newLookupCommand(target?: vscode.Uri): Promise<void> {
	return createNewFile(target, {
		title: vscode.l10n.t('New Lookup List'),
		prompt: vscode.l10n.t('Lookup list name'),
		placeHolder: 'currencies',
		extension: '.lkp',
		// Start with a first value column so the grid is usable right away — the
		// technical column name is deliberately not localized (it is data).
		content: (name) => serializeLookup({ ...createEmptyLookup(name), columns: ['value'] }),
		editor: LookupEditorProvider.viewType,
	});
}
