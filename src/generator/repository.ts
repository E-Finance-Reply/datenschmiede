import * as vscode from 'vscode';
import { readFileText } from '../table/repository';
import { GeneratorItem, readGeneratorItem, sortByPath } from '../workspace/items';

/**
 * A `.tdgen` file in the workspace, read raw and parsed — the custom generator
 * counterpart to TableEntry in table/repository.ts.
 */
export interface GeneratorEntry extends GeneratorItem {
	uri: vscode.Uri;
}

/** Builds the entry for a `.tdgen` file from its raw text (`text: null` = unreadable) — see buildTableEntry. */
export function buildGeneratorEntry(uri: vscode.Uri, relativePath: string, text: string | null): GeneratorEntry {
	return { uri, ...readGeneratorItem(relativePath, text) };
}

/**
 * Reads and parses every `.tdgen` file in the workspace — like
 * table/repository.ts#listTables including the unsaved contents of open
 * editors; files with broken TOML stay in the list (with `file: null`). For the
 * lists needed continuously, the workspace index (src/workspaceIndex.ts) keeps
 * a shared cache.
 */
export async function listGenerators(): Promise<GeneratorEntry[]> {
	const uris = await vscode.workspace.findFiles('**/*.tdgen', '**/node_modules/**');
	return sortByPath(
		await Promise.all(
			uris.map(async (uri): Promise<GeneratorEntry> => {
				const relativePath = vscode.workspace.asRelativePath(uri, false);
				const text = await readFileText(uri).catch(() => null);
				return buildGeneratorEntry(uri, relativePath, text);
			}),
		),
	);
}
