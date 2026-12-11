/**
 * Which table needs which: the reference edges between the tables of the
 * workspace (foreign keys and the `table` parameters of generators) and the
 * closure over them. Basis of the cycle check, of the automatic table inclusion
 * in a project and of the preview's table set. Deliberately vscode-free.
 */

import { Column, Table, embeddedTables, fkDeferredOf, logicalTableName, relationEntriesOf, writtenColumnNames } from './model';
import { customFormatName, isCustomFormat } from '../filegen/model';
import { GeneratorBase, fileGeneratorsByName, generatorsById } from '../generator/base';
import { GeneratorConfig, GeneratorContext, ownForeignKeysOf, referenceContext } from '../generator/types';

/** Structural subset of a TableEntry (see table/repository.ts) — without its vscode dependency. */
interface TableSource {
	relativePath: string;
	/** Logical identity (`schema.name`), falling back to the path. */
	label: string;
	table: Table | null;
}

/**
 * Names of the columns of a table that a run generates only once the tables
 * they read exist — AFTER the table itself: the foreign keys marked as filled
 * in afterwards (see Column.fkDeferred) and every column that reads one of
 * them. What these columns reference does not have to be generated first, so
 * it is no part of the generation order and closes no circle. The counterpart
 * of Runner.late_columns in python/generate.py.
 */
export function lateColumnNames(table: Table, ownLabel: string, byId: Map<string, GeneratorBase>): Set<string> {
	const late = new Set<string>();
	for (const column of table.columns) {
		const fkTable = column.fkTable.trim();
		if (fkDeferredOf(column) && fkTable !== '' && fkTable !== ownLabel) {
			late.add(column.name.trim());
		}
	}
	if (late.size === 0) {
		return late;
	}
	const ownColumns = table.columns.map((c) => c.name.trim()).filter((c) => c.length > 0);
	const ownForeignKeys = ownForeignKeysOf(table.columns);
	/** The columns of its own table a column reads (see Runner.own_dependencies). */
	const reads = (column: Column): string[] => {
		const names: string[] = [];
		if (column.generator?.id.trim()) {
			const generator = byId.get(column.generator.id);
			if (generator) {
				names.push(...generator.requiredRefs(column.generator, referenceContext(column, ownColumns, ownForeignKeys)).ownColumns);
			}
		}
		if (column.fk && column.fkTable.trim() === ownLabel) {
			// A reference to the table itself reads its key and the columns the
			// conditions of the relationships look at.
			names.push(
				column.fkColumn.trim(),
				...relationEntriesOf(table, column).flatMap((entry) => entry.conditions.map((condition) => condition.column.trim())),
			);
		}
		return names;
	};
	for (let grown = true; grown; ) {
		grown = false;
		for (const column of table.columns) {
			const name = column.name.trim();
			if (name && !late.has(name) && reads(column).some((read) => late.has(read.trim()))) {
				late.add(name);
				grown = true;
			}
		}
	}
	return late;
}

/**
 * The table labels referenced by a table (self-references excluded): taken from
 * FK columns and from the `table` references of the configured generators.
 * Shared building block of buildTableRefEdges and buildRequiredEdges.
 *
 * @param skip Names of columns whose references do not count (see lateColumnNames).
 */
function collectRefLabels(table: Table, ownLabel: string, byId: Map<string, GeneratorBase>, skip?: ReadonlySet<string>): Set<string> {
	const ownColumns = table.columns.map((c) => c.name.trim()).filter((c) => c.length > 0);
	const targets = new Set<string>();
	for (const column of table.columns) {
		if (skip?.has(column.name.trim())) {
			continue;
		}
		if (column.fk) {
			const fkTable = column.fkTable.trim();
			if (fkTable && fkTable !== ownLabel) {
				targets.add(fkTable);
			}
		}
		if (column.generator?.id.trim()) {
			const generator = byId.get(column.generator.id);
			if (generator) {
				const refs = generator.requiredRefs(
					column.generator,
					referenceContext(column, ownColumns, ownForeignKeysOf(table.columns)),
				);
				for (const label of refs.tables) {
					const trimmed = label.trim();
					if (trimmed && trimmed !== ownLabel) {
						targets.add(trimmed);
					}
				}
			}
		}
	}
	return targets;
}

