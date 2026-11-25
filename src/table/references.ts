/**
 * Which table needs which: the reference edges between the tables of the
 * workspace (foreign keys and the `table` parameters of generators) and the
 * closure over them. Basis of the cycle check, of the automatic table inclusion
 * in a project and of the preview's table set. Deliberately vscode-free.
 */

import { Table, embeddedTables, logicalTableName } from './model';
import { isCustomFormat } from '../filegen/model';
import { GeneratorBase, generatorsById } from '../generator/base';
import { ownForeignKeysOf, referenceContext } from '../generator/types';

/** Structural subset of a TableEntry (see table/repository.ts) — without its vscode dependency. */
interface TableSource {
	relativePath: string;
	/** Logical identity (`schema.name`), falling back to the path. */
	label: string;
	table: Table | null;
}

/**
 * The table labels referenced by a table (self-references excluded): taken from
 * FK columns and from the `table` references of the configured generators.
 * Shared building block of buildTableRefEdges and buildRequiredEdges.
 */
function collectRefLabels(table: Table, ownLabel: string, byId: Map<string, GeneratorBase>): Set<string> {
	const ownColumns = table.columns.map((c) => c.name.trim()).filter((c) => c.length > 0);
	const targets = new Set<string>();
	for (const column of table.columns) {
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
 * Reference edges between the workspace's tables (logical identity →
 * referenced identities), derived from FK columns and the `table` references of
 * the configured generators. Self-references are skipped (FK validation already
 * reports those). Basis of the cycle detection (findTableCycle in
 * table/validation.ts).
 */
export function buildTableRefEdges(entries: TableSource[], generators: GeneratorBase[]): Map<string, string[]> {
	const byId = generatorsById(generators);
	const edges = new Map<string, string[]>();
	for (const entry of entries) {
		if (!entry.table) {
			continue;
		}
		const ownLabel = (logicalTableName(entry.table) || entry.relativePath);
		const targets = collectRefLabels(entry.table, ownLabel, byId);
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
		// What the table reads, and what its file nests: both have to be part
		// of a run, though only the first decides the order of generation.
		for (const label of new Set([...collectRefLabels(entry.table, ownLabel, byId), ...nestedTableLabels(entry.table)])) {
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
