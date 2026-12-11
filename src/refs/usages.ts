/**
 * Where something is used: the places in the workspace — in tables and in
 * set operations — that name a table, a column, a lookup list, a column of a
 * list, a custom generator or a file generator — for "Show Usages" and for the
 * warning before a file is deleted.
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
import { parseProjectText } from '../project/toml';
import { logicalSetName } from '../setop/model';
import { findOperandLineInfo, parseSetText } from '../setop/toml';
import { logicalTableName, relationsOf } from '../table/model';
import { tomlString } from '../tomlUtil';
import { findColumnLineInfo, findOutputLine, findOutputParamLine, findRelationLineInfo, parseTableText } from '../table/toml';
import { RefFile, RefWorkspace } from './rename';
import { RefSymbol, SiteField, referenceSites, sameSymbol, setReferenceSites } from './sites';

export interface Usage {
	/** File the usage is in. */
	path: string;
	/** What the file defines: the logical name of a table or a set operation, or the file itself for code. */
	owner: string;
	/** Column of the table the usage belongs to (the result column, in a set operation); empty for the table itself and for code. */
	column: string;
	/** What kind of place it is: a field of refs/sites.ts, a line of code, or an entry of a project. */
	field: SiteField | 'mention' | 'project';
	/**
	 * What tells places of one kind apart: a parameter name, the path of a
	 * structure node, the position of a table in a set operation. For an entry
	 * of a project: `set` where it lists a set operation, empty for a table.
	 */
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
		// A relationship read from the `fk_conditions` of a file from before the
		// `[[relations]]` blocks has no block of its own (see toLegacyRelation in
		// table/toml.ts): its places are found on the foreign key column instead.
		const relationLines = findRelationLineInfo(file.text);
		const legacyRelations = relationsOf(table).length - relationLines.length;
		for (const site of referenceSites(table, ownLabel, generators, fileGenerators)) {
			if (!sameSymbol(site.symbol, symbol)) {
				continue;
			}
			const position = columnLines[site.columnIndex];
			const block = site.relationIndex !== undefined ? relationLines[site.relationIndex - legacyRelations] : undefined;
			usages.push({
				path: file.path,
				owner: ownLabel,
				column: site.columnIndex >= 0 ? table.columns[site.columnIndex].name.trim() : '',
				field: site.field,
				detail: site.detail,
				line: block
					? ((site.keyIndex !== undefined ? block.keyLines[site.keyIndex] : undefined) ?? block.relationLine)
					: site.columnIndex >= 0
						? (position?.nameLine ?? position?.columnsLine ?? 0)
						: site.field === 'driving_lookup'
							? 0
							: site.field === 'output_param'
								? (findOutputParamLine(file.text, site.detail) ?? outputLine)
								: outputLine,
			});
		}
	}

	for (const file of workspace.sets) {
		let set;
		try {
			set = parseSetText(file.text);
		} catch {
			continue;
		}
		const ownLabel = logicalSetName(set) || file.path;
		const operandLines = findOperandLineInfo(file.text);
		const outputLine = findOutputLine(file.text);
		for (const site of setReferenceSites(set, ownLabel, fileGenerators)) {
			if (!sameSymbol(site.symbol, symbol)) {
				continue;
			}
			const operand = site.field === 'set_table' || site.field === 'set_column' ? operandLines[Number(site.detail) - 1] : undefined;
			usages.push({
				path: file.path,
				owner: ownLabel,
				column: site.columnIndex >= 0 ? (set.columns[site.columnIndex] ?? '').trim() : '',
				field: site.field,
				detail: site.detail,
				line:
					site.field === 'set_table'
						? (operand?.tableLine ?? operand?.operandLine ?? 0)
						: site.field === 'set_column'
							? (operand?.columnsLine ?? operand?.operandLine ?? 0)
							: site.field === 'output_param'
								? (findOutputParamLine(file.text, site.detail) ?? outputLine)
								: outputLine,
			});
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
 * The projects that list a table file or the file of a set operation: a
 * project names both by path, so these are the usages of the FILE — what
 * breaks when it is deleted or moved, not when the table in it is renamed.
 *
 * @param path Workspace-relative path of the `.td` or `.tdset` file.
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
		const asSet = (project.sets ?? []).some((set) => set.path === path);
		if (!asSet && !project.tables.some((table) => table.path === path)) {
			continue;
		}
		const lines = file.text.split('\n');
		const line = lines.findIndex((content) => /^\s*path\s*=/.test(content) && content.includes(`"${path}"`));
		usages.push({ path: file.path, owner: project.name.trim() || file.path, column: '', field: 'project', detail: asSet ? 'set' : '', line: Math.max(0, line) });
	}
	return usages;
}

/**
 * The text of a project with one of its table paths replaced — for a `.td`
 * file that was moved or renamed, and likewise for the `.tdset` file of a set
 * operation. `null` if the project does not list the old path, or does not
 * parse.
 *
 * Only the line that holds the path is changed: a project file is short and
 * fixed in its layout, and this way a comment a user wrote into it survives.
 */
export function withTablePath(text: string, from: string, to: string): string | null {
	try {
		const project = parseProjectText(text);
		if (!project.tables.some((table) => table.path === from) && !(project.sets ?? []).some((set) => set.path === from)) {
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