/**
 * The tables whose records a table's file nests (the `children` nodes of the
 * target structure its file type writes). A custom file generator may write
 * either structure, so both count for it.
 *
 * These are no references in the sense of collectRefLabels: the nested table
 * points at this one, not the other way round, so they play no part in the
 * order of generation or in the cycle check — a parent that nests its
 * children is no cycle. They only have to be there when the file is written.
 */
export function nestedTableLabels(table: Table): string[] {
	const format = (table.output.format || 'csv').trim().toLowerCase();
	if (format === 'json') {
		return embeddedTables(table.output.json.nodes);
	}
	if (format === 'xml') {
		return embeddedTables(table.output.xml.nodes);
	}
	return isCustomFormat(format) ? [...new Set([...embeddedTables(table.output.json.nodes), ...embeddedTables(table.output.xml.nodes)])] : [];
}

/**
 * A table's file generator, asked the way every generator is asked about its
 * parameter values: the generator, the values the table sets for it
 * (`[output.params]`) and the context they are read in. `null` for a table
 * that is written by a built-in file type, or by a file generator that is not
 * among `fileGenerators` (see fileGeneratorsByName).
 *
 * A column of the own table is one of those written to the file (see
 * writtenColumnNames); the lists of the workspace are left empty, as in
 * referenceContext — a caller that checks the values adds them.
 */
export function outputGeneratorConfig(
	table: Table,
	fileGenerators: ReadonlyMap<string, GeneratorBase>,
): { generator: GeneratorBase; config: GeneratorConfig; ctx: GeneratorContext } | null {
	const format = (table.output.format || '').trim();
	const generator = isCustomFormat(format) ? fileGenerators.get(customFormatName(format)) : undefined;
	if (!generator) {
		return null;
	}
	return {
		generator,
		config: { id: generator.id, params: table.output.params ?? {} },
		ctx: {
			ownColumnName: '',
			ownColumns: writtenColumnNames(table),
			fkTable: '',
			fkColumn: '',
			ownForeignKeys: ownForeignKeysOf(table.columns),
			tables: [],
			lookups: [],
		},
	};
}

/**
 * The tables a table's file generator reads through its parameters (the table
 * itself excluded). Like the tables a file nests (see nestedTableLabels) they
 * have to be there when the file is written, not when the table is generated:
 * part of a run, but none of the order of generation or of the cycle check.
 */
export function outputParamTableLabels(table: Table, ownLabel: string, fileGenerators: ReadonlyMap<string, GeneratorBase>): string[] {
	const output = outputGeneratorConfig(table, fileGenerators);
	if (!output) {
		return [];
	}
	const labels = output.generator.requiredRefs(output.config, output.ctx).tables.map((label) => label.trim());
	return [...new Set(labels.filter((label) => label !== '' && label !== ownLabel))];
}

/**
 * Reference edges between the workspace's tables (logical identity →
 * referenced identities), derived from FK columns and the `table` references of
 * the configured generators. Self-references are skipped (FK validation already
 * reports those), and so is what only the late columns of a table read (see
 * lateColumnNames): these are the edges that decide the order of generation.
 * Basis of the cycle detection (findTableCycle in table/validation.ts).
 */
export function buildTableRefEdges(entries: TableSource[], generators: GeneratorBase[]): Map<string, string[]> {
	const byId = generatorsById(generators);
	const edges = new Map<string, string[]>();
	for (const entry of entries) {
		if (!entry.table) {
			continue;
		}
		const ownLabel = (logicalTableName(entry.table) || entry.relativePath);
		const targets = collectRefLabels(entry.table, ownLabel, byId, lateColumnNames(entry.table, ownLabel, byId));
		if (targets.size > 0 && !edges.has(ownLabel)) {
			edges.set(ownLabel, [...targets]);
		}
	}
	return edges;
}

