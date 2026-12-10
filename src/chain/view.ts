/**
 * What the chain editor is handed by the extension host next to the chain
 * itself (see buildDerivedState in chain/editorProvider.ts): the tables a step
 * can name, with what the form offers of each — its columns for the
 * conditions, its foreign keys for the links — and the problems of the chain
 * as it stands, already worded.
 *
 * The rules themselves live in chain/validation.ts; the webview only shows
 * what comes out of them here (media/chain.js holds no copy). Deliberately
 * free of any vscode dependency.
 */

import { Chain } from './model';
import { ChainIssueKind, ChainTableSource, validateChain } from './validation';
import { formatChainIssueMessage } from '../diagnosticMessages';

/** A table of the workspace as the chain editor offers it for a step. */
export interface ChainTableOption {
	/** Logical identity (`schema.name`) — what a step stores as its table. */
	label: string;
	/** Names of its columns, in the order of the table: what a condition can look at. */
	columns: string[];
	/** Its foreign key columns: what can join it to another table (see chainLinkOptions in chain/validation.ts). */
	foreignKeys: { column: string; table: string; targetColumn: string }[];
	/** Name of the lookup list that leads the table — it gets one record per list row, so a chain cannot create one in it. */
	drivingLookup?: string;
}

/** A problem of the chain, placed and worded for the form. */
export interface ChainProblem {
	/** Index of the step it belongs to; absent for a problem of the chain as a whole. */
	step?: number;
	/** Index of the condition within the step, for the problems of one. */
	condition?: number;
	/** Says which field of the step or condition the problem is about. */
	kind: ChainIssueKind;
	message: string;
}

/**
 * The tables a step of a chain can name: every table of the workspace, by
 * logical name — a chain is no part of a project, so it knows of no selection.
 * Of two files with the same name the first one counts, as in validateChain.
 */
export function buildChainTableOptions(entries: ChainTableSource[]): ChainTableOption[] {
	const seen = new Set<string>();
	const options: ChainTableOption[] = [];
	for (const entry of entries) {
		if (!entry.table || seen.has(entry.label)) {
			continue;
		}
		seen.add(entry.label);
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

/**
 * The problems of a chain (see validateChain), each with the message the
 * Problems view shows for it.
 *
 * @param title What the chain is called (see chainNameOf in chain/model.ts).
 */
export function buildChainProblems(chain: Chain, entries: ChainTableSource[], title: string): ChainProblem[] {
	return validateChain(chain, entries).map((issue) => ({
		...(issue.step !== undefined ? { step: issue.step } : {}),
		...(issue.condition !== undefined ? { condition: issue.condition } : {}),
		kind: issue.kind,
		message: formatChainIssueMessage(issue, title),
	}));
}
