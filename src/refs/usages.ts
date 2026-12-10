/**
 * Where something is used: the places in the workspace that name a table, a
 * column, a lookup list, a column of a list, a custom generator, a file
 * generator or a chain — for "Show Usages" and for the warning before a file
 * is deleted.
 *
 * Two kinds of place are told apart:
 *
 * - A **reference** is a place refs/sites.ts knows: a rename follows it, and a
 *   missing target is reported there in the Problems view.
 * - A **mention** is the name as a text in the Python code of a generator
 *   (`ctx.table("shop.orders")`). It is shown because it will break like a
 *   reference does, but never changed: whether a string in code means this
 *   table is not something a search can know.
 *
 * Free of any vscode dependency.
 */

import { fileGeneratorsByName, generatorsById } from '../generator/base';
import { chainNameOf } from '../chain/model';
import { findStepLines, parseChainText } from '../chain/toml';
import { findChainLines, parseProjectText } from '../project/toml';
import { logicalTableName } from '../table/model';
import { tomlString } from '../tomlUtil';
import { findColumnLineInfo, findOutputLine, findOutputParamLine, parseTableText } from '../table/toml';
import { RefFile, RefWorkspace } from './rename';
import { ChainSite, RefSymbol, SiteField, chainSites, projectChainSites, referenceSites, sameSymbol } from './sites';

export interface Usage {
	/** File the usage is in. */
	path: string;
	/** What the file defines: the logical name of a table, the name of a chain or a project, or the file itself for code. */
	owner: string;
	/** Column of the table the usage belongs to; empty for the table itself and for code. */
	column: string;
	/** What kind of place it is: a field of refs/sites.ts, a line of code, a table or a chain a project lists, or a place in a chain. */
	field: SiteField | 'mention' | 'project' | 'project_chain' | ChainSite['field'];
	/** What tells places of one kind apart: a parameter name, the path of a structure node, the number of a step. */
	detail: string;
	/** 0-based line of the place in the file, as close as a scan of the text gets. */
	line: number;
}

/** The name of a symbol as it would be written in code, or `null` for one too short or too common to search for. */
function mentionText(symbol: RefSymbol): string | null {
	switch (symbol.kind) {
		case 'table':
			return symbol.label;
		case 'lookup':
			return symbol.name;
		default:
			// A column name ("id", "name") occurs in every other line of code; a
			// generator is not named in code at all.
			return null;
	}
}

/** Lines of a text that hold `name` as a whole quoted string. */
function quotedLines(text: string, name: string): number[] {
	const lines: number[] = [];
	text.split('\n').forEach((line, index) => {
		if (line.includes(`"${name}"`) || line.includes(`'${name}'`)) {
			lines.push(index);
		}
	});
	return lines;
}

/**
 * Every usage of a symbol in the workspace: references first, in the order of
 * the files, then mentions.
 */
export function findUsages(workspace: RefWorkspace, symbol: RefSymbol): Usage[] {
	const generators = generatorsById(workspace.generatorList);
	const fileGenerators = fileGeneratorsByName(workspace.generatorList);
	const usages: Usage[] = [];
	for (const file of workspace.tables) {
		let table;
		try {
			table = parseTableText(file.text);
		} catch {
			continue;
		}
		const ownLabel = logicalTableName(table) || file.path;
		const columnLines = findColumnLineInfo(file.text);
		const outputLine = findOutputLine(file.text);
		for (const site of referenceSites(table, ownLabel, generators, fileGenerators)) {
			if (!sameSymbol(site.symbol, symbol)) {
				continue;
			}
			const position = columnLines[site.columnIndex];
			usages.push({
				path: file.path,
				owner: ownLabel,
				column: site.columnIndex >= 0 ? table.columns[site.columnIndex].name.trim() : '',
				field: site.field,
				detail: site.detail,
				line:
					site.columnIndex >= 0
						? (position?.nameLine ?? position?.columnsLine ?? 0)
						: site.field === 'driving_lookup'
							? 0
							: site.field === 'output_param'
								? (findOutputParamLine(file.text, site.detail) ?? outputLine)
								: outputLine,
			});
		}
	}

	// The chains: owner is the chain, detail the number of its step.
	for (const file of workspace.chains ?? []) {
		let chain;
		try {
			chain = parseChainText(file.text);
		} catch {
			continue;
		}
		const stepLines = findStepLines(file.text);
		for (const site of chainSites(chain)) {
			if (!sameSymbol(site.symbol, symbol)) {
				continue;
			}
			usages.push({
				path: file.path,
				owner: chainNameOf(chain, file.path),
				column: '',
				field: site.field,
				detail: String(site.step + 1),
				line: stepLines[site.step] ?? 0,
			});
		}
	}

	// The projects that select a chain: owner is the project.
	if (symbol.kind === 'chain') {
		for (const file of workspace.projects ?? []) {
			let project;
			try {
				project = parseProjectText(file.text);
			} catch {
				continue;
			}
			const chainLines = findChainLines(file.text);
			for (const site of projectChainSites(project)) {
				if (!sameSymbol(site.symbol, symbol)) {
					continue;
				}
				usages.push({
					path: file.path,
					owner: project.name.trim() || file.path,
					column: '',
					field: 'project_chain',
					detail: '',
					line: chainLines[site.chain] ?? 0,
				});
			}
		}
	}

	const text = mentionText(symbol);
	if (text) {
		for (const file of [...workspace.generators, ...workspace.fileGenerators]) {
			for (const line of quotedLines(file.text, text)) {
				usages.push({ path: file.path, owner: file.path, column: '', field: 'mention', detail: '', line });
			}
		}
	}
	return usages;
}

/**
 * The projects that list a table file: a project names its tables by path, so
 * these are the usages of the FILE — what breaks when it is deleted or moved,
 * not when the table in it is renamed.
 *
 * @param path Workspace-relative path of the `.td` file.
 */
export function projectsListing(projects: RefFile[], path: string): Usage[] {
	const usages: Usage[] = [];
	for (const file of projects) {
		let project;
		try {
			project = parseProjectText(file.text);
		} catch {
			continue;
		}
		if (!project.tables.some((table) => table.path === path)) {
			continue;
		}
		const lines = file.text.split('\n');
		const line = lines.findIndex((content) => /^\s*path\s*=/.test(content) && content.includes(`"${path}"`));
		usages.push({ path: file.path, owner: project.name.trim() || file.path, column: '', field: 'project', detail: '', line: Math.max(0, line) });
	}
	return usages;
}

/**
 * The text of a project with one of its table paths replaced — for a `.td`
 * file that was moved or renamed. `null` if the project does not list the old
 * path, or does not parse.
 *
 * Only the line that holds the path is changed: a project file is short and
 * fixed in its layout, and this way a comment a user wrote into it survives.
 */
export function withTablePath(text: string, from: string, to: string): string | null {
	try {
		if (!parseProjectText(text).tables.some((table) => table.path === from)) {
			return null;
		}
	} catch {
		return null;
	}
	let changed = false;
	const lines = text.split('\n').map((line) => {
		const match = /^(\s*path\s*=\s*)"((?:[^"\\]|\\.)*)"(.*)$/.exec(line);
		if (!match || match[2] !== from) {
			return line;
		}
		changed = true;
		return `${match[1]}${tomlString(to)}${match[3]}`;
	});
	return changed ? lines.join('\n') : null;
}
