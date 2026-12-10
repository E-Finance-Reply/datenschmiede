/**
 * Data model of the diagram tab in the chain editor: one box per step of the
 * chain, in the order of the steps, with the foreign keys that join them and
 * what every step's record has to meet. Drawn read-only by the same code as
 * the ER diagram of a project (see media/diagram.js) — a chain reads as a
 * small ER diagram with a direction: from its first step to its last.
 *
 * Unlike in a project's diagram a box is a STEP, not a table: the same table
 * can be the table of two steps ("an account → a transfer → an account"), and
 * then stands there twice. Hence the `id` of a box, which is what the edges
 * name.
 *
 * Deliberately free of any vscode dependency.
 */

import { Chain } from './model';
import { ChainTableSource, resolveChain, tablesByLabel } from './validation';
import { DiagramColumn, DiagramEdge } from '../project/diagram';
import { FkCondition, fkConditionText } from '../table/model';

/** A column inside the box of a step. */
export interface ChainDiagramColumn extends DiagramColumn {
	/** What the step's record has to meet in this column, as it reads (`= privat`, `>= 10000`) — shown in place of the type. */
	note?: string;
}

/** The box of one step. */
export interface ChainDiagramTable {
	/** What tells the box apart: the position of its step. */
	id: string;
	/** Number of the step, from 1. */
	step: number;
	/** Workspace-relative path of the table's `.td` file; empty for a table that is not there. */
	path: string;
	/** Logical identity (`schema.name`) of the step's table, as the step says it. */
	label: string;
	schema: string;
	name: string;
	columns: ChainDiagramColumn[];
	/** Always `false`: a box of a chain carries no record count (see DiagramTable.secondary). */
	secondary: boolean;
}

/** The complete diagram of a chain. */
export interface ChainDiagram {
	tables: ChainDiagramTable[];
	/** The foreign keys that join the steps, each from the step that carries the column to the step it points at (by `id`). */
	edges: DiagramEdge[];
	/** The boxes stand in the order of the steps, whichever way the foreign keys point. */
	sequence: true;
}

/** A condition without its column, as the row of that column says it: `= privat`, `in DE, AT`, `!= ∅`. */
function conditionNote(condition: FkCondition): string {
	return fkConditionText({ ...condition, column: 'x' }).slice(2);
}

/**
 * Builds the diagram of a chain. A step that names no table has no box; one
 * whose table is not there has an empty one, so that the chain still shows as
 * it is meant. Only the links nothing is wrong with are drawn (see
 * resolveChain) — what is wrong with the others the form says.
 *
 * A box lists the primary key of its table, the columns a drawn link runs
 * over and the columns the step asks something of; the diagram shows the rest
 * on request. A record a foreign key with conditions points at has to meet
 * those as well (see buildChainGroups in project/chains.ts), so they stand in
 * the box of that record next to the step's own.
 */
export function buildChainDiagram(chain: Chain, entries: ChainTableSource[]): ChainDiagram {
	const resolved = resolveChain(chain, tablesByLabel(entries));
	const steps = Array.isArray(chain.steps) ? chain.steps : [];
	const idOf = (step: number) => `step:${step}`;

	// What every step's record has to meet: its own conditions, then the ones
	// of the foreign keys that point at it.
	const conditions = steps.map((step) => (Array.isArray(step.conditions) ? [...step.conditions] : []));
	const used = steps.map(() => new Set<string>());
	const edges: DiagramEdge[] = [];
	for (const link of resolved.links) {
		used[link.child].add(link.column);
		if (link.parentColumn) {
			used[link.parent].add(link.parentColumn);
		}
		const edge: DiagramEdge = {
			fromTable: idOf(link.child),
			fromColumn: link.column,
			toTable: idOf(link.parent),
			toColumn: link.parentColumn,
		};
		if (link.conditions.length > 0) {
			edge.conditions = link.conditions.map(fkConditionText);
			conditions[link.parent].push(...link.conditions);
		}
		edges.push(edge);
	}

	const tables: ChainDiagramTable[] = [];
	steps.forEach((_step, index) => {
		const label = resolved.labels[index];
		if (!label) {
			return;
		}
		const table = resolved.tables[index];
		const notes = new Map<string, string[]>();
		for (const condition of conditions[index]) {
			const column = (condition.column ?? '').trim();
			if (!column) {
				continue;
			}
			const note = conditionNote(condition);
			const list = notes.get(column) ?? [];
			if (!list.includes(note)) {
				list.push(note);
			}
			notes.set(column, list);
		}
		const cut = label.lastIndexOf('.');
		tables.push({
			id: idOf(index),
			step: index + 1,
			path: resolved.paths[index],
			label,
			// A table that is not there is named the way the step names it.
			schema: table ? table.schema.trim() : cut < 0 ? '' : label.slice(0, cut),
			name: table ? table.name.trim() || label : cut < 0 ? label : label.slice(cut + 1),
			columns: (table?.columns ?? [])
				.filter((column) => column.name.trim().length > 0)
				.map((column): ChainDiagramColumn => {
					const name = column.name.trim();
					const note = notes.get(name);
					return {
						name,
						type: column.type.trim(),
						pk: column.pk,
						fk: column.fk,
						key: column.pk || used[index].has(name) || note !== undefined,
						hidden: column.hidden,
						...(note ? { note: note.join(', ') } : {}),
					};
				}),
			secondary: false,
		});
	});

	// An edge needs both of its boxes — which a resolved link always has.
	return { tables, edges, sequence: true };
}
