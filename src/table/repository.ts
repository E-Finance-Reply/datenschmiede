import * as vscode from 'vscode';
import { decodeUtf8 } from '../encoding';
import { TableItem, readTableItem, sortByPath } from '../workspace/items';

/**
 * A `.td` file in the workspace, read raw and parsed — the shared basis for
 * everything that scans the workspace for tables: the FK "referenced
 * table"/"referenced column" pickers in the table editor (see toTableOptions in
 * workspace/items.ts), the project editor's table picker (grouped by schema)
 * and the FK dependency resolution there (which needs the full columns
 * including `fk`/`fk_table`, not just their names).
 */
export interface TableEntry extends TableItem {
	/** Absolute URI of the file — for opening it (e.g. from the project editor's table picker) or re-reading it. */
	uri: vscode.Uri;
}

/**
 * Reads a file's contents — preferring an already open, possibly unsaved
 * editor buffer over the copy on disk. Files on disk are decoded as UTF-8 (see
 * src/encoding.ts); for open documents VS Code has decoded them already, which
 * the `files.encoding` default contributed for the project languages pins to
 * UTF-8 as well (see package.json → configurationDefaults).
 */
export async function readFileText(uri: vscode.Uri): Promise<string> {
	const openDocument = vscode.workspace.textDocuments.find((doc) => doc.uri.toString() === uri.toString());
	if (openDocument) {
		return openDocument.getText();
	}
	const bytes = await vscode.workspace.fs.readFile(uri);
	return decodeUtf8(bytes);
}

/**
 * Builds the entry for a `.td` file from its raw text — `text: null` stands for
 * an unreadable file (see readTableItem). Shared basis for listTables and the
 * workspace index (src/workspaceIndex.ts).
 */
export function buildTableEntry(uri: vscode.Uri, relativePath: string, text: string | null): TableEntry {
	return { uri, ...readTableItem(relativePath, text) };
}

/**
 * Reads and parses every `.td` file in the workspace. For open, unsaved files
 * the current editor contents are read instead of the version on disk (see
 * readFileText). Files with broken TOML still end up in the list (with
 * `table: null`) so they stay visible, e.g. in the project table tree, instead
 * of silently disappearing.
 *
 * For the lists needed continuously (diagnostics, editor webviews) the
 * workspace index (src/workspaceIndex.ts) keeps a shared cache — this function
 * remains for one-off commands (generator run, preview).
 */
export async function listTables(): Promise<TableEntry[]> {
	const uris = await vscode.workspace.findFiles('**/*.td', '**/node_modules/**');
	return sortByPath(
		await Promise.all(
			uris.map(async (uri): Promise<TableEntry> => {
				const relativePath = vscode.workspace.asRelativePath(uri, false);
				const text = await readFileText(uri).catch(() => null);
				return buildTableEntry(uri, relativePath, text);
			}),
		),
	);
}
