import { formatFileGeneratorIssueMessage, formatProjectIssueMessage, formatSetIssueMessage, formatSetOutputIssueMessage, formatTableIssueMessage } from '../diagnosticMessages';
import { l10n } from '../l10n';
import { validateFileGenerator } from '../filegen/validation';
import { GeneratorBase } from '../generator/base';
import { checkParameterDefinitions, findParameterLineInfo, parametersFromBody } from '../generator/parameters';
import { GeneratorParameter } from '../generator/types';
import { KnownLookupRef, KnownTableRef } from '../generator/types';
import { findLookupLineInfo } from '../lookup/csv';
import { parseWeight } from '../lookup/model';
import { findLegacyChainsLine, findProjectKeyLine, findTableLineInfo } from '../project/toml';
import { buildTableRows, validateProjectRecords, validateProjectSets, validateProjectSettings, validateRequiredTables } from '../project/validation';
import { SetSourceTable, logicalSetName, setAsTable } from '../setop/model';
import { findOperandLineInfo } from '../setop/toml';
import { validateSet } from '../setop/validation';
import { logicalTableName, relationsOf } from '../table/model';
import { buildTableRefEdges } from '../table/references';
import { findColumnLineInfo, findOutputLine, findOutputParamLine, findRelationLineInfo, findTableNameLine } from '../table/toml';
import { OUTPUT_ISSUE_INDEX, RELATION_ISSUE_INDEX, findColumnCycle, findTableCycle, validateOutputStructure, validateTable } from '../table/validation';
import { Finding, WorkspaceFindings, lineFinding, parseErrorFindings } from './findings';
import {
	FileGeneratorItem,
	GeneratorItem,
	LookupItem,
	ProjectItem,
	SetItem,
	TableItem,
	WorkspaceItem,
	WorkspaceItems,
	toGeneratorList,
	toLookupRefs,
	toSetSourceTables,
	toTableOptions,
} from './items';

/**
 * The validation of a whole workspace: every `.td`, `.tdset`, `.tdproject`,
 * `.lkp`, `.tdgen` and `.filegen` file, including what only shows across files
 * (references, duplicate names, cycles). Without VS Code: the Problems view
 * (src/diagnostics.ts) and the `validate` command of the command line report
 * exactly these findings.
 *
 * What needs a Python interpreter — the syntax of the code cells and the
 * generators' own `validate` — is prepared in codeChecks.ts.
 */
