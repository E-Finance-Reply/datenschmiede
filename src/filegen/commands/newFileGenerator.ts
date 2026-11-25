import * as vscode from 'vscode';
import { createEmptyFileGeneratorFile } from '../model';
import { serializeFileGenerator } from '../toml';
import { FILEGEN_NOTEBOOK_TYPE } from '../notebook';
import { createNewFile } from '../../newFile';

/** "New File Generator…" command: creates a `.filegen` file with a working skeleton and opens it in the notebook editor. */
export function newFileGeneratorCommand(target?: vscode.Uri): Promise<void> {
	return createNewFile(target, {
		title: vscode.l10n.t('New File Generator'),
		prompt: vscode.l10n.t('File generator name'),
		placeHolder: 'csv_with_header',
		extension: '.filegen',
		content: (name) => serializeFileGenerator(createEmptyFileGeneratorFile(name)),
		editor: FILEGEN_NOTEBOOK_TYPE,
	});
}
