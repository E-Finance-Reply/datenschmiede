/**
 * A chain of linked records (see Chain in chain/model.ts) read against the
 * tables of the workspace: which foreign keys join its steps, and what is
 * wrong with it (validateChain).
 *
 * This is the chain on its own, as its file says it — whether a project that
 * uses it lists the tables, and how often it is created, is the project's
 * matter (see project/chains.ts, which builds on resolveChain).
 *
 * Deliberately free of any vscode dependency: the Problems view, the chain
 * editor, the plan of a run and the estimate of the generated files all read a
 * chain through this module, so they cannot disagree about it.
 */

import { Chain } from './model';
import { FK_CONDITION_OPERATORS, FkCondition, Table, fkConditionNeedsValue, fkConditionsOf } from '../table/model';

/** A table file as the chains need it (see TableItem in workspace/items.ts). */
export interface ChainTableSource {
	relativePath: string;
	/** Logical identity (`schema.name`), falling back to the path. */
	label: string;
	table: Table | null;
}

export type ChainIssueKind =
	| 'chain-no-steps'
	/** A step names no table. */
	| 'chain-table-missing'
	/** `detail`: the table a step names, which no file of the workspace defines. */
	| 'chain-table-not-found'
	/** `detail`: the table, `detail2`: the lookup list that leads it — one record per list row, so none can be added. */
	| 'chain-table-lookup-led'
	/** A step after the first does not say which foreign key joins it to the step before. */
	| 'chain-link-missing'
	/** `detail`: `table.column`, which is no foreign key column (any more). */
	| 'chain-link-not-found'
	/** `detail`: `table.column`, a foreign key that does not join the tables of the two steps. */
	| 'chain-link-unrelated'
	/** `detail`: the table both steps name — a reference of a table to itself (a hierarchy) cannot be part of a chain. */
	| 'chain-link-self'
	/** `detail`: `table.column`, which would have to point at the record before AND the one after. */
	| 'chain-link-twice'
	| 'chain-condition-column-missing'
	/** `detail`: the column, `detail2`: the table that has none of that name. */
	| 'chain-condition-column-not-found'
	/** `detail`: the comparison that is none of FK_CONDITION_OPERATORS. */
	| 'chain-condition-operator-invalid'
	/** `detail`: the column whose comparison needs a value. */
	| 'chain-condition-value-missing';

/** A single problem found in a chain. */
export interface ChainIssue {
	/** Index of the step the problem belongs to; absent for a problem of the chain as a whole. */
	step?: number;
	/** Index of the condition within the step, for the problems of one. */
	condition?: number;
	kind: ChainIssueKind;
	detail?: string;
	detail2?: string;
}

/** A foreign key that joins two steps of a chain: the step that carries the column, and the one it points at. */
export interface ResolvedChainLink {
	/** Index of the step the link was chosen on (the later of the two). */
	step: number;
	/** Index of the step whose table carries the foreign key column. */
	child: number;
	/** Index of the step whose record the foreign key points at. */
	parent: number;
	column: string;
	/** The column of the parent's table the foreign key refers to; empty where it names none. */
	parentColumn: string;
	/** The conditions of the foreign key itself — the record it points at has to meet them as well. */
	conditions: FkCondition[];
}

/** A chain read against the tables: its problems, the table of every step and the foreign keys between them. */
export interface ResolvedChain {
	issues: ChainIssue[];
	/** Logical name of every step's table, as the step says it; empty where it names none. */
	labels: string[];
	/** The table of every step, `null` where there is none of that name. */
	tables: (Table | null)[];
	/** Workspace-relative path of every step's table file, '' where there is none. */
	paths: string[];
	/** Only the links nothing is wrong with. */
	links: ResolvedChainLink[];
}

/**
 * The tables of the workspace by logical name. Of two files with the same name
 * the first one counts, as everywhere else.
 */
export function tablesByLabel(entries: ChainTableSource[]): Map<string, ChainTableSource> {
	const byLabel = new Map<string, ChainTableSource>();
	for (const entry of entries) {
		if (entry.table && !byLabel.has(entry.label)) {
			byLabel.set(entry.label, entry);
		}
	}
	return byLabel;
}