/**
 * Reference edges at the *path* level (workspace-relative path → required
 * paths): the same derivation as buildTableRefEdges, except the referenced
 * labels are already resolved to the (first) file carrying that logical
 * identity. Once built, every closure computation (closureOf) is pure graph
 * traversal — which matters for the project editor's tables tab, where the
 * locked state of each selected table is determined via its own closure (see
 * buildPickerTree in project/pickerTree.ts).
 */
export function buildRequiredEdges(entries: TableSource[], generators: GeneratorBase[]): Map<string, string[]> {
	const byId = generatorsById(generators);
	const fileGenerators = fileGeneratorsByName(generators);
	const byLabel = new Map<string, TableSource>();
	for (const entry of entries) {
		if (entry.table && !byLabel.has(entry.label)) {
			byLabel.set(entry.label, entry);
		}
	}

	const edges = new Map<string, string[]>();
	for (const entry of entries) {
		if (!entry.table) {
			continue;
		}
		const ownLabel = (logicalTableName(entry.table) || entry.relativePath);
		const targets: string[] = [];
		// What the table reads, and what its file nests or its file generator
		// reads: all of it has to be part of a run, though only the first
		// decides the order of generation.
		const needed = [
			...collectRefLabels(entry.table, ownLabel, byId),
			...nestedTableLabels(entry.table),
			...outputParamTableLabels(entry.table, ownLabel, fileGenerators),
		];
		for (const label of new Set(needed)) {
			const target = byLabel.get(label);
			if (target && target.relativePath !== entry.relativePath) {
				targets.push(target.relativePath);
			}
		}
		if (targets.length > 0) {
			edges.set(entry.relativePath, targets);
		}
	}
	return edges;
}

/**
 * Transitive closure over precomputed path edges (buildRequiredEdges): every
 * path referenced (recursively) from `selected` — including members of
 * `selected` that are referenced by others.
 */
export function closureOf(selected: ReadonlySet<string>, edges: Map<string, string[]>): Set<string> {
	const required = new Set<string>();
	const visited = new Set<string>(selected);
	const queue = [...selected];
	while (queue.length > 0) {
		const path = queue.shift();
		const targets = path ? edges.get(path) : undefined;
		if (!targets) {
			continue;
		}
		for (const target of targets) {
			required.add(target);
			if (!visited.has(target)) {
				visited.add(target);
				queue.push(target);
			}
		}
	}
	return required;
}

/**
 * Resolves the transitive closure of referenced tables: starting from
 * `selected` (workspace-relative paths), every valid `fk_table` reference of
 * every table is resolved and followed recursively — plus every table required
 * by a configured column generator (parameters of type `table`, see
 * GeneratorBase.requiredRefs). Empty and self-references (see validation.ts) are
 * skipped, as are references to tables that no longer exist.
 *
 * Basis for the project table tree: tables in the returned set must stay
 * selected so that every selected foreign key column and every generator has a
 * valid target.
 *
 * Convenience wrapper around buildRequiredEdges + closureOf — code that needs
 * several closures over the same entries should build the edges once itself.
 *
 * @param generators All available generators (built-in plus custom) used to resolve
 * generator references; when omitted only FK references count.
 * @returns The paths of the (recursively) required tables — it does not include
 * `selected` itself, even if a table references itself indirectly (which the
 * self-reference check rules out anyway).
 */
export function computeRequiredClosure(
	selected: ReadonlySet<string>,
	entries: TableSource[],
	generators: GeneratorBase[] = [],
): Set<string> {
	return closureOf(selected, buildRequiredEdges(entries, generators));
}
