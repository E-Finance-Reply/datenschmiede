/**
 * Chains of linked records (see Chain in project/model.ts) read against the
 * tables of the workspace: what is wrong with a chain (validateChains), and
 * what a run has to create for one (buildChainGroups) — one group of records
 * per step, with the foreign keys that join it to the groups next to it.
 *
 * Deliberately free of any vscode dependency: the Problems view, the project
 * editor, the plan of a run and the estimate of the generated files all read
 * a chain through this module, so they cannot disagree about it.
 */

import { Chain, Project, chainsOf } from './model';
import {
	FK_CONDITION_OPERATORS,
	FkCondition,
	Table,
	fkConditionNeedsValue,
	fkConditionsOf,
	outgoingFkColumn,
	parseAdditionalRecords,
} from '../table/model';

/** A table file as the chains need it (see TableItem in workspace/items.ts). */
export interface ChainTableSource {
	relativePath: string;
	/** Logical identity (`schema.name`), falling back to the path. */
	label: string;
	table: Table | null;
}

export type ChainIssueKind =
	/** The chain has no number of records. */
	| 'chain-records-missing'
	/** `detail`: what was typed instead of a whole number from 1 on. */
	| 'chain-records-invalid'
	| 'chain-no-steps'
	/** A step names no table. */
	| 'chain-table-missing'
	/** `detail`: the table a step names, which no file of the workspace defines. */
	| 'chain-table-not-found'
	/** `detail`: the table a step names, which the project does not list — a run would not generate it. */
	| 'chain-table-not-in-project'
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

/** A single problem found in a chain of a project. */
export interface ChainIssue {
	/** Index of the chain in `Project.chains`. */
	chain: number;
	/** Index of the step the problem belongs to; absent for a problem of the chain as a whole. */
	step?: number;
	/** Index of the condition within the step, for the problems of one. */
	condition?: number;
	kind: ChainIssueKind;
	detail?: string;
	detail2?: string;
}

/** A condition in the form a plan carries it (see PlanColumn.fk_conditions). */
export interface ChainCondition {
	column: string;
	operator: string;
	value: string;
}

/**
 * The records one step of a chain asks of its table: `count` records that meet
 * `conditions`, each joined by `links` to the record of the same chain in
 * another group.
 */
export interface ChainGroup {
	/** Identifies the group within a plan: `chain:<chain index>:<step index>`. */
	id: string;
	/** What the messages of a run call the chain: its name, or `#2` for an unnamed second one. */
	chain: string;
	chainIndex: number;
	/** Number of the step, from 1. */
	step: number;
	/** Logical identity of the step's table. */
	table: string;
	count: number;
	/** What the step asks for, plus the conditions of every foreign key that points at its records. */
	conditions: ChainCondition[];
	/** Foreign key columns of this table that point at the records of another group. */
	links: { column: string; table: string; group: string }[];
	/** Columns of this table a link of another group reads its value from — they are never left empty. */
	keep: string[];
	/**
	 * Name of the table's foreign key that decides its records, when a link runs
	 * over that very column: the group's records are then not added but taken
	 * from the records the linked parent gets anyway ("one of the orders of that
	 * customer"), so that the number of records per parent stays what the project
	 * asks for. `null`: the records are added to the table.
	 */
	claim: string | null;
}

/** What a chain is called where it has no name: its number. */
export function chainTitle(chain: Pick<Chain, 'name'>, index: number): string {
	return (chain.name ?? '').trim() || `#${index + 1}`;
}

function toChainCondition(condition: FkCondition): ChainCondition {
	return { column: condition.column.trim(), operator: condition.operator.trim() || '=', value: condition.value.trim() };
}