export function validateWorkspace(items: WorkspaceItems): WorkspaceFindings {
	const generators = toGeneratorList(items.generators, items.fileGenerators);
	const context: TableContext = {
		tableOptions: toTableOptions(items.tables),
		generators,
		lookups: toLookupRefs(items.lookups),
		edges: buildTableRefEdges(items.tables, generators),
		fileGeneratorNames: items.fileGenerators
			.map((entry) => entry.file?.name.trim() ?? '')
			.filter((name) => name.length > 0),
	};

	const findings: WorkspaceFindings = new Map();
	for (const entry of items.tables) {
		findings.set(entry, checkTable(entry, context));
	}
	// Only possible across files, so not part of checkTable.
	checkDuplicateTables(items.tables, findings);

	const sourceTables = toSetSourceTables(items.tables);
	for (const entry of items.sets) {
		findings.set(entry, checkSet(entry, context, sourceTables));
	}
	checkDuplicateSets(items.sets, items.tables, findings);

	for (const entry of items.generators) {
		findings.set(entry, checkGenerator(entry));
	}
	for (const entry of items.fileGenerators) {
		findings.set(entry, checkFileGenerator(entry));
	}
	for (const entry of items.lookups) {
		findings.set(entry, checkLookup(entry));
	}

	// A name that two files claim: everything refers to generators, file
	// generators and lookup lists by name, exactly as to tables.
	checkDuplicateNames(
		items.generators,
		findings,
		(entry) => entry.file?.name.trim() ?? '',
		(lines) => findTableNameLine(lines),
		'duplicate-generator',
		(name, others) =>
			l10n.t(
				'The generator name "{0}" is also used by {1}. A column refers to its generator by name — which of the files applies is a matter of their paths.',
				name,
				others,
			),
	);
	checkDuplicateNames(
		items.fileGenerators,
		findings,
		(entry) => entry.file?.name.trim() ?? '',
		(lines) => findTableNameLine(lines),
		'duplicate-file-generator',
		(name, others) =>
			l10n.t(
				'The file generator name "{0}" is also used by {1}. A table refers to its file generator by name — which of the files applies is a matter of their paths.',
				name,
				others,
			),
	);
	checkDuplicateNames(
		items.lookups,
		findings,
		// A list that does not parse still has a name (its file name), but
		// nothing can read it — it is no rival to a list that does.
		(entry) => (entry.lookup ? entry.name : ''),
		(lines) => Math.max(0, lines.findIndex((line) => /^\s*#\s*name\s*:/i.test(line))),
		'duplicate-lookup',
		(name, others) =>
			l10n.t(
				'The lookup list name "{0}" is also used by {1}. Generators refer to a list by name — which of the files applies is a matter of their paths.',
				name,
				others,
			),
	);

	for (const entry of items.projects) {
		findings.set(entry, checkProject(entry, items.tables, generators, items.sets));
	}
	return findings;
}

/** What the check of one table needs to know about the rest of the workspace. */
interface TableContext {
	tableOptions: KnownTableRef[];
	generators: GeneratorBase[];
	lookups: KnownLookupRef[];
	edges: Map<string, string[]>;
	fileGeneratorNames: string[];
}

/** Validates one table file: its columns, its output settings and the cycles it is part of. */
function checkTable(entry: TableItem, ctx: TableContext): Finding[] {
	const lines = entry.text.split('\n');
	if (entry.error) {
		return parseErrorFindings(entry.error, lines);
	}
	const table = entry.table;
	if (!table) {
		// Unreadable file — there is no meaningful position in the text to report.
		return [];
	}

	const findings: Finding[] = [];
	const columnLines = findColumnLineInfo(entry.text);
	const issues = validateTable(table, ctx.tableOptions, ctx.generators, ctx.lookups, ctx.fileGeneratorNames);
	// Only computed when an output problem actually turns up — scanning for
	// the `[output]` line is pointless for the common column-only case.
	let outputLine: number | null = null;
	// The same goes for the `[[relations]]` blocks. A file from before them
	// holds its one relationship as `fk_conditions` of its columns (see
	// toLegacyRelation in table/toml.ts): that one has no block of its own, and
	// its problems sit on the foreign key column they are about.
	let relationLines: ReturnType<typeof findRelationLineInfo> | null = null;
	for (const issue of issues) {
		let line: number;
		if (issue.columnIndex === OUTPUT_ISSUE_INDEX) {
			outputLine ??= findOutputLine(entry.text);
			// A problem with one value of the file generator sits on that value, where the file holds it.
			line = (issue.paramName ? findOutputParamLine(entry.text, issue.paramName) : null) ?? outputLine;
		} else if (issue.columnIndex === RELATION_ISSUE_INDEX) {
			relationLines ??= findRelationLineInfo(entry.text);
			const legacy = relationsOf(table).length - relationLines.length;
			const block = relationLines[(issue.relationIndex ?? 0) - legacy];
			if (block) {
				// A problem of one entry sits on that entry, one of the number of
				// records on that number, anything else on the relationship.
				line =
					(issue.keyIndex !== undefined ? block.keyLines[issue.keyIndex] : issue.kind.startsWith('relation-records') ? block.recordsLine : null) ??
					block.relationLine;
			} else {
				const info = columnLines[table.columns.findIndex((column) => column.name.trim() === issue.columnName.trim())];
				line = info ? info.nameLine ?? info.columnsLine : 0;
			}
		} else {
			const info = columnLines[issue.columnIndex];
			line = info ? info.nameLine ?? info.columnsLine : 0;
		}
		findings.push(lineFinding(lines, line, formatTableIssueMessage(issue), issue.kind, !!issue.warning));
	}

	// Circular references: via FK/generator chains between tables, or between
	// the columns of this table — in either case no generation order can be
	// resolved.
	const ownLabel = logicalTableName(table);
	if (ownLabel) {
		const cycle = findTableCycle(ownLabel, ctx.edges);
		if (cycle) {
			findings.push(
				lineFinding(
					lines,
					0,
					l10n.t(
						'Circular reference between tables ({0}) — the generation order cannot be resolved. Where two tables reference each other, mark one of the two foreign keys as "Fill in afterwards".',
						cycle.join(' → '),
					),
					'cycle-tables',
					true,
				),
			);
		}
	}
	const columnCycle = findColumnCycle(table, ctx.generators);
	if (columnCycle) {
		const firstIndex = table.columns.findIndex((c) => c.name.trim() === columnCycle[0]);
		const info = firstIndex >= 0 ? columnLines[firstIndex] : undefined;
		findings.push(
			lineFinding(
				lines,
				info ? info.nameLine ?? info.columnsLine : 0,
				l10n.t('Circular reference between columns ({0}) — the generation order cannot be resolved.', columnCycle.join(' → ')),
				'cycle-columns',
				true,
			),
		);
	}
	return findings;
}

/**
 * Two `.td` files defining the same `schema.name`: every reference to that
 * table — foreign keys, `ctx.table(...)` in a generator, the selection in a
 * project — resolves by this logical name and cannot tell the two apart, so
 * which of the files applies is a matter of chance. Reported in EVERY file
 * involved, each naming the others.
 */
function checkDuplicateTables(entries: TableItem[], findings: WorkspaceFindings): void {
	const byLabel = new Map<string, TableItem[]>();
	for (const entry of entries) {
		const table = entry.table;
		if (!table || table.name.trim() === '') {
			// Without a name there is no logical identity to collide - the
			// missing name is reported on its own (see validateTable).
			continue;
		}
		const label = logicalTableName(table);
		byLabel.set(label, [...(byLabel.get(label) ?? []), entry]);
	}

	for (const [label, group] of byLabel) {
		if (group.length < 2) {
			continue;
		}
		for (const entry of group) {
			const others = group
				.filter((other) => other !== entry)
				.map((other) => other.relativePath)
				.join(', ');
			const lines = entry.text.split('\n');
			findings.get(entry)?.push(
				lineFinding(
					lines,
					findTableNameLine(lines),
					l10n.t(
						'"{0}" is also defined in {1}. Schema and name together identify a table — references cannot tell duplicates apart.',
						label,
						others,
					),
					'duplicate-table',
					false,
				),
			);
		}
	}
}

/**
 * Validates one set operation: its result columns, its tables and the columns
 * it takes from them, and its output settings — the latter by the very checks
 * of a table, which is handed the result columns as its own (see setAsTable).
 */
function checkSet(entry: SetItem, ctx: TableContext, sourceTables: SetSourceTable[]): Finding[] {
	const lines = entry.text.split('\n');
	if (entry.error) {
		return parseErrorFindings(entry.error, lines);
	}
	const set = entry.set;
	if (!set) {
		return [];
	}

	const findings: Finding[] = [];
	const columnLines = findColumnLineInfo(entry.text);
	const operandLines = findOperandLineInfo(entry.text);
	for (const issue of validateSet(set, sourceTables)) {
		// A problem of a table sits on the line that names what is wrong with
		// it, one of a result column on that column, anything else on the name.
		const operand = issue.operandIndex !== undefined ? operandLines[issue.operandIndex] : undefined;
		const column = issue.columnIndex !== undefined ? columnLines[issue.columnIndex] : undefined;
		let line: number;
		if (operand) {
			const own =
				issue.kind === 'set-operand-operation-invalid'
					? operand.operationLine
					: issue.columnIndex !== undefined
						? operand.columnsLine
						: operand.tableLine;
			line = own ?? operand.operandLine;
		} else if (column) {
			line = column.nameLine ?? column.columnsLine;
		} else {
			line = findTableNameLine(lines);
		}
		findings.push(lineFinding(lines, line, formatSetIssueMessage(issue, set), issue.kind, !!issue.warning));
	}

	let outputLine: number | null = null;
	const output = validateOutputStructure(setAsTable(set, sourceTables), ctx.fileGeneratorNames, ctx.tableOptions, ctx.generators, ctx.lookups);
	for (const issue of output) {
		outputLine ??= findOutputLine(entry.text);
		const line = (issue.paramName ? findOutputParamLine(entry.text, issue.paramName) : null) ?? outputLine;
		findings.push(lineFinding(lines, line, formatSetOutputIssueMessage(issue), issue.kind, !!issue.warning));
	}
	return findings;
}

/**
 * A set operation that shares its `schema.name` with another one, or with a
 * table: a project and the files of a run name both by it and cannot tell them
 * apart. Reported in every set operation involved, each naming the others.
 */
function checkDuplicateSets(sets: SetItem[], tables: TableItem[], findings: WorkspaceFindings): void {
	const pathsByLabel = new Map<string, string[]>();
	const add = (label: string, path: string) => pathsByLabel.set(label, [...(pathsByLabel.get(label) ?? []), path]);
	for (const entry of tables) {
		if (entry.table && entry.table.name.trim() !== '') {
			add(logicalTableName(entry.table), entry.relativePath);
		}
	}
	for (const entry of sets) {
		if (entry.set && entry.set.name.trim() !== '') {
			add(logicalSetName(entry.set), entry.relativePath);
		}
	}
	for (const entry of sets) {
		if (!entry.set || entry.set.name.trim() === '') {
			continue;
		}
		const label = logicalSetName(entry.set);
		const others = (pathsByLabel.get(label) ?? []).filter((path) => path !== entry.relativePath);
		if (others.length === 0) {
			continue;
		}
		const lines = entry.text.split('\n');
		findings.get(entry)?.push(
			lineFinding(
				lines,
				findTableNameLine(lines),
				l10n.t(
					'"{0}" is also defined in {1}. Schema and name together identify a table or a set operation — a project and the files of a run cannot tell duplicates apart.',
					label,
					others.join(', '),
				),
				'duplicate-set',
				false,
			),
		);
	}
}

/**
 * Reports a name that several files of one kind claim, in EVERY file involved,
 * each naming the others (see checkDuplicateTables for why that is a problem).
 * Files without a name are left out: there is nothing to collide.
 */
function checkDuplicateNames<T extends WorkspaceItem>(
	entries: T[],
	findings: WorkspaceFindings,
	nameOf: (entry: T) => string,
	lineOf: (lines: string[]) => number,
	code: string,
	message: (name: string, others: string) => string,
): void {
	const byName = new Map<string, T[]>();
	for (const entry of entries) {
		const name = nameOf(entry);
		if (name) {
			byName.set(name, [...(byName.get(name) ?? []), entry]);
		}
	}
	for (const [name, group] of byName) {
		if (group.length < 2) {
			continue;
		}
		for (const entry of group) {
			const others = group
				.filter((other) => other !== entry)
				.map((other) => other.relativePath)
				.join(', ');
			const lines = entry.text.split('\n');
			// A warning: the run goes ahead, with the first file by path.
			findings.get(entry)?.push(lineFinding(lines, lineOf(lines), message(name, others), code, true));
		}
	}
}

/** Validates one file generator: name, settings, parameter list and that its write method has code. */
function checkFileGenerator(entry: FileGeneratorItem): Finding[] {
	const lines = entry.text.split('\n');
	if (entry.error) {
		return parseErrorFindings(entry.error, lines);
	}
	if (!entry.file) {
		return [];
	}
	const findings = validateFileGenerator(entry.file, entry.text).map((issue) => {
		// On the line of the setting concerned; the name and the settings
		// stand before the first section, the code inside `[code]`.
		const line = lines.findIndex((text) => new RegExp(`^\\s*${issue.key}\\s*=`).test(text));
		return lineFinding(lines, Math.max(0, line), formatFileGeneratorIssueMessage(issue), issue.kind, !!issue.warning);
	});
	findings.push(...parameterDefinitionFindings(entry.text, lines, entry.file.parameters, entry.file.code.parameters));
	return findings;
}

/** Validates one project file (settings, record counts, missing table files, tables it needs but does not list, its set operations, entries left of link chains). */
function checkProject(entry: ProjectItem, tableEntries: TableItem[], generators: GeneratorBase[], setEntries: SetItem[] = []): Finding[] {
	const lines = entry.text.split('\n');
	if (entry.error) {
		return parseErrorFindings(entry.error, lines);
	}
	if (!entry.project) {
		return [];
	}

	const rows = buildTableRows(entry.project, tableEntries);
	const issues = [
		...validateProjectSettings(entry.project),
		...validateProjectRecords(rows),
		...validateRequiredTables(entry.project, tableEntries, generators),
		...validateProjectSets(entry.project, setEntries, tableEntries, generators),
	];
	// The paths of tables and set operations differ by their extension, so one map holds both.
	const lineInfoByPath = new Map([...findTableLineInfo(entry.text), ...findTableLineInfo(entry.text, 'sets')]);

	const findings = issues.map((issue) => {
		// A problem of a project setting sits on that setting's own line, one
		// of a table on the line naming the table.
		const line = issue.key ? findProjectKeyLine(entry.text, issue.key) : lineInfoByPath.get(issue.path)?.pathLine;
		return lineFinding(lines, line ?? 0, formatProjectIssueMessage(issue), issue.kind, !!issue.warning);
	});

	// What a project from the time of link chains still carries: said once, on
	// the first of its entries.
	const legacyChainsLine = findLegacyChainsLine(entry.text);
	if (legacyChainsLine !== null) {
		findings.push(
			lineFinding(
				lines,
				legacyChainsLine,
				l10n.t('Link chains are no longer supported: the [[chains]] entries of this project are ignored, and they are removed the next time the project is saved.'),
				'legacy-chains',
				true,
			),
		);
	}
	return findings;
}

/** Validates one lookup list: every row needs a parseable weight. */
function checkLookup(entry: LookupItem): Finding[] {
	const lines = entry.text.split('\n');
	if (entry.error) {
		return parseErrorFindings(entry.error, lines);
	}
	if (!entry.lookup) {
		return [];
	}

	const info = findLookupLineInfo(entry.text);
	const findings: Finding[] = [];
	entry.lookup.rows.forEach((row, index) => {
		if (parseWeight(row.weight) !== null) {
			return;
		}
		const missing = row.weight.trim() === '';
		findings.push(
			lineFinding(
				lines,
				info.rowLines[index] ?? 0,
				missing
					? l10n.t('Row {0} has no weight.', index + 1)
					: l10n.t('Row {0}: invalid weight (use e.g. "25" or "12.5").', index + 1),
				missing ? 'missing-weight' : 'invalid-weight',
				false,
			),
		);
	});
	return findings;
}

/** Validates one generator file: name, parameter list and the code cells' contract. */
function checkGenerator(entry: GeneratorItem): Finding[] {
	const lines = entry.text.split('\n');
	if (entry.error) {
		return parseErrorFindings(entry.error, lines);
	}
	const generator = entry.file;
	if (!generator) {
		return [];
	}

	const findings: Finding[] = [];
	if (!generator.name.trim()) {
		// Without a name the generator cannot be referenced (see generator/custom.ts).
		findings.push(
			lineFinding(
				lines,
				0,
				l10n.t('This generator has no name — it cannot be selected in the table editor without one.'),
				'gen-file-missing-name',
				false,
			),
		);
	}

	if (!generator.code.generate.trim()) {
		findings.push(
			lineFinding(
				lines,
				0,
				l10n.t('The generate method has no code — this generator will not produce any values.'),
				'gen-file-empty-generate',
				true,
			),
		);
	}

	findings.push(...parameterDefinitionFindings(entry.text, lines, generator.parameters, generator.code.parameters));
	return findings;
}

/**
 * The problems of the parameter definitions of a file — the same for a
 * generator (`.tdgen`) and a file generator (`.filegen`), which define their
 * parameters the same way. A problem of a parameter sits on the line of its
 * name, the one of the `parameters()` code on the line it is stored at.
 */
function parameterDefinitionFindings(text: string, lines: string[], parameters: GeneratorParameter[], parametersBody: string): Finding[] {
	const findings: Finding[] = [];
	const parameterLines = findParameterLineInfo(text);
	for (const issue of checkParameterDefinitions(parameters)) {
		const info = parameterLines[issue.index];
		const line = info ? (info.nameLine ?? info.parametersLine) : 0;
		const label = parameters[issue.index].name.trim() || l10n.t('parameter {0}', issue.index + 1);
		switch (issue.kind) {
			case 'unnamed':
				findings.push(lineFinding(lines, line, l10n.t('Parameter {0} has no name.', issue.index + 1), 'gen-file-param-unnamed', true));
				break;
			case 'duplicate':
				findings.push(
					lineFinding(lines, line, l10n.t('Parameter name "{0}" is used more than once.', issue.detail), 'gen-file-param-duplicate', true),
				);
				break;
			case 'type':
				findings.push(
					lineFinding(lines, line, l10n.t('Parameter "{0}" has an unknown data type "{1}".', label, issue.detail), 'gen-file-param-type', true),
				);
				break;
			case 'at-most':
				findings.push(
					lineFinding(
						lines,
						line,
						l10n.t('Parameter "{0}": at_most names "{1}", which is no other parameter of this file.', label, issue.detail),
						'gen-file-param-at-most',
						true,
					),
				);
				break;
		}
	}

	// The parameters() cell must return a *literal* so the notebook
	// serializer can derive the [[parameters]] blocks from it (see
	// generator/parameters.ts) — otherwise the derived list stays at its
	// last valid state.
	if (parametersBody.trim() && parametersFromBody(parametersBody) === null) {
		const keyLine = lines.findIndex((line) => /^\s*parameters\s*=/.test(line));
		findings.push(
			lineFinding(
				lines,
				Math.max(0, keyLine),
				l10n.t('parameters() does not return a literal list of dicts — the derived parameter list cannot be updated.'),
				'gen-file-parameters-literal',
				true,
			),
		);
	}
	return findings;
}
