import { GeneratorBase, fileGeneratorsByName } from '../generator/base';
import { outputParamTableLabels } from '../table/references';
import { SetDefinition, logicalSetName, operandTableLabels, setAsTable } from './model';

/**
 * What a set operation needs of the rest of the workspace — the counterpart
 * to table/references.ts. A set operation reads tables and is read by nothing:
 * it comes last in a run, once every table exists.
 */

/** A set operation file as the reference resolution needs it (see SetItem in workspace/items.ts). */
export interface SetSource {
	relativePath: string;
	set: SetDefinition | null;
}

/** A table file as far as it matters here: where it is and what it is called. */
interface TableRef {
	relativePath: string;
	label: string;
	table: unknown | null;
}

/**
 * Labels of the tables a set operation needs in a run: the ones it combines,
 * and the ones the file generator of its output reads through its parameter
 * values (see outputParamTableLabels).
 */
export function setRequiredLabels(set: SetDefinition, generators: readonly GeneratorBase[] = []): string[] {
	const labels = operandTableLabels(set);
	const read = outputParamTableLabels(setAsTable(set), logicalSetName(set), fileGeneratorsByName(generators));
	for (const label of read) {
		if (!labels.includes(label)) {
			labels.push(label);
		}
	}
	return labels;
}

/**
 * Adds the set operations to the path edges of the tables (see
 * buildRequiredEdges in table/references.ts): path of a `.tdset` file → paths
 * of the tables it needs. With them a selection of tables AND set operations
 * resolves through the same closure (closureOf) — which is how a project
 * includes the tables of a selected set operation and keeps them selected.
 *
 * @returns `edges`, extended in place.
 */
export function addSetEdges(
	edges: Map<string, string[]>,
	sets: readonly SetSource[],
	tables: readonly TableRef[],
	generators: readonly GeneratorBase[] = [],
): Map<string, string[]> {
	const byLabel = new Map<string, string>();
	for (const entry of tables) {
		if (entry.table && !byLabel.has(entry.label)) {
			byLabel.set(entry.label, entry.relativePath);
		}
	}
	for (const entry of sets) {
		if (!entry.set) {
			continue;
		}
		const targets: string[] = [];
		for (const label of setRequiredLabels(entry.set, generators)) {
			const path = byLabel.get(label);
			if (path && !targets.includes(path)) {
				targets.push(path);
			}
		}
		if (targets.length > 0) {
			edges.set(entry.relativePath, targets);
		}
	}
	return edges;
}
