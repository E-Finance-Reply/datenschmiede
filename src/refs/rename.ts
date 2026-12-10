/**
 * Renaming something others refer to by name — a table, a column, a lookup
 * list, a column of a list, a custom generator, a file generator, a chain —
 * and following the new name into every file that uses the old one.
 *
 * The files are changed through their models, not by searching their text:
 * each one is parsed, the references in it are renamed where refs/sites.ts
 * finds them, and it is written back by its own serializer. That is exact — a
 * column called `id` is renamed in the one table it belongs to, not wherever
 * the letters occur — but it is only safe for a file the serializer itself
 * would have written: a file with hand-written parts (a comment, a key in an
 * unusual place) would lose them. Such a file is left alone and reported
 * (see RenamePlan.skipped); the Problems view then shows what in it no longer
 * resolves.
 *
 * Free of any vscode dependency.
 */

import { serializeFileGenerator, parseFileGeneratorText } from '../filegen/toml';
import { GeneratorBase, fileGeneratorsByName, generatorsById } from '../generator/base';
import { parseGeneratorText, serializeGenerator } from '../generator/toml';
import { parseLookupText, serializeLookup } from '../lookup/csv';
import { Table, logicalTableName } from '../table/model';
import { parseTableText, serializeTable } from '../table/toml';
import { parseProjectText, serializeProject } from '../project/toml';
import { chainNameOf } from '../chain/model';
import { parseChainText, serializeChain } from '../chain/toml';
import { RefSymbol, chainSites, projectChainSites, referenceSites, sameSymbol } from './sites';

/** What is renamed, and to what. */
export type Rename =
	/** A table: `from` is its logical name; the new one is given in its two parts. */
	| { kind: 'table'; from: string; schema: string; name: string }
	| { kind: 'column'; table: string; from: string; to: string }
	| { kind: 'lookup'; from: string; to: string }
	| { kind: 'lookupColumn'; lookup: string; from: string; to: string }
	| { kind: 'generator'; from: string; to: string }
	| { kind: 'fileGenerator'; from: string; to: string }
	| { kind: 'chain'; from: string; to: string };

/** A file of the workspace as the rename sees it: where it is and what is in it. */
export interface RefFile {
	path: string;
	text: string;
}

/** Everything a rename can reach. */
export interface RefWorkspace {
	tables: RefFile[];
	lookups: RefFile[];
	generators: RefFile[];
	fileGenerators: RefFile[];
	/** The chains: their steps name tables and columns (see chainSites in refs/sites.ts). Absent where a caller has none to give. */
	chains?: RefFile[];
	/** The projects: they name the chains they select (see projectChainSites in refs/sites.ts). Absent where a caller has none to give. */
	projects?: RefFile[];
	/** Every generator a column may use (built-in ones and the custom ones of the workspace) — they know where their parameters name things. */
	generatorList: readonly GeneratorBase[];
}

/** A file a rename rewrites. */
export interface PlannedEdit {
	path: string;
	newText: string;
	/** Places changed in this file — what the question "update N references?" counts. */
	sites: number;
}

export interface RenamePlan {
	edits: PlannedEdit[];
	/**
	 * Files that use the old name but are not touched: one that does not parse
	 * (`unreadable`), or one the serializer would not write the way it is
	 * (`hand-written`).
	 */
	skipped: { path: string; reason: 'unreadable' | 'hand-written' }[];
}

/** The logical name a table rename leads to. */
export function newTableLabel(rename: { schema: string; name: string }): string {
	return logicalTableName({ schema: rename.schema, name: rename.name } as Table);
}

/** The thing a rename renames, under its old name. */
export function renamedSymbol(rename: Rename): RefSymbol {
	switch (rename.kind) {
		case 'table':
			return { kind: 'table', label: rename.from };
		case 'column':
			return { kind: 'column', table: rename.table, column: rename.from };
		case 'lookup':
			return { kind: 'lookup', name: rename.from };
		case 'lookupColumn':
			return { kind: 'lookupColumn', lookup: rename.lookup, column: rename.from };
		case 'generator':
			return { kind: 'generator', name: rename.from };
		case 'fileGenerator':
			return { kind: 'fileGenerator', name: rename.from };
		case 'chain':
			return { kind: 'chain', name: rename.from };
	}
}

/** What a reference reads after the rename. */
function newReference(rename: Rename): string {
	return rename.kind === 'table' ? newTableLabel(rename) : rename.to;
}

/** The old name as it would stand in a file — for telling whether a file that cannot be read might use it. */
function oldName(rename: Rename): string {
	return rename.from;
}

const withLf = (text: string) => text.replace(/\r\n?/g, '\n');

