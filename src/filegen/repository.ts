import * as vscode from 'vscode';
import { readFileText } from '../table/repository';
import { FileGeneratorItem, readFileGeneratorItem, sortByPath } from '../workspace/items';

/** A `.filegen` file in the workspace (counterpart to GeneratorEntry in generator/repository.ts). */
export interface FileGeneratorEntry extends FileGeneratorItem {
	uri: vscode.Uri;
}

/** Parses one `.filegen` file into a {@link FileGeneratorEntry}, capturing parse errors instead of throwing. */
export function buildFileGeneratorEntry(
	uri: vscode.Uri,
	relativePath: string,
	text: string | null,
): FileGeneratorEntry {
	return { uri, ...readFileGeneratorItem(relativePath, text) };
}

/** Reads all `.filegen` files of the workspace (used by the generator run and the preview). */
export async function listFileGenerators(): Promise<FileGeneratorEntry[]> {
	const uris = await vscode.workspace.findFiles('**/*.filegen', '**/node_modules/**');
	return sortByPath(
		await Promise.all(
			uris.map(async (uri): Promise<FileGeneratorEntry> => {
				const relativePath = vscode.workspace.asRelativePath(uri, false);
				const text = await readFileText(uri).catch(() => null);
				return buildFileGeneratorEntry(uri, relativePath, text);
			}),
		),
	);
}
