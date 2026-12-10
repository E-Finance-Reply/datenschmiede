import { ParseError } from '../tomlUtil';
import { Table, logicalTableName } from '../table/model';
import { parseTableText } from '../table/toml';
import { GeneratorBase } from '../generator/base';
import { BUILTIN_GENERATORS } from '../generator/builtins';
import { CustomGenerator } from '../generator/custom';
import { GeneratorFile } from '../generator/model';
import { parseGeneratorText } from '../generator/toml';
import { GeneratorParameter, KnownLookupRef, KnownTableRef, ownForeignKeysOf } from '../generator/types';
import { LookupList } from '../lookup/model';
import { parseLookupText } from '../lookup/csv';
import { FileGenerator } from '../filegen/generator';
import { FileGeneratorFile } from '../filegen/model';
import { parseFileGeneratorText } from '../filegen/toml';
import { Project } from '../project/model';
import { parseProjectText } from '../project/toml';
import { SetDefinition, SetSourceTable, logicalSetName } from '../setop/model';
import { parseSetText } from '../setop/toml';

/**
 * The files of a workspace as data: path, raw text and parsed model of every
 * `.td`, `.tdset`, `.tdgen`, `.lkp`, `.filegen` and `.tdproject` file — without VS Code.
 *
 * The extension host reads them through the workspace index and adds the URI
 * (see the `repository.ts` of each folder); the command line reads them from
 * disk (see source.ts). Everything that only needs the content — validation,
 * the plan of a run, the reference lists of the editors — works on these.
 */

/** What every item has: where it is, what it says, and why it could not be parsed. */
export interface WorkspaceItem {
	/** Path relative to the workspace root, with POSIX separators. */
	relativePath: string;
	/** Raw text at the time it was read (empty for an unreadable file). */
	text: string;
	/** The parse error including its position if the content is broken (unset for read errors). */
	error: ParseError | null;
}

/** A `.td` file. */
export interface TableItem extends WorkspaceItem {
	/** The parsed table, or `null` if the file is not valid TOML (or could not be read). */
	table: Table | null;
	/** Logical identity (`schema.name`), falling back to `relativePath` when no name is set or on a parse error. */
	label: string;
}

/** A `.tdset` file. */
export interface SetItem extends WorkspaceItem {
	/** The parsed set operation, or `null` if the file is not valid TOML (or could not be read). */
	set: SetDefinition | null;
	/** Logical identity (`schema.name`), falling back to `relativePath` when no name is set or on a parse error. */
	label: string;
}

/** A `.tdgen` file. */
export interface GeneratorItem extends WorkspaceItem {
	/** The parsed generator, or `null` if the file is not valid TOML (or could not be read). */
	file: GeneratorFile | null;
	/** The resolved generator (only when `file` is readable and has a name). */
	generator: CustomGenerator | null;
}

/** A `.lkp` file. */
export interface LookupItem extends WorkspaceItem {
	/** The parsed list, or `null` if the file is not valid CSV (or could not be read). */
	lookup: LookupList | null;
	/** Referenceable name: the `# name:` metadata value, otherwise the file name without its extension. */
	name: string;
}

/** A `.filegen` file. */
export interface FileGeneratorItem extends WorkspaceItem {
	/** The parsed file generator, or `null` if the file is not valid TOML (or could not be read). */
	file: FileGeneratorFile | null;
}

/** A `.tdproject` file. */
export interface ProjectItem extends WorkspaceItem {
	/** The parsed project, or `null` if the file is not valid TOML (or could not be read). */
	project: Project | null;
}

/** Every file of a workspace, each kind in path order. */
export interface WorkspaceItems {
	tables: TableItem[];
	generators: GeneratorItem[];
	lookups: LookupItem[];
	projects: ProjectItem[];
	fileGenerators: FileGeneratorItem[];
	sets: SetItem[];
}

/** File kind by extension. */
export type WorkspaceFileKind = 'td' | 'tdgen' | 'lkp' | 'tdproject' | 'filegen' | 'tdset';

/** Maps a path to its file kind, or `null` for a file that is none of this extension's. */
export function fileKindOf(path: string): WorkspaceFileKind | null {
	const match = /\.(td|tdgen|lkp|tdproject|filegen|tdset)$/.exec(path);
	return match ? (match[1] as WorkspaceFileKind) : null;
}

function asParseError(err: unknown): ParseError {
	return err instanceof ParseError ? err : new ParseError(err instanceof Error ? err.message : String(err));
}

/**
 * Reads a `.td` file from its raw text. `text: null` stands for an unreadable
 * file, which stays in the list rather than silently disappearing; so does one
 * with broken TOML (with `table: null`).
 */
