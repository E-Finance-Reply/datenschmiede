/**
 * The chains of linked records a project has a run create (see ProjectChain in
 * project/model.ts), read against the chain files and the tables of the
 * workspace: what keeps one from being created (validateProjectChains), and
 * what a run has to create for it (buildChainGroups) — one group of records
 * per step, with the foreign keys that join it to the groups next to it.
 *
 * What a chain itself says, and what is wrong with THAT, is read in
 * chain/validation.ts; here it meets the project: is there a chain of the
 * name, how often is it created, does the project list the tables it needs.
 *
 * Deliberately free of any vscode dependency: the Problems view, the project
 * editor, the plan of a run and the estimate of the generated files all read
 * the chains of a project through this module, so they cannot disagree.
 */

import { Chain } from '../chain/model';
import { ChainIssue, ChainTableSource, resolveChain, tablesByLabel } from '../chain/validation';
import { Project, ProjectChain, chainsOf } from './model';
import { FkCondition, outgoingFkColumn, parseAdditionalRecords } from '../table/model';

export type { ChainTableSource } from '../chain/validation';

/** A chain file as a project needs it (see ChainItem in workspace/items.ts). */
export interface ChainSource {
	relativePath: string;
	/** The name projects refer to the chain by (see chainNameOf in chain/model.ts). */
	name: string;
	/** The parsed chain, `null` for a file that cannot be read. */
	chain: Chain | null;
}

export type ProjectChainIssueKind =
	/** An entry names no chain. */
	| 'chain-name-missing'
	/** `detail`: the name, which no chain file of the workspace carries. */
	| 'chain-not-found'
	/** The chain is still written into the project instead of being a file of its own (see ProjectChain.steps). */
	| 'chain-inline'
	/** The entry has no number of chains to create. */
	| 'chain-records-missing'
	/** `detail`: what was typed instead of a whole number from 1 on. */
	| 'chain-records-invalid'
	/** `detail`: the table a step names, which the project does not list — a run would not generate it. */
	| 'chain-table-not-in-project'
	/** The chain itself has problems — `detail`: its file, `issues`: what is wrong with it. */
	| 'chain-invalid';

