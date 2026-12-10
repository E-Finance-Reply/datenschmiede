import * as vscode from 'vscode';
import { TableEditorProvider } from './table/editorProvider';
import { ProjectEditorProvider } from './project/editorProvider';
import { LookupEditorProvider } from './lookup/editorProvider';
import { SetEditorProvider } from './setop/editorProvider';
import { newSetCommand } from './setop/commands/newSet';
import { GeneratorNotebook } from './generator/notebook';
import { FileGeneratorNotebook } from './filegen/notebook';
import { WorkspaceDiagnostics } from './diagnostics';
import { newTableCommand } from './table/commands/newTable';
import { previewFileCommand } from './table/commands/previewFile';
import { registerPreviewDocuments } from './table/previewDocument';
import { newProjectCommand } from './project/commands/newProject';
import { newLookupCommand } from './lookup/commands/newLookup';
import { importLookupCsvCommand } from './lookup/commands/importLookupCsv';
import { newGeneratorCommand } from './generator/commands/newGenerator';
import { newFileGeneratorCommand } from './filegen/commands/newFileGenerator';
import { selectPythonInterpreterCommand } from './project/commands/selectPythonInterpreter';
import { generateWithProjectPickCommand } from './project/commands/generateWithProjectPick';
import { copyCommandLineCommand } from './project/commands/copyCommandLine';
import { runGenerationCommand } from './project/run';
import { checkPython310Available } from './project/python';
import { disposeOutputChannel } from './outputChannel';
import { WorkspaceIndex } from './workspaceIndex';
import { registerSidebar } from './sidebar/views';
import { registerSidebarCommands, toUri } from './sidebar/commands';
import { registerReferenceCommands } from './refs/commands';
import { registerReferenceFollower } from './refs/follow';
import { copyBigQuerySchemaQueryCommand, importTablesCommand } from './import/commands/importTables';
import { useTranslator } from './l10n';

/**
 * Extension entry point: wires up the four custom editors (.td, .tdset,
 * .tdproject, .lkp), the generator notebooks (.tdgen, .filegen), workspace-wide
 * diagnostics and the `datenschmiede.*` commands. Everything registered here is pushed onto
 * `context.subscriptions` so VS Code disposes it on deactivation.
 */
export function activate(context: vscode.ExtensionContext): void {
	// The checks and the plan building run without VS Code and translate
	// through src/l10n.ts — inside the editor that is VS Code's own bundle.
	useTranslator((message, ...args) => vscode.l10n.t(message, ...args));

	// Shared workspace index (ONE set of file watchers, ONE parse cache) used by
	// diagnostics, the table editor, the set operation editor and the project
	// editor — see workspaceIndex.ts.
	const index = new WorkspaceIndex();
	context.subscriptions.push(index);

	context.subscriptions.push(TableEditorProvider.register(context, index));
	context.subscriptions.push(SetEditorProvider.register(context, index));
	context.subscriptions.push(ProjectEditorProvider.register(context, index));
	context.subscriptions.push(LookupEditorProvider.register(context));
	context.subscriptions.push(GeneratorNotebook.register(context));
	context.subscriptions.push(FileGeneratorNotebook.register(context));
	// The sidebar's five views (projects, schema, set operations, lookup lists,
	// generators) - read-only views of the same index.
	registerSidebar(context, index);
	registerSidebarCommands(context);
	// Names and what refers to them: rename, usages, delete — and following a
	// rename that happened in an editor (see refs/).
	registerReferenceCommands(context, index);
	registerReferenceFollower(context, index);
	// Background validation of every file in the workspace, opened or not.
	context.subscriptions.push(WorkspaceDiagnostics.register(context, index));
	// The shared "Datenschmiede" output channel (run logs, Python tracebacks).
	context.subscriptions.push({ dispose: disposeOutputChannel });

	// Every command that acts on a file goes through toUri: the explorer hands
	// over a URI, a sidebar entry itself, the Command Palette nothing.
	const onFile = (command: (target?: vscode.Uri) => Promise<void>) => (argument: unknown) => command(toUri(argument));
	context.subscriptions.push(
		vscode.commands.registerCommand('datenschmiede.newTable', onFile(newTableCommand)),
		vscode.commands.registerCommand('datenschmiede.newSet', onFile(newSetCommand)),
		vscode.commands.registerCommand('datenschmiede.newProject', onFile(newProjectCommand)),
		vscode.commands.registerCommand('datenschmiede.newLookup', onFile(newLookupCommand)),
		vscode.commands.registerCommand('datenschmiede.importLookupCsv', onFile(importLookupCsvCommand)),
		vscode.commands.registerCommand('datenschmiede.newGenerator', onFile(newGeneratorCommand)),
		vscode.commands.registerCommand('datenschmiede.newFileGenerator', onFile(newFileGeneratorCommand)),
	);
	context.subscriptions.push(
		vscode.commands.registerCommand('datenschmiede.selectPythonInterpreter', selectPythonInterpreterCommand),
	);
	context.subscriptions.push(
		vscode.commands.registerCommand('datenschmiede.runGeneration', (argument: unknown) =>
			runGenerationCommand(context, toUri(argument)),
		),
	);
	// Play button in the title bar of the table editor and of the set operation
	// editor — mirrors the project editor's run button (see contributes.menus in
	// package.json). Its result opens as a virtual, read-only document (see
	// table/previewDocument.ts).
	context.subscriptions.push(registerPreviewDocuments());
	context.subscriptions.push(
		vscode.commands.registerCommand('datenschmiede.previewFile', (argument: unknown) =>
			previewFileCommand(context, index, toUri(argument)),
		),
	);
	// Tables from what already describes tables: an SQL script, a schema export,
	// data files (see import/commands/importTables.ts).
	context.subscriptions.push(
		vscode.commands.registerCommand('datenschmiede.importTables', (argument: unknown) =>
			importTablesCommand(context, index, toUri(argument)),
		),
		vscode.commands.registerCommand('datenschmiede.copyBigQuerySchemaQuery', async () => {
			if (await copyBigQuerySchemaQueryCommand()) {
				void vscode.window.showInformationMessage(
					vscode.l10n.t('The query is on the clipboard. Run it in BigQuery, save the result as CSV or JSON, then open the saved file here.'),
				);
			}
		}),
	);
	// Command Palette variant: works without an open project editor by asking
	// which .tdproject to run first.
	context.subscriptions.push(
		vscode.commands.registerCommand('datenschmiede.generateTestData', () =>
			generateWithProjectPickCommand(context, index),
		),
	);

	// The call that generates a project without the editor (see src/cli).
	context.subscriptions.push(
		vscode.commands.registerCommand('datenschmiede.copyCommandLine', (argument: unknown) =>
			copyCommandLineCommand(context, toUri(argument)),
		),
	);

	// Best-effort, fire-and-forget — see project/python.ts#checkPython310Available.
	void checkPython310Available();
}

export function deactivate(): void {}
