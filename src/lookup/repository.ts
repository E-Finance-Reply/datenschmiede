import * as vscode from 'vscode';
import { readFileText } from '../table/repository';
import { LookupItem, readLookupItem, sortByPath } from '../workspace/items';

/**
 * A `.lkp` file in the workspace, read raw and parsed — the lookup list
 * counterpart to TableEntry in table/repository.ts. Basis for the lookup
 * generator (picker + validation in the table editor) and for building the
 * generator run's plan.
 */
export interface LookupEntry extends LookupItem {
	uri: vscode.Uri;
}

/** Builds the entry for a `.lkp` file from its raw text (`text: null` = unreadable) — see buildTableEntry. */
export function buildLookupEntry(uri: vscode.Uri, relativePath: string, text: string | null): LookupEntry {
	return { uri, ...readLookupItem(relativePath, text) };
}

/**
 * Reads and parses every `.lkp` file in the workspace (including unsaved
 * contents of open editors). For the lists needed continuously, the workspace
 * index (src/workspaceIndex.ts) keeps a shared cache.
 */
export async function listLookups(): Promise<LookupEntry[]> {
	const uris = await vscode.workspace.findFiles('**/*.lkp', '**/node_modules/**');
	return sortByPath(
		await Promise.all(
			uris.map(async (uri): Promise<LookupEntry> => {
				const relativePath = vscode.workspace.asRelativePath(uri, false);
				const text = await readFileText(uri).catch(() => null);
				return buildLookupEntry(uri, relativePath, text);
			}),
		),
	);
}
