import * as vscode from 'vscode';
import { readFileText } from '../table/repository';
import { ChainItem, readChainItem, sortByPath } from '../workspace/items';

/**
 * A `.tdchain` file in the workspace, read raw and parsed — the chain
 * counterpart to TableEntry in table/repository.ts. Basis for the chain picker
 * of the project editor and for building the generator run's plan.
 */
export interface ChainEntry extends ChainItem {
	uri: vscode.Uri;
}

/** Builds the entry for a `.tdchain` file from its raw text (`text: null` = unreadable) — see buildTableEntry. */
export function buildChainEntry(uri: vscode.Uri, relativePath: string, text: string | null): ChainEntry {
	return { uri, ...readChainItem(relativePath, text) };
}

/**
 * Reads and parses every `.tdchain` file in the workspace (including unsaved
 * contents of open editors) — used by the generator run. For the chains needed
 * continuously, the workspace index (src/workspaceIndex.ts) keeps a shared cache.
 */
export async function listChains(): Promise<ChainEntry[]> {
	const uris = await vscode.workspace.findFiles('**/*.tdchain', '**/node_modules/**');
	return sortByPath(
		await Promise.all(
			uris.map(async (uri): Promise<ChainEntry> => {
				const relativePath = vscode.workspace.asRelativePath(uri, false);
				const text = await readFileText(uri).catch(() => null);
				return buildChainEntry(uri, relativePath, text);
			}),
		),
	);
}