export function readTableItem(relativePath: string, text: string | null): TableItem {
	if (text === null) {
		return { relativePath, text: '', table: null, error: null, label: relativePath };
	}
	try {
		const table = parseTableText(text);
		return { relativePath, text, table, error: null, label: tableLabel(table, relativePath) };
	} catch (err) {
		return { relativePath, text, table: null, error: asParseError(err), label: relativePath };
	}
}

/** Reads a `.tdset` file from its raw text — see {@link readTableItem}. */
export function readSetItem(relativePath: string, text: string | null): SetItem {
	if (text === null) {
		return { relativePath, text: '', set: null, error: null, label: relativePath };
	}
	try {
		const set = parseSetText(text);
		return { relativePath, text, set, error: null, label: logicalSetName(set) || relativePath };
	} catch (err) {
		return { relativePath, text, set: null, error: asParseError(err), label: relativePath };
	}
}

/** Reads a `.tdgen` file from its raw text — see {@link readTableItem}. */
export function readGeneratorItem(relativePath: string, text: string | null): GeneratorItem {
	if (text === null) {
		return { relativePath, text: '', file: null, error: null, generator: null };
	}
	try {
		const file = parseGeneratorText(text);
		return { relativePath, text, file, error: null, generator: file.name.trim() ? new CustomGenerator(file) : null };
	} catch (err) {
		return { relativePath, text, file: null, error: asParseError(err), generator: null };
	}
}