/** Reads one chain against the tables of the workspace (see tablesByLabel). */
export function resolveChain(chain: Chain, byLabel: Map<string, ChainTableSource>): ResolvedChain {
	const issues: ChainIssue[] = [];
	const steps = Array.isArray(chain.steps) ? chain.steps : [];
	if (steps.length === 0) {
		issues.push({ kind: 'chain-no-steps' });
	}

	const labels = steps.map((step) => (step.table ?? '').trim());
	const sources = labels.map((label) => (label ? byLabel.get(label) : undefined));
	const tables = sources.map((source) => source?.table ?? null);
	const links: ResolvedChainLink[] = [];

	steps.forEach((step, index) => {
		const label = labels[index];
		const table = tables[index];
		if (!label) {
			issues.push({ step: index, kind: 'chain-table-missing' });
		} else if (!table) {
			issues.push({ step: index, kind: 'chain-table-not-found', detail: label });
		} else if (table.drivingLookup.trim()) {
			issues.push({ step: index, kind: 'chain-table-lookup-led', detail: label, detail2: table.drivingLookup.trim() });
		}

		(Array.isArray(step.conditions) ? step.conditions : []).forEach((condition, conditionIndex) => {
			const at = { step: index, condition: conditionIndex };
			const column = (condition.column ?? '').trim();
			const operator = (condition.operator ?? '').trim() || '=';
			if (!column) {
				issues.push({ ...at, kind: 'chain-condition-column-missing' });
			} else if (table && !table.columns.some((c) => c.name.trim() === column)) {
				issues.push({ ...at, kind: 'chain-condition-column-not-found', detail: column, detail2: label });
			}
			if (!(FK_CONDITION_OPERATORS as readonly string[]).includes(operator)) {
				issues.push({ ...at, kind: 'chain-condition-operator-invalid', detail: operator });
			} else if (fkConditionNeedsValue(operator) && (condition.value ?? '').trim() === '') {
				issues.push({ ...at, kind: 'chain-condition-value-missing', detail: column });
			}
		});

		if (index === 0) {
			// The first step has nothing before it to be joined to.
			return;
		}
		const previous = labels[index - 1];
		const linkTable = (step.link?.table ?? '').trim();
		const linkColumn = (step.link?.column ?? '').trim();
		if (!table || !tables[index - 1]) {
			// A missing table is reported above; without it there is no foreign key to choose.
			return;
		}
		if (label === previous) {
			issues.push({ step: index, kind: 'chain-link-self', detail: label });
			return;
		}
		if (!linkTable || !linkColumn) {
			issues.push({ step: index, kind: 'chain-link-missing' });
			return;
		}
		const child = linkTable === label ? index : linkTable === previous ? index - 1 : -1;
		const named = `${linkTable}.${linkColumn}`;
		if (child < 0) {
			issues.push({ step: index, kind: 'chain-link-unrelated', detail: named });
			return;
		}
		const parent = child === index ? index - 1 : index;
		const carrier = tables[child];
		if (!carrier) {
			// Its table is missing, which is said above.
			return;
		}
		const column = carrier.columns.find((c) => c.fk && c.name.trim() === linkColumn);
		if (!column) {
			issues.push({ step: index, kind: 'chain-link-not-found', detail: named });
		} else if (column.fkTable.trim() !== labels[parent]) {
			issues.push({ step: index, kind: 'chain-link-unrelated', detail: named });
		} else if (links.some((link) => link.child === child && link.column === linkColumn)) {
			// One column holds one value: it cannot point at the record before and the one after.
			issues.push({ step: index, kind: 'chain-link-twice', detail: named });
		} else {
			links.push({ step: index, child, parent, column: linkColumn, parentColumn: column.fkColumn.trim(), conditions: fkConditionsOf(column) });
		}
	});

	return { issues, labels, tables, paths: sources.map((source) => source?.relativePath ?? ''), links };
}

/** Everything that keeps a chain from being created, step by step. */
export function validateChain(chain: Chain, entries: ChainTableSource[]): ChainIssue[] {
	return resolveChain(chain, tablesByLabel(entries)).issues;
}

/**
 * The foreign keys that can join a step's table to the table of the step
 * before, for the editor to choose from: every foreign key column of either
 * table that points at the other one, the ones of the step's own table first.
 */
export function chainLinkOptions(
	table: { label: string; table: Table | null },
	previous: { label: string; table: Table | null },
): { table: string; column: string }[] {
	if (!table.label || !previous.label || table.label === previous.label) {
		return [];
	}
	const between = (from: { label: string; table: Table | null }, to: string) =>
		(from.table?.columns ?? [])
			.filter((column) => column.fk && column.name.trim() !== '' && column.fkTable.trim() === to)
			.map((column) => ({ table: from.label, column: column.name.trim() }));
	return [...between(table, previous.label), ...between(previous, table.label)];
}
