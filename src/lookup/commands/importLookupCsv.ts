import * as vscode from 'vscode';
import * as path from 'path';
import { createEmptyLookup } from '../model';
import { serializeLookup } from '../csv';
import { LookupEditorProvider } from '../editorProvider';
import { askLookupImport } from '../importFlow';
import { createNewFile } from '../../newFile';

/**
 * "New Lookup List from CSV…": makes a `.lkp` file out of a delimited file —
 * its columns, its rows, and weights from a column of it or from how often
 * each row occurs.
 *
 * Started on a `.csv` file in the explorer, that file is the source and the new
 * list lands beside it; started anywhere else, the file is asked for.
 */
export async function importLookupCsvCommand(target?: vscode.Uri): Promise<void> {
	const source = target && /\.(csv|tsv|txt)$/i.test(target.path) ? target : undefined;
	const folder = target && !source ? target : vscode.workspace.workspaceFolders?.[0]?.uri;
	const imported = await askLookupImport(source, folder);
	if (!imported) {
		return;
	}
	const stem = path.posix.basename(imported.file.path).replace(/\.[^.]+$/, '');
	await createNewFile(target, {
		title: vscode.l10n.t('New Lookup List'),
		prompt: vscode.l10n.t('Lookup list name'),
		placeHolder: stem,
		value: stem,
		extension: '.lkp',
		content: (name) => serializeLookup({ ...createEmptyLookup(name), columns: imported.columns, rows: imported.rows }),
		editor: LookupEditorProvider.viewType,
	});
}