/** One chain read against the tables: its problems, and — only where it has none — its groups. */
function resolveChain(
	chain: Chain,
	chainIndex: number,
	byLabel: Map<string, ChainTableSource>,
	listed: ReadonlySet<string>,
	limit: number | undefined,
): { issues: ChainIssue[]; groups: ChainGroup[] } {
	const issues: ChainIssue[] = [];
	const steps = Array.isArray(chain.steps) ? chain.steps : [];

	const rawRecords = (chain.records ?? '').trim();
	const records = parseAdditionalRecords(rawRecords);
	if (rawRecords === '') {
		issues.push({ chain: chainIndex, kind: 'chain-records-missing' });
	} else if (records === null) {
		issues.push({ chain: chainIndex, kind: 'chain-records-invalid', detail: rawRecords });
	}
	if (steps.length === 0) {
		issues.push({ chain: chainIndex, kind: 'chain-no-steps' });
	}

	const labels = steps.map((step) => (step.table ?? '').trim());
	const tables = labels.map((label) => (label ? byLabel.get(label)?.table ?? null : null));
	/** The foreign keys that join the steps: the step that carries the column, the one it points at. */
	const links: { step: number; child: number; parent: number; column: string; parentColumn: string; conditions: FkCondition[] }[] = [];

	steps.forEach((step, index) => {
		const label = labels[index];
		const table = tables[index];
		if (!label) {
			issues.push({ chain: chainIndex, step: index, kind: 'chain-table-missing' });
		} else if (!table) {
			issues.push({ chain: chainIndex, step: index, kind: 'chain-table-not-found', detail: label });
		} else if (!listed.has(byLabel.get(label)?.relativePath ?? '')) {
			issues.push({ chain: chainIndex, step: index, kind: 'chain-table-not-in-project', detail: label });
		} else if (table.drivingLookup.trim()) {
			issues.push({ chain: chainIndex, step: index, kind: 'chain-table-lookup-led', detail: label, detail2: table.drivingLookup.trim() });
		}

		(Array.isArray(step.conditions) ? step.conditions : []).forEach((condition, conditionIndex) => {
			const at = { chain: chainIndex, step: index, condition: conditionIndex };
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
			issues.push({ chain: chainIndex, step: index, kind: 'chain-link-self', detail: label });
			return;
		}
		if (!linkTable || !linkColumn) {
			issues.push({ chain: chainIndex, step: index, kind: 'chain-link-missing' });
			return;
		}
		const child = linkTable === label ? index : linkTable === previous ? index - 1 : -1;
		const named = `${linkTable}.${linkColumn}`;
		if (child < 0) {
			issues.push({ chain: chainIndex, step: index, kind: 'chain-link-unrelated', detail: named });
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
			issues.push({ chain: chainIndex, step: index, kind: 'chain-link-not-found', detail: named });
		} else if (column.fkTable.trim() !== labels[parent]) {
			issues.push({ chain: chainIndex, step: index, kind: 'chain-link-unrelated', detail: named });
		} else if (links.some((link) => link.child === child && link.column === linkColumn)) {
			// One column holds one value: it cannot point at the record before and the one after.
			issues.push({ chain: chainIndex, step: index, kind: 'chain-link-twice', detail: named });
		} else {
			links.push({ step: index, child, parent, column: linkColumn, parentColumn: column.fkColumn.trim(), conditions: fkConditionsOf(column) });
		}
	});

	if (issues.length > 0 || records === null) {
		return { issues, groups: [] };
	}

	const title = chainTitle(chain, chainIndex);
	const count = limit === undefined ? records : Math.min(records, limit);
	const groups = steps.map((step, index): ChainGroup => ({
		id: `chain:${chainIndex}:${index}`,
		chain: title,
		chainIndex,
		step: index + 1,
		table: labels[index],
		count,
		conditions: (Array.isArray(step.conditions) ? step.conditions : []).map(toChainCondition),
		links: [],
		keep: [],
		claim: null,
	}));
	for (const link of links) {
		const child = groups[link.child];
		const parent = groups[link.parent];
		child.links.push({ column: link.column, table: parent.table, group: parent.id });
		if (link.parentColumn && !parent.keep.includes(link.parentColumn)) {
			parent.keep.push(link.parentColumn);
		}
		// A foreign key with conditions only points at records that meet them —
		// so the record a chain makes it point at has to meet them as well.
		for (const condition of link.conditions.map(toChainCondition)) {
			if (!parent.conditions.some((c) => c.column === condition.column && c.operator === condition.operator && c.value === condition.value)) {
				parent.conditions.push(condition);
			}
		}
		const carrier = tables[link.child];
		if (carrier && outgoingFkColumn(carrier, child.table)?.name.trim() === link.column) {
			child.claim = link.column;
		}
	}
	return { issues, groups };
}

function resolveChains(project: Project, entries: ChainTableSource[], limit?: number): { issues: ChainIssue[]; groups: ChainGroup[] } {
	const chains = chainsOf(project);
	if (chains.length === 0) {
		return { issues: [], groups: [] };
	}
	// Of two files with the same logical name the first one counts, as everywhere else.
	const byLabel = new Map<string, ChainTableSource>();
	for (const entry of entries) {
		if (entry.table && !byLabel.has(entry.label)) {
			byLabel.set(entry.label, entry);
		}
	}
	const listed = new Set(project.tables.map((table) => table.path));
	const issues: ChainIssue[] = [];
	const groups: ChainGroup[] = [];
	chains.forEach((chain, index) => {
		const resolved = resolveChain(chain, index, byLabel, listed, limit);
		issues.push(...resolved.issues);
		groups.push(...resolved.groups);
	});
	return { issues, groups };
}

/** Everything that keeps the chains of a project from being created, chain by chain and step by step. */
export function validateChains(project: Project, entries: ChainTableSource[]): ChainIssue[] {
	return resolveChains(project, entries).issues;
}

/**
 * The groups of records a run creates for the chains of a project, in the
 * order of chains and steps. A chain with a problem contributes nothing: it is
 * reported (validateChains) and a run refuses to start over it.
 *
 * @param limit An upper bound for the number of chains (a handful for a preview).
 */
export function buildChainGroups(project: Project, entries: ChainTableSource[], limit?: number): ChainGroup[] {
	return resolveChains(project, entries, limit).groups;
}

/**
 * How many records the chains add to each table (by logical identity): the
 * groups whose records come on top. A group that takes its records from the
 * ones a parent gets anyway (see ChainGroup.claim) adds none.
 */
export function chainRecordsByTable(groups: ChainGroup[]): Map<string, number> {
	const added = new Map<string, number>();
	for (const group of groups) {
		if (group.claim === null) {
			added.set(group.table, (added.get(group.table) ?? 0) + group.count);
		}
	}
	return added;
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
