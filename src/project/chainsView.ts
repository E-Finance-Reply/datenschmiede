/**
 * What the "Chains" tab of the project editor is handed by the extension host
 * (see buildDerivedState in project/editorProvider.ts): the tables a step can
 * name, with what the tab offers of each — its columns for the conditions, its
 * foreign keys for the links — and the problems of the chains as they stand,
 * already worded.
 *
 * The rules themselves live in project/chains.ts; the webview only shows what
 * comes out of them here (media/project.js holds no copy). Deliberately free
 * of any vscode dependency.
 */

import { Project, chainsOf } from './model';
import { ChainIssueKind, ChainTableSource, chainTitle, validateChains } from './chains';
import { formatChainIssueMessage } from '../diagnosticMessages';

/** A table of the project as the chains tab offers it for a step. */
export interface ChainTableOption {
	/** Logical identity (`schema.name`) — what a step stores as its table. */
	label: string;
	/** Names of its columns, in the order of the table: what a condition can look at. */
	columns: string[];
	/** Its foreign key columns: what can join it to another table (see chainLinkOptions in project/chains.ts). */
	foreignKeys: { column: string; table: string; targetColumn: string }[];
	/** Name of the lookup list that leads the table — it gets one record per list row, so a chain cannot create one in it. */
	drivingLookup?: string;
}

/** A problem of a chain, placed and worded for the tab. */
export interface ChainProblem {
	/** Index of the chain in `Project.chains`. */
	chain: number;
	/** Index of the step it belongs to; absent for a problem of the chain as a whole. */
	step?: number;
	/** Index of the condition within the step, for the problems of one. */
	condition?: number;
	/** Says which field of the chain, step or condition the problem is about. */
	kind: ChainIssueKind;
	message: string;
}

/**
 * The tables a step of a chain can name: the ones the project lists, by
 * logical name. Of two files with the same name the first one counts, as in
 * validateChains — offered only if that one is part of the project.
 */
export function buildChainTableOptions(project: Project, entries: ChainTableSource[]): ChainTableOption[] {
	const listed = new Set(project.tables.map((table) => table.path));
	const seen = new Set<string>();
	const options: ChainTableOption[] = [];
	for (const entry of entries) {
		if (!entry.table || seen.has(entry.label)) {
			continue;
		}
		seen.add(entry.label);
		if (!listed.has(entry.relativePath)) {
			continue;
		}
		const drivingLookup = entry.table.drivingLookup.trim();
		options.push({
			label: entry.label,
			columns: entry.table.columns.map((column) => column.name.trim()).filter((name) => name !== ''),
			foreignKeys: entry.table.columns
				.filter((column) => column.fk && column.name.trim() !== '' && column.fkTable.trim() !== '')
				.map((column) => ({ column: column.name.trim(), table: column.fkTable.trim(), targetColumn: column.fkColumn.trim() })),
			...(drivingLookup ? { drivingLookup } : {}),
		});
	}
	return options.sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
}

/** The problems of a project's chains (see validateChains), each with the message the Problems view shows for it. */
export function buildChainProblems(project: Project, entries: ChainTableSource[]): ChainProblem[] {
	const chains = chainsOf(project);
	return validateChains(project, entries).map((issue) => ({
		chain: issue.chain,
		...(issue.step !== undefined ? { step: issue.step } : {}),
		...(issue.condition !== undefined ? { condition: issue.condition } : {}),
		kind: issue.kind,
		message: formatChainIssueMessage(issue, chainTitle(chains[issue.chain] ?? { name: '' }, issue.chain)),
	}));
}
