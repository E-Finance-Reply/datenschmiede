import * as vscode from 'vscode';
import { Table, logicalTableName } from './model';
import { parseTableText } from './toml';
import { ParseError } from '../tomlUtil';
import { decodeUtf8 } from '../encoding';
import { KnownTableRef, ownForeignKeysOf } from '../generator/types';

/**
 * A `.td` file in the workspace, read raw and parsed — the shared basis for
 * everything that scans the workspace for tables: the FK "referenced
 * table"/"referenced column" pickers in the table editor (see
 * toTableOptions below), the project editor's table picker (grouped by
 * schema) and the FK dependency resolution there (which needs the full columns
 * including `fk`/`fk_table`, not just their names).
 */
export interface TableEntry {
	/** Absolute URI of the file — for opening it (e.g. from the project editor's table picker) or re-reading it. */
	uri: vscode.Uri;
	/** Workspace-relative path (POSIX separators), via `vscode.workspace.asRelativePath`. */
	relativePath: string;
	/** Raw text at the time it was read — lets diagnostics compute line positions without reading/parsing again. */
	text: string;
	/** The parsed table, or `null` if the file is not valid TOML (or could not be read). */
	table: Table | null;
	/** The parse error including its position if the TOML is broken (unset for read errors). */
	error: ParseError | null;
	/** Logical identity (`schema.name`), falling back to `relativePath` when no name is set or on a parse error. */
	label: string;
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
 * an unreadable file (which stays visible in the list rather than silently
 * disappearing). Shared basis for listTables and the workspace index
 * (src/workspaceIndex.ts).
 */
export function buildTableEntry(uri: vscode.Uri, relativePath: string, text: string | null): TableEntry {
	if (text === null) {
		return { uri, relativePath, text: '', table: null, error: null, label: relativePath };
	}
	try {
		const table = parseTableText(text);
		return { uri, relativePath, text, table, error: null, label: tableLabel(table, relativePath) };
	} catch (err) {
		const error = err instanceof ParseError ? err : new ParseError(err instanceof Error ? err.message : String(err));
		return { uri, relativePath, text, table: null, error, label: relativePath };
	}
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

/**
 * Sorts workspace entries by their path — in place, and the same way wherever
 * files are listed (the index, a run, a preview). Where two files define the
 * same logical name, "the first one wins": only a common order makes that the
 * same file for the editors and for the run. findFiles promises none.
 */
export function sortByPath<T extends { relativePath: string }>(entries: T[]): T[] {
	return entries.sort((a, b) => (a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0));
}

/**
 * Condenses table entries into the references offered by the table editor's FK
 * pickers: one row per logical identity (duplicates — two files with the same
 * `schema.name` — collapse to the first match), sorted by label.
 */
export function toTableOptions(entries: TableEntry[]): KnownTableRef[] {
	const byLabel = new Map<string, KnownTableRef>();
	for (const entry of entries) {
		if (byLabel.has(entry.label)) {
			continue;
		}
		const columns = entry.table
			? entry.table.columns.map((column) => column.name.trim()).filter((name) => name.length > 0)
			: [];
		byLabel.set(entry.label, { label: entry.label, columns, foreignKeys: entry.table ? ownForeignKeysOf(entry.table.columns) : {} });
	}
	return Array.from(byLabel.values()).sort((a, b) => a.label.localeCompare(b.label));
}

/** Logical table identity (see `logicalTableName`); falls back to `fallbackPath` while no name is set. */
export function tableLabel(table: Table, fallbackPath: string): string {
	return logicalTableName(table) || fallbackPath;
}