/** Reads a `.lkp` file from its raw text — see {@link readTableItem}. */
export function readLookupItem(relativePath: string, text: string | null): LookupItem {
	const fallbackName = relativePath.replace(/^.*\//, '').replace(/\.lkp$/, '');
	if (text === null) {
		return { relativePath, text: '', lookup: null, error: null, name: fallbackName };
	}
	try {
		const lookup = parseLookupText(text);
		return { relativePath, text, lookup, error: null, name: lookup.name.trim() || fallbackName };
	} catch (err) {
		return { relativePath, text, lookup: null, error: asParseError(err), name: fallbackName };
	}
}

/** Reads a `.filegen` file from its raw text — see {@link readTableItem}. */
export function readFileGeneratorItem(relativePath: string, text: string | null): FileGeneratorItem {
	if (text === null) {
		return { relativePath, text: '', file: null, error: null };
	}
	try {
		return { relativePath, text, file: parseFileGeneratorText(text), error: null };
	} catch (err) {
		return { relativePath, text, file: null, error: asParseError(err) };
	}
}

/** Reads a `.tdproject` file from its raw text — see {@link readTableItem}. */
export function readProjectItem(relativePath: string, text: string | null): ProjectItem {
	if (text === null) {
		return { relativePath, text: '', project: null, error: null };
	}
	try {
		return { relativePath, text, project: parseProjectText(text), error: null };
	} catch (err) {
		return { relativePath, text, project: null, error: asParseError(err) };
	}
}

/**
 * Sorts workspace entries by their path — in place, and the same way wherever
 * files are listed (the index, a run, a preview, the command line). Where two
 * files define the same logical name, "the first one wins": only a common order
 * makes that the same file for the editors and for the run.
 */
export function sortByPath<T extends { relativePath: string }>(entries: T[]): T[] {
	return entries.sort((a, b) => (a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0));
}

/** Logical table identity (see `logicalTableName`); falls back to `fallbackPath` while no name is set. */
export function tableLabel(table: Table, fallbackPath: string): string {
	return logicalTableName(table) || fallbackPath;
}

/**
 * Condenses tables into the references offered by the table editor's FK
 * pickers: one row per logical identity (duplicates — two files with the same
 * `schema.name` — collapse to the first match), sorted by label.
 */
export function toTableOptions(entries: TableItem[]): KnownTableRef[] {
	const byLabel = new Map<string, KnownTableRef>();
	for (const entry of entries) {
		if (byLabel.has(entry.label)) {
			continue;
		}
		const columns = entry.table
			? entry.table.columns.map((column) => column.name.trim()).filter((name) => name.length > 0)
			: [];
		const drivingLookup = entry.table?.drivingLookup.trim();
		byLabel.set(entry.label, {
			label: entry.label,
			columns,
			foreignKeys: entry.table ? ownForeignKeysOf(entry.table.columns) : {},
			...(drivingLookup ? { drivingLookup } : {}),
		});
	}
	return Array.from(byLabel.values()).sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * Condenses tables into what a set operation needs to know of them: one row
 * per logical identity (duplicates collapse to the first match, as in
 * toTableOptions) with the data type of every named column.
 */
export function toSetSourceTables(entries: TableItem[]): SetSourceTable[] {
	const byLabel = new Map<string, SetSourceTable>();
	for (const entry of entries) {
		if (byLabel.has(entry.label)) {
			continue;
		}
		const columns = (entry.table?.columns ?? [])
			.map((column) => ({ name: column.name.trim(), type: column.type || 'string' }))
			.filter((column) => column.name.length > 0);
		byLabel.set(entry.label, { label: entry.label, columns });
	}
	return Array.from(byLabel.values()).sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * Condenses generator files into the complete generator list (built-in ones
 * first, then the custom ones sorted by name; duplicates — two files with the
 * same name — collapse to the first match). Basis for the generator picker and
 * validation in the table editor as well as for building the plan of a run.
 *
 * The file generators come last, under ids of their own (see fileGeneratorId):
 * whatever asks a generator about its parameter values — what they reference,
 * whether they are valid — finds the one writing a table's file the same way
 * as the one producing a column's values. No column can select them.
 */
export function toGeneratorList(entries: GeneratorItem[], fileGeneratorEntries: FileGeneratorItem[] = []): GeneratorBase[] {
	const customs = new Map<string, CustomGenerator>();
	for (const entry of entries) {
		if (entry.generator && !customs.has(entry.generator.id)) {
			customs.set(entry.generator.id, entry.generator);
		}
	}
	const sorted = [...customs.values()].sort((a, b) => a.name.localeCompare(b.name));
	return [...BUILTIN_GENERATORS, ...sorted, ...toFileGenerators(fileGeneratorEntries)];
}

/**
 * The readable `.filegen` files as generators (see FileGenerator), one per
 * name — "first match wins" on the stable path order, like every other lookup
 * by logical name.
 */
export function toFileGenerators(entries: FileGeneratorItem[]): FileGenerator[] {
	const byName = new Map<string, FileGenerator>();
	for (const entry of entries) {
		const name = entry.file?.name.trim();
		if (entry.file && name && !byName.has(name)) {
			byName.set(name, new FileGenerator(entry.file));
		}
	}
	return [...byName.values()];
}

/**
 * Condenses lookup lists into the reference info used by validation and the
 * pickers (one row per name, duplicates collapsed to the first match, sorted by
 * name). Only named value columns are offered.
 */
export function toLookupRefs(entries: LookupItem[]): KnownLookupRef[] {
	const byName = new Map<string, KnownLookupRef>();
	for (const entry of entries) {
		if (byName.has(entry.name)) {
			continue;
		}
		const columns = entry.lookup ? entry.lookup.columns.map((c) => c.trim()).filter((c) => c.length > 0) : [];
		byName.set(entry.name, { name: entry.name, columns });
	}
	return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * A file generator as the table editor needs it (a serializable description):
 * the file type picker lists these next to the built-in formats.
 */
export interface FileGeneratorOption {
	/** Logical name, as referenced by a table's `format = "custom:<name>"`. */
	name: string;
	description: string;
	/** Extension it writes, without the dot. */
	extension: string;
	/** Which structure tab tables using it get: "none" | "json" | "xml". */
	structure: string;
	/** The parameters a table sets in its file type card (see FileGeneratorFile.parameters). */
	parameters: GeneratorParameter[];
	/** Pairs of parameters of which the first must not be greater than the second (see GeneratorBase.orderedPairs). */
	orderedPairs: [string, string][];
}

/**
 * Condenses the readable `.filegen` files into the picker list. Duplicate names
 * are deduplicated "first match wins" on the stable path order — the same rule
 * the other logical-name lookups use.
 */
export function toFileGeneratorOptions(entries: FileGeneratorItem[]): FileGeneratorOption[] {
	return toFileGenerators(entries).map((generator) => ({
		name: generator.name.trim(),
		description: generator.file.description ?? '',
		extension: (generator.file.extension || 'txt').trim() || 'txt',
		structure: generator.file.structure || 'none',
		parameters: generator.parameters,
		orderedPairs: generator.orderedPairs,
	}));
}

/** Sorts raw files into a {@link WorkspaceItems}, each kind in path order. */
export function buildWorkspaceItems(files: { relativePath: string; text: string | null }[]): WorkspaceItems {
	const items: WorkspaceItems = { tables: [], generators: [], lookups: [], projects: [], fileGenerators: [], sets: [] };
	for (const { relativePath, text } of sortByPath([...files])) {
		switch (fileKindOf(relativePath)) {
			case 'td':
				items.tables.push(readTableItem(relativePath, text));
				break;
			case 'tdgen':
				items.generators.push(readGeneratorItem(relativePath, text));
				break;
			case 'lkp':
				items.lookups.push(readLookupItem(relativePath, text));
				break;
			case 'tdproject':
				items.projects.push(readProjectItem(relativePath, text));
				break;
			case 'filegen':
				items.fileGenerators.push(readFileGeneratorItem(relativePath, text));
				break;
			case 'tdset':
				items.sets.push(readSetItem(relativePath, text));
				break;
		}
	}
	return items;
}
