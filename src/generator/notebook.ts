import * as vscode from 'vscode';
import { GeneratorFile, createEmptyGeneratorFile } from './model';
import { parseGeneratorText, serializeGenerator } from './toml';
import { CellRole, CellSpec, cellsToFile, fileToCells } from './notebookCells';
import { toPlanLookups } from '../project/plan';
import { listLookups } from '../lookup/repository';
import { decodeUtf8, encodeUtf8 } from '../encoding';
import { NotebookKernelController, ROLE_KEY } from '../notebookKernel';
import { uiLanguage } from '../util';

/** Notebook type of the generator editor (see `contributes.notebooks` in package.json). */
export const GENERATOR_NOTEBOOK_TYPE = 'datenschmiede-generator';

/**
 * The generator notebook: `.tdgen` files open as a native VS Code notebook
 * (markdown header, parameters() cell, scratch cell with test values, the four
 * method cells — for the mapping see generator/notebookCells.ts), with real
 * Monaco editors and Python syntax per cell. Its cells run in a persistent
 * Python process per notebook (see notebookKernel.ts).
 */
export class GeneratorNotebook {
	public static register(context: vscode.ExtensionContext): vscode.Disposable {
		return vscode.Disposable.from(
			vscode.workspace.registerNotebookSerializer(GENERATOR_NOTEBOOK_TYPE, new GeneratorNotebookSerializer(), {
				transientOutputs: true,
			}),
			new NotebookKernelController(context, {
				controllerId: 'datenschmiede-generator-kernel',
				notebookType: GENERATOR_NOTEBOOK_TYPE,
				logName: 'Generator notebook',
				lookups: async () => toPlanLookups(await listLookups()),
			}),
		);
	}
}

/** Translates between the `.tdgen` TOML on disk and the notebook's cells. */
class GeneratorNotebookSerializer implements vscode.NotebookSerializer {
	public deserializeNotebook(content: Uint8Array): vscode.NotebookData {
		const text = decodeUtf8(content);
		// Broken TOML throws — VS Code surfaces the error, and the file can be
		// repaired via "Reopen Editor With… > Text Editor"; the exact position
		// is additionally reported in the Problems view.
		const file = parseGeneratorText(text);

		const cells = fileToCells(file, uiLanguage()).map((cell) => {
			const data = new vscode.NotebookCellData(
				cell.kind === 'markdown' ? vscode.NotebookCellKind.Markup : vscode.NotebookCellKind.Code,
				cell.value,
				cell.language,
			);
			data.metadata = { [ROLE_KEY]: cell.role };
			return data;
		});

		const notebook = new vscode.NotebookData(cells);
		// Fallback state for saving: name and parameter list are preserved when
		// the heading is missing or parameters() does not (yet) return a
		// literal.
		notebook.metadata = { previous: file };
		return notebook;
	}

	public serializeNotebook(data: vscode.NotebookData): Uint8Array {
		const previous = (data.metadata?.previous as GeneratorFile | undefined) ?? createEmptyGeneratorFile();
		const cells: CellSpec[] = data.cells.map((cell) => ({
			kind: cell.kind === vscode.NotebookCellKind.Markup ? 'markdown' : 'code',
			language: cell.languageId,
			value: cell.value,
			role: ((cell.metadata?.[ROLE_KEY] as CellRole | undefined) ?? 'extra') as CellRole,
		}));
		const file = cellsToFile(cells, previous);
		return encodeUtf8(serializeGenerator(file));
	}
}