/** A text with the line endings of another: a file keeps the ones it has. */
function withEndingsOf(original: string, text: string): string {
	return original.includes('\r\n') ? withLf(text).replace(/\n/g, '\r\n') : text;
}

/**
 * Rewrites one file through its model.
 *
 * @param change Applies the rename to the parsed model and returns the number of places it changed.
 * @returns The edit, a reason the file was skipped, or nothing if the file does not use the name.
 */
function rewrite<T>(
	file: RefFile,
	rename: Rename,
	parse: (text: string) => T,
	serialize: (model: T) => string,
	change: (model: T) => number,
): PlannedEdit | 'unreadable' | 'hand-written' | undefined {
	let model: T;
	try {
		model = parse(file.text);
	} catch {
		// What cannot be read cannot be searched; it is reported only if the name occurs in it at all.
		return file.text.includes(oldName(rename)) ? 'unreadable' : undefined;
	}
	const written = serialize(model);
	const sites = change(model);
	if (sites === 0) {
		return undefined;
	}
	if (written !== withLf(file.text)) {
		return 'hand-written';
	}
	return { path: file.path, newText: withEndingsOf(file.text, serialize(model)), sites };
}

/**
 * Plans a rename.
 *
 * @param includeDefinition Also rename the thing itself where it is defined. Off when its editor has done that
 *   already and only the references are left to follow.
 */
export function planRename(workspace: RefWorkspace, rename: Rename, includeDefinition: boolean): RenamePlan {
	const plan: RenamePlan = { edits: [], skipped: [] };
	const symbol = renamedSymbol(rename);
	const reference = newReference(rename);
	const generators = generatorsById(workspace.generatorList);
	const fileGenerators = fileGeneratorsByName(workspace.generatorList);
	const take = (file: RefFile, result: ReturnType<typeof rewrite>) => {
		if (result === 'unreadable' || result === 'hand-written') {
			plan.skipped.push({ path: file.path, reason: result });
		} else if (result) {
			plan.edits.push(result);
		}
	};

	for (const file of workspace.tables) {
		take(
			file,
			rewrite(file, rename, parseTableText, serializeTable, (table) => {
				const ownLabel = logicalTableName(table) || file.path;
				const sites = referenceSites(table, ownLabel, generators, fileGenerators).filter((site) => sameSymbol(site.symbol, symbol));
				for (const site of sites) {
					site.rename(reference);
				}
				let changed = sites.length;
				if (includeDefinition && rename.kind === 'table' && ownLabel === rename.from) {
					table.schema = rename.schema.trim();
					table.name = rename.name.trim();
					changed++;
				}
				if (includeDefinition && rename.kind === 'column' && ownLabel === rename.table) {
					for (const column of table.columns) {
						if (column.name.trim() === rename.from) {
							column.name = rename.to;
							changed++;
						}
					}
				}
				return changed;
			}),
		);
	}

	// The steps of the chains name tables and columns, too.
	if (rename.kind === 'table' || rename.kind === 'column') {
		for (const file of workspace.chains ?? []) {
			take(
				file,
				rewrite(file, rename, parseChainText, serializeChain, (chain) => {
					const sites = chainSites(chain).filter((site) => sameSymbol(site.symbol, symbol));
					for (const site of sites) {
						site.rename(reference);
					}
					return sites.length;
				}),
			);
		}
	}

	// A chain is named by the projects that select it — and by itself.
	if (rename.kind === 'chain') {
		for (const file of workspace.projects ?? []) {
			take(
				file,
				rewrite(file, rename, parseProjectText, serializeProject, (project) => {
					const sites = projectChainSites(project).filter((site) => sameSymbol(site.symbol, symbol));
					for (const site of sites) {
						site.rename(reference);
					}
					return sites.length;
				}),
			);
		}
		if (includeDefinition) {
			for (const file of workspace.chains ?? []) {
				take(
					file,
					rewrite(file, rename, parseChainText, serializeChain, (chain) => {
						// Also a chain that is called by its file name gets its name here.
						if (chainNameOf(chain, file.path) !== rename.from) {
							return 0;
						}
						chain.name = rename.to;
						return 1;
					}),
				);
			}
		}
	}

	if (includeDefinition && (rename.kind === 'lookup' || rename.kind === 'lookupColumn')) {
		for (const file of workspace.lookups) {
			take(
				file,
				rewrite(file, rename, parseLookupText, serializeLookup, (list) => {
					if (rename.kind === 'lookup') {
						if (list.name.trim() !== rename.from) {
							return 0;
						}
						list.name = rename.to;
						return 1;
					}
					if (list.name.trim() !== rename.lookup) {
						return 0;
					}
					let changed = 0;
					list.columns = list.columns.map((column) => {
						if (column.trim() !== rename.from) {
							return column;
						}
						changed++;
						return rename.to;
					});
					return changed;
				}),
			);
		}
	}

	if (includeDefinition && rename.kind === 'generator') {
		for (const file of workspace.generators) {
			take(
				file,
				rewrite(file, rename, parseGeneratorText, serializeGenerator, (generator) => {
					if (generator.name.trim() !== rename.from) {
						return 0;
					}
					generator.name = rename.to;
					return 1;
				}),
			);
		}
	}
	if (includeDefinition && rename.kind === 'fileGenerator') {
		for (const file of workspace.fileGenerators) {
			take(
				file,
				rewrite(file, rename, parseFileGeneratorText, serializeFileGenerator, (generator) => {
					if (generator.name.trim() !== rename.from) {
						return 0;
					}
					generator.name = rename.to;
					return 1;
				}),
			);
		}
	}
	return plan;
}

