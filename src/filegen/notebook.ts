import * as vscode from 'vscode';
import { FileGeneratorFile, createEmptyFileGeneratorFile } from './model';
import { parseFileGeneratorText, serializeFileGenerator } from './toml';
import { FileGenCellRole, FileGenCellSpec, cellsToFileGen, fileGenToCells } from './notebookCells';
import { decodeUtf8, encodeUtf8 } from '../encoding';
import { NotebookKernelController, ROLE_KEY } from '../notebookKernel';
import { uiLanguage } from '../util';

/** Notebook type of the file generator editor (see `contributes.notebooks` in package.json). */
export const FILEGEN_NOTEBOOK_TYPE = 'datenschmiede-filegen';

/**
 * The file generator notebook: `.filegen` files open as a native VS Code
 * notebook (markdown header, settings cell, scratch cell, the write cell — for
 * the mapping see filegen/notebookCells.ts). Like the generator notebook it
 * runs its cells in a persistent Python process per notebook (see
 * notebookKernel.ts), so a test frame built in the scratch cell is still there
 * when the write cell runs.
 */
export class FileGeneratorNotebook {
	public static register(context: vscode.ExtensionContext): vscode.Disposable {
		return vscode.Disposable.from(
			vscode.workspace.registerNotebookSerializer(FILEGEN_NOTEBOOK_TYPE, new FileGeneratorNotebookSerializer(), {
				transientOutputs: true,
			}),
			new NotebookKernelController(context, {
				controllerId: 'datenschmiede-filegen-kernel',
				notebookType: FILEGEN_NOTEBOOK_TYPE,
				logName: 'File generator notebook',
			}),
		);
	}
}

/** Translates between the `.filegen` TOML on disk and the notebook's cells. */
class FileGeneratorNotebookSerializer implements vscode.NotebookSerializer {
	public deserializeNotebook(content: Uint8Array): vscode.NotebookData {
		const text = decodeUtf8(content);
		// Broken TOML throws — VS Code surfaces the error, and the file can be
		// repaired via "Reopen Editor With… > Text Editor".
		const file = parseFileGeneratorText(text);

		const cells = fileGenToCells(file, uiLanguage()).map((cell) => {
			const data = new vscode.NotebookCellData(
				cell.kind === 'markdown' ? vscode.NotebookCellKind.Markup : vscode.NotebookCellKind.Code,
				cell.value,
				cell.language,
			);
			data.metadata = { [ROLE_KEY]: cell.role };
			return data;
		});

		const notebook = new vscode.NotebookData(cells);
		// Fallback state for saving (e.g. the name when the heading is missing).
		notebook.metadata = { previous: file };
		return notebook;
	}

	public serializeNotebook(data: vscode.NotebookData): Uint8Array {
		const previous = (data.metadata?.previous as FileGeneratorFile | undefined) ?? createEmptyFileGeneratorFile();
		const cells: FileGenCellSpec[] = data.cells.map((cell) => ({
			kind: cell.kind === vscode.NotebookCellKind.Markup ? 'markdown' : 'code',
			language: cell.languageId,
			value: cell.value,
			role: ((cell.metadata?.[ROLE_KEY] as FileGenCellRole | undefined) ?? 'extra') as FileGenCellRole,
		}));
		return encodeUtf8(serializeFileGenerator(cellsToFileGen(cells, previous)));
	}
}
