import * as vscode from 'vscode';
import { createEmptyGeneratorFile } from '../model';
import { serializeGenerator } from '../toml';
import { GENERATOR_NOTEBOOK_TYPE } from '../notebook';
import { createNewFile } from '../../newFile';

/** "New Generator…" command: creates a `.tdgen` file with example code cells and opens it in the generator notebook. */
export function newGeneratorCommand(target?: vscode.Uri): Promise<void> {
	return createNewFile(target, {
		title: vscode.l10n.t('New Generator'),
		prompt: vscode.l10n.t('Generator name'),
		placeHolder: 'my_generator',
		extension: '.tdgen',
		content: (name) => serializeGenerator(createEmptyGeneratorFile(name)),
		editor: GENERATOR_NOTEBOOK_TYPE,
	});
}
