import * as vscode from 'vscode';
import { createEmptyProject } from '../model';
import { serializeProject } from '../toml';
import { ProjectEditorProvider } from '../editorProvider';
import { createNewFile } from '../../newFile';

/** "New Test Data Project…" command: creates a `.tdproject` file with an empty skeleton and opens it in the project editor. */
export function newProjectCommand(target?: vscode.Uri): Promise<void> {
	return createNewFile(target, {
		title: vscode.l10n.t('New Test Data Project'),
		prompt: vscode.l10n.t('Project name'),
		placeHolder: 'sales-reporting-demo',
		extension: '.tdproject',
		content: (name) => serializeProject(createEmptyProject(name)),
		editor: ProjectEditorProvider.viewType,
	});
}
