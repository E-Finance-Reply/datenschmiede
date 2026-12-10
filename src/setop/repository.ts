import * as vscode from 'vscode';
import { readFileText } from '../table/repository';
import { SetItem, readSetItem, sortByPath } from '../workspace/items';

/** A `.tdset` file in the workspace (counterpart to TableEntry in table/repository.ts). */
export interface SetEntry extends SetItem {
	uri: vscode.Uri;
}

/** Parses one `.tdset` file into a {@link SetEntry}, capturing parse errors instead of throwing. */
export function buildSetEntry(uri: vscode.Uri, relativePath: string, text: string | null): SetEntry {
	return { uri, ...readSetItem(relativePath, text) };
}

/** Reads all `.tdset` files of the workspace (used by the generator run and the preview). */
export async function listSets(): Promise<SetEntry[]> {
	const uris = await vscode.workspace.findFiles('**/*.tdset', '**/node_modules/**');
	return sortByPath(
		await Promise.all(
			uris.map(async (uri): Promise<SetEntry> => {
				const relativePath = vscode.workspace.asRelativePath(uri, false);
				const text = await readFileText(uri).catch(() => null);
				return buildSetEntry(uri, relativePath, text);
			}),
		),
	);
}
