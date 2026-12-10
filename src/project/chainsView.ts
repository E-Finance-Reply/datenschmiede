/**
 * What the "Chains" tab of the project editor is handed by the extension host
 * (see buildDerivedState in project/editorProvider.ts): the chains of the
 * workspace a project can select, and the problems of the ones it has
 * selected, already worded.
 *
 * A chain is defined in a file of its own (see chain/model.ts) and edited in
 * the chain editor; the tab only picks and counts. The rules live in
 * project/chains.ts; the webview shows what comes out of them here
 * (media/project.js holds no copy). Deliberately free of any vscode
 * dependency.
 */

import { Project, chainsOf } from './model';
import { ChainSource, ChainTableSource, ProjectChainIssueKind, chainTitle, chainsByName, validateProjectChains } from './chains';
import { formatProjectChainIssueMessage } from '../diagnosticMessages';

/** A chain of the workspace as the chains tab offers it. */
export interface ProjectChainOption {
	/** The name a project selects the chain by (see chainNameOf in chain/model.ts). */
	name: string;
	/** Workspace-relative path of its `.tdchain` file — what "open" opens. */
	path: string;
	/** The tables of its steps, in their order, as the steps name them ('' for a step without one) — the chain at a glance. */
	steps: string[];
	/** Its description, for the tooltip of the row. */
	description: string;
}

/** A problem of a chain the project selects, placed and worded for the tab. */
export interface ProjectChainProblem {
	/** Index of the entry in `Project.chains`. */
	chain: number;
	/** Says what the problem is about: the count for `chain-records-…`, otherwise the chain as a whole. */
	kind: ProjectChainIssueKind;
	message: string;
}

/**
 * The chains a project can select: every chain file of the workspace that can
 * be read, by name. Of two files with the same name the first one counts, as
 * in validateProjectChains — the other one cannot be told apart by a project
 * and is not offered (the Problems view names the two).
 */
export function buildProjectChainOptions(chains: ChainSource[]): ProjectChainOption[] {
	return [...chainsByName(chains).values()]
		.map((source) => ({
			name: source.name,
			path: source.relativePath,
			steps: (source.chain?.steps ?? []).map((step) => (step.table ?? '').trim()),
			description: (source.chain?.description ?? '').trim(),
		}))
		.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** The problems of the chains a project selects (see validateProjectChains), each with the message the Problems view shows for it. */
export function buildProjectChainProblems(project: Project, chains: ChainSource[], tables: ChainTableSource[]): ProjectChainProblem[] {
	const selected = chainsOf(project);
	return validateProjectChains(project, chains, tables).map((issue) => ({
		chain: issue.chain,
		kind: issue.kind,
		message: formatProjectChainIssueMessage(issue, chainTitle(selected[issue.chain] ?? { name: '' }, issue.chain)),
	}));
}