/** A single problem of one of the chains a project selects. */
export interface ProjectChainIssue {
	/** Index of the entry in `Project.chains`. */
	chain: number;
	kind: ProjectChainIssueKind;
	/** Index of the step the problem is about, where it is about one. */
	step?: number;
	detail?: string;
	/** `chain-invalid` only: the problems of the chain's own definition (see validateChain). */
	issues?: ChainIssue[];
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
	/** Identifies the group within a plan: `chain:<index in the project>:<step index>`. */
	id: string;
	/** What the messages of a run call the chain: its name. */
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

/** What a chain of a project is called where its entry has no name: its number. */
export function chainTitle(chain: Pick<ProjectChain, 'name'>, index: number): string {
	return (chain.name ?? '').trim() || `#${index + 1}`;
}

/**
 * The chain files of the workspace by name. Of two files with the same name
 * the first one counts, as everywhere else; a file that cannot be read defines
 * no chain.
 */
export function chainsByName(sources: ChainSource[]): Map<string, ChainSource> {
	const byName = new Map<string, ChainSource>();
	for (const source of sources) {
		if (source.chain && !byName.has(source.name)) {
			byName.set(source.name, source);
		}
	}
	return byName;
}

function toChainCondition(condition: FkCondition): ChainCondition {
	return { column: condition.column.trim(), operator: condition.operator.trim() || '=', value: condition.value.trim() };
}

/** One entry of a project read against the workspace: its problems, and — only where it has none — its groups. */
function resolveProjectChain(
	selected: ProjectChain,
	chainIndex: number,
	byName: Map<string, ChainSource>,
	byLabel: Map<string, ChainTableSource>,
	listed: ReadonlySet<string>,
	limit: number | undefined,
): { issues: ProjectChainIssue[]; groups: ChainGroup[] } {
	const issues: ProjectChainIssue[] = [];
	if (Array.isArray(selected.steps)) {
		// Nothing else is said about a chain that has to move first.
		return { issues: [{ chain: chainIndex, kind: 'chain-inline' }], groups: [] };
	}

	const rawRecords = (selected.records ?? '').trim();
	const records = parseAdditionalRecords(rawRecords);
	if (rawRecords === '') {
		issues.push({ chain: chainIndex, kind: 'chain-records-missing' });
	} else if (records === null) {
		issues.push({ chain: chainIndex, kind: 'chain-records-invalid', detail: rawRecords });
	}

	const name = (selected.name ?? '').trim();
	if (!name) {
		issues.push({ chain: chainIndex, kind: 'chain-name-missing' });
		return { issues, groups: [] };
	}
	const source = byName.get(name);
	const chain = source?.chain;
	if (!source || !chain) {
		issues.push({ chain: chainIndex, kind: 'chain-not-found', detail: name });
		return { issues, groups: [] };
	}

	const resolved = resolveChain(chain, byLabel);
	if (resolved.issues.length > 0) {
		issues.push({ chain: chainIndex, kind: 'chain-invalid', detail: source.relativePath, issues: resolved.issues });
	}
	// A table the project does not list would not be generated. Said once per
	// table, at the first step that names it.
	const unlisted = new Set<string>();
	resolved.labels.forEach((label, step) => {
		if (resolved.tables[step] && !listed.has(resolved.paths[step]) && !unlisted.has(label)) {
			unlisted.add(label);
			issues.push({ chain: chainIndex, kind: 'chain-table-not-in-project', step, detail: label });
		}
	});

	if (issues.length > 0 || records === null) {
		return { issues, groups: [] };
	}

	const steps = chain.steps;
	const count = limit === undefined ? records : Math.min(records, limit);
	const groups = steps.map((step, index): ChainGroup => ({
		id: `chain:${chainIndex}:${index}`,
		chain: name,
		chainIndex,
		step: index + 1,
		table: resolved.labels[index],
		count,
		conditions: (Array.isArray(step.conditions) ? step.conditions : []).map(toChainCondition),
		links: [],
		keep: [],
		claim: null,
	}));
	for (const link of resolved.links) {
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
		const carrier = resolved.tables[link.child];
		if (carrier && outgoingFkColumn(carrier, child.table)?.name.trim() === link.column) {
			child.claim = link.column;
		}
	}
	return { issues, groups };
}

function resolveProjectChains(
	project: Project,
	chains: ChainSource[],
	tables: ChainTableSource[],
	limit?: number,
): { issues: ProjectChainIssue[]; groups: ChainGroup[] } {
	const selected = chainsOf(project);
	if (selected.length === 0) {
		return { issues: [], groups: [] };
	}
	const byName = chainsByName(chains);
	const byLabel = tablesByLabel(tables);
	const listed = new Set(project.tables.map((table) => table.path));
	const issues: ProjectChainIssue[] = [];
	const groups: ChainGroup[] = [];
	selected.forEach((chain, index) => {
		const resolved = resolveProjectChain(chain, index, byName, byLabel, listed, limit);
		issues.push(...resolved.issues);
		groups.push(...resolved.groups);
	});
	return { issues, groups };
}

/** Everything that keeps the chains of a project from being created, entry by entry. */
export function validateProjectChains(project: Project, chains: ChainSource[], tables: ChainTableSource[]): ProjectChainIssue[] {
	return resolveProjectChains(project, chains, tables).issues;
}

/**
 * The groups of records a run creates for the chains of a project, in the
 * order of chains and steps. A chain with a problem contributes nothing: it is
 * reported (validateProjectChains) and a run refuses to start over it.
 *
 * @param limit An upper bound for the number of chains (a handful for a preview).
 */
export function buildChainGroups(project: Project, chains: ChainSource[], tables: ChainTableSource[], limit?: number): ChainGroup[] {
	return resolveProjectChains(project, chains, tables, limit).groups;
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
 * The table files the steps of a chain name, each once, in the order of the
 * steps — what a project has to list for the chain to be created (selecting a
 * chain in the project editor adds them).
 */
export function chainTablePaths(chain: Chain, tables: ChainTableSource[]): string[] {
	const paths = resolveChain(chain, tablesByLabel(tables)).paths.filter((path) => path !== '');
	return [...new Set(paths)];
}