/** Why a rename cannot be done, as a code the caller translates. */
export type RenameProblem =
	/** The new name is empty. */
	| 'empty'
	/** The new name is the old one. */
	| 'unchanged'
	/** Something of the new name exists already — merging two things cannot be undone by renaming back. */
	| 'taken'
	/** A value column of a list cannot be called `weight`: that is the list's own last column. */
	| 'reserved'
	/** A name contains a character it cannot have (a dot in a table name, braces in a column name). */
	| 'invalid';

/** What exists in the workspace, by name — what a new name must not collide with. */
export interface ExistingNames {
	tables: string[];
	/** Columns per table, by the table's logical name. */
	columns: Record<string, string[]>;
	lookups: string[];
	/** Value columns per lookup list, by the list's name. */
	lookupColumns: Record<string, string[]>;
	generators: string[];
	fileGenerators: string[];
	/** Absent where a caller knows of no chains. */
	chains?: string[];
}

/** Checks a rename before it is planned; `null` if nothing speaks against it. */
export function checkRename(rename: Rename, existing: ExistingNames): RenameProblem | null {
	const target = newReference(rename).trim();
	if (rename.kind === 'table' ? rename.name.trim() === '' : target === '') {
		return 'empty';
	}
	if (target === rename.from) {
		return 'unchanged';
	}
	const taken = (names: string[] | undefined) => (names ?? []).some((name) => name.trim() === target);
	switch (rename.kind) {
		case 'table':
			// A dot in the name would be read as one more level of the schema.
			if (rename.name.includes('.')) {
				return 'invalid';
			}
			return taken(existing.tables) ? 'taken' : null;
		case 'column':
			// Braces mark a placeholder wherever a column is named inside a text.
			if (/[{}]/.test(target)) {
				return 'invalid';
			}
			return taken(existing.columns[rename.table]) ? 'taken' : null;
		case 'lookup':
			return taken(existing.lookups) ? 'taken' : null;
		case 'lookupColumn':
			if (target.toLowerCase() === 'weight') {
				return 'reserved';
			}
			return taken(existing.lookupColumns[rename.lookup]) ? 'taken' : null;
		case 'generator':
			return taken(existing.generators) ? 'taken' : null;
		case 'fileGenerator':
			return taken(existing.fileGenerators) ? 'taken' : null;
		case 'chain':
			return taken(existing.chains) ? 'taken' : null;
	}
}

/** One replacement of whole lines: lines `start` up to (not including) `end` become `text`. */
export interface LineEdit {
	start: number;
	end: number;
	/** The new lines, each with its line ending — empty to delete. */
	text: string;
}

/**
 * The difference between two texts as replacements of lines, as small as a
 * rename makes them: a rename changes lines but never their number, so each
 * changed line (or run of them) is one edit. Texts of different length fall
 * back to one edit from the first to the last line that differs.
 */
export function lineEdits(before: string, after: string): LineEdit[] {
	const split = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
	const oldLines = split(before);
	const newLines = split(after);
	const edits: LineEdit[] = [];
	if (oldLines.length === newLines.length) {
		for (let index = 0; index < oldLines.length; index++) {
			if (oldLines[index] === newLines[index]) {
				continue;
			}
			const last = edits[edits.length - 1];
			if (last && last.end === index) {
				last.end = index + 1;
				last.text += newLines[index];
			} else {
				edits.push({ start: index, end: index + 1, text: newLines[index] });
			}
		}
		return edits;
	}
	let start = 0;
	while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) {
		start++;
	}
	let oldEnd = oldLines.length;
	let newEnd = newLines.length;
	while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
		oldEnd--;
		newEnd--;
	}
	if (start === oldEnd && start === newEnd) {
		return [];
	}
	return [{ start, end: oldEnd, text: newLines.slice(start, newEnd).join('') }];
}
