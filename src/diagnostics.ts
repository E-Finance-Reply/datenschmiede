import * as vscode from 'vscode';
import { ParseError } from './tomlUtil';
import { formatFileGeneratorIssueMessage, formatProjectIssueMessage, formatTableIssueMessage } from './diagnosticMessages';
import { FileGeneratorEntry } from './filegen/repository';
import { validateFileGenerator } from './filegen/validation';
import { PythonCodeChecks } from './pythonCodeChecks';
import { ColumnLineInfo, findColumnLineInfo, findOutputLine, findTableNameLine } from './table/toml';
import { validateTable, findTableCycle, findColumnCycle, OUTPUT_ISSUE_INDEX } from './table/validation';
import { TableEntry, toTableOptions } from './table/repository';
import { buildTableRefEdges } from './table/references';
import { logicalTableName } from './table/model';
import { findProjectKeyLine, findTableLineInfo } from './project/toml';
import { buildTableRows, validateProjectRecords, validateProjectSettings } from './project/validation';
import { findLookupLineInfo } from './lookup/csv';
import { parseWeight } from './lookup/model';
import { LookupEntry, toLookupRefs } from './lookup/repository';
import { GeneratorEntry, toGeneratorList } from './generator/repository';
import { findParameterLineInfo, isKnownParameterType } from './generator/toml';
import { customGeneratorName, isCustomGeneratorId } from './generator/custom';
import { parametersFromBody } from './generator/notebookCells';
import { ProjectEntry, WorkspaceIndex } from './workspaceIndex';

/** A checked `.td` file: the index entry plus derived line info and the (still growing) diagnostics list. */
interface TableCheck {
	entry: TableEntry;
	lines: string[];
	/** Line positions of the `[[columns]]` blocks — computed once per file, shared by the basic and the Python checks. */
	columnLines: ColumnLineInfo[];
	diagnostics: vscode.Diagnostic[];
}

/** A checked `.tdgen` file — the counterpart to TableCheck. */
interface GeneratorCheck {
	entry: GeneratorEntry;
	lines: string[];
	diagnostics: vscode.Diagnostic[];
}

/** A checked `.filegen` file. */
interface FileGeneratorCheck {
	entry: FileGeneratorEntry;
	lines: string[];
	diagnostics: vscode.Diagnostic[];
}

/** A checked `.lkp` file. */
interface LookupCheck {
	entry: LookupEntry;
	lines: string[];
	diagnostics: vscode.Diagnostic[];
}

/** What the check for duplicate names needs of a checked file, whatever its kind. */
interface NamedCheck {
	entry: { relativePath: string };
	lines: string[];
	diagnostics: vscode.Diagnostic[];
}

/**
 * Workspace-wide background validation: validates *all* `.td`, `.tdproject`,
 * `.lkp`, `.tdgen` and `.filegen` files of the workspace and reports problems in the
 * Problems view — including files that are not open in any editor. The
 * diagnostics logic that used to be scattered across the four editor providers
 * now lives here exclusively (one source, no duplicate messages); the webviews
 * still surface the same rules inline on the respective field.
 *
 * Nothing is read here directly: the shared workspace index
 * (src/workspaceIndex.ts) supplies raw text and parsed models for all files and
 * reports (debounced) every change — from file changes on disk through typing
 * in open editors to closing an editor.
 */
export class WorkspaceDiagnostics implements vscode.Disposable {
	public static register(context: vscode.ExtensionContext, index: WorkspaceIndex): vscode.Disposable {
		return new WorkspaceDiagnostics(context, index);
	}

	private readonly collection = vscode.languages.createDiagnosticCollection('datenschmiede');
	private readonly changeSub: vscode.Disposable;
	/** Reentrancy guard: while a scan is running, at most one further scan is queued. */
	private refreshing = false;
	private refreshQueued = false;
	private readonly pythonChecks: PythonCodeChecks;

	constructor(
		context: vscode.ExtensionContext,
		private readonly index: WorkspaceIndex,
	) {
		this.pythonChecks = new PythonCodeChecks(context);
		this.changeSub = index.onDidChange(() => void this.refreshAll());
		// Initial scan right on activation.
		void this.refreshAll();
	}

	public dispose(): void {
		this.collection.dispose();
		this.changeSub.dispose();
	}

	/** Re-validates the entire workspace and replaces the diagnostic collection wholesale. */
	private async refreshAll(): Promise<void> {
		if (this.refreshing) {
			this.refreshQueued = true;
			return;
		}
		this.refreshing = true;
		try {
			const snapshot = await this.index.snapshot();
			const generators = toGeneratorList(snapshot.generators);
			const lookups = toLookupRefs(snapshot.lookups);
			const tableOptions = toTableOptions(snapshot.tables);
			const fileGeneratorNames = snapshot.fileGenerators
				.map((entry) => entry.file?.name.trim() ?? '')
				.filter((name) => name.length > 0);
			const edges = buildTableRefEdges(snapshot.tables, generators);

			const tableChecks: TableCheck[] = snapshot.tables.map((entry) => ({
				entry,
				lines: entry.text.split('\n'),
				columnLines: entry.table ? findColumnLineInfo(entry.text) : [],
				diagnostics: [],
			}));
			for (const check of tableChecks) {
				this.checkTable(check, { tableOptions, generators, lookups, edges, fileGeneratorNames });
			}
			// Only possible across files, so not part of checkTable.
			this.checkDuplicateTables(tableChecks);

			const generatorChecks: GeneratorCheck[] = snapshot.generators.map((entry) => ({
				entry,
				lines: entry.text.split('\n'),
				diagnostics: [],
			}));
			for (const check of generatorChecks) {
				this.checkGenerator(check);
			}

			const fileGeneratorChecks: FileGeneratorCheck[] = snapshot.fileGenerators.map((entry) => ({
				entry,
				lines: entry.text.split('\n'),
				diagnostics: [],
			}));
			for (const check of fileGeneratorChecks) {
				this.checkFileGenerator(check);
			}

			const lookupChecks: LookupCheck[] = snapshot.lookups.map((entry) => ({
				entry,
				lines: entry.text.split('\n'),
				diagnostics: this.checkLookup(entry),
			}));

			// A name that two files claim: everything refers to generators, file
			// generators and lookup lists by name, exactly as to tables.
			this.checkDuplicateNames(
				generatorChecks,
				(check) => check.entry.file?.name.trim() ?? '',
				(check) => findTableNameLine(check.lines),
				'duplicate-generator',
				(name, others) =>
					vscode.l10n.t(
						'The generator name "{0}" is also used by {1}. A column refers to its generator by name — which of the files applies is a matter of their paths.',
						name,
						others,
					),
			);
			this.checkDuplicateNames(
				fileGeneratorChecks,
				(check) => check.entry.file?.name.trim() ?? '',
				(check) => findTableNameLine(check.lines),
				'duplicate-file-generator',
				(name, others) =>
					vscode.l10n.t(
						'The file generator name "{0}" is also used by {1}. A table refers to its file generator by name — which of the files applies is a matter of their paths.',
						name,
						others,
					),
			);
			this.checkDuplicateNames(
				lookupChecks,
				// A list that does not parse still has a name (its file name), but
				// nothing can read it — it is no rival to a list that does.
				(check) => (check.entry.lookup ? check.entry.name : ''),
				(check) => Math.max(0, check.lines.findIndex((line) => /^\s*#\s*name\s*:/i.test(line))),
				'duplicate-lookup',
				(name, others) =>
					vscode.l10n.t(
						'The lookup list name "{0}" is also used by {1}. Generators refer to a list by name — which of the files applies is a matter of their paths.',
						name,
						others,
					),
			);

			// Python checks of the code cells (batched into a single Python
			// invocation): syntax errors per .tdgen and .filegen plus each
			// generator's own validate check for every column that uses it —
			// appends warnings to the diagnostics already collected for the
			// respective file.
			await this.runPythonCodeChecks(generatorChecks, tableChecks, fileGeneratorChecks);

			const results: [vscode.Uri, vscode.Diagnostic[]][] = [];
			for (const check of [...tableChecks, ...generatorChecks, ...fileGeneratorChecks, ...lookupChecks]) {
				results.push([check.entry.uri, check.diagnostics]);
			}
			for (const entry of snapshot.projects) {
				results.push([entry.uri, this.checkProject(entry, snapshot.tables)]);
			}

			// Full replacement: also drops entries for files that were deleted.
			this.collection.clear();
			this.collection.set(results);
		} finally {
			this.refreshing = false;
			if (this.refreshQueued) {
				this.refreshQueued = false;
				void this.refreshAll();
			}
		}
	}

	/**
	 * Two `.td` files defining the same `schema.name`: every reference to that
	 * table — foreign keys, `ctx.table(...)` in a generator, the selection in a
	 * project — resolves by this logical name and cannot tell the two apart, so
	 * which of the files applies is a matter of chance. Reported in EVERY file
	 * involved, each naming the others.
	 */
	private checkDuplicateTables(checks: TableCheck[]): void {
		const byLabel = new Map<string, TableCheck[]>();
		for (const check of checks) {
			const table = check.entry.table;
			if (!table || table.name.trim() === '') {
				// Without a name there is no logical identity to collide - the
				// missing name is reported on its own (see validateTable).
				continue;
			}
			const label = logicalTableName(table);
			const group = byLabel.get(label);
			if (group) {
				group.push(check);
			} else {
				byLabel.set(label, [check]);
			}
		}

		for (const [label, group] of byLabel) {
			if (group.length < 2) {
				continue;
			}
			for (const check of group) {
				const others = group
					.filter((other) => other !== check)
					.map((other) => other.entry.relativePath)
					.join(', ');
				check.diagnostics.push(
					this.diagnostic(
						this.lineRange(check.lines, findTableNameLine(check.lines)),
						vscode.l10n.t(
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
	 * Reports a name that several files of one kind claim, in EVERY file
	 * involved, each naming the others (see checkDuplicateTables for why that is
	 * a problem). Files without a name are left out: there is nothing to
	 * collide.
	 */
	private checkDuplicateNames<T extends NamedCheck>(
		checks: T[],
		nameOf: (check: T) => string,
		lineOf: (check: T) => number,
		code: string,
		message: (name: string, others: string) => string,
	): void {
		const byName = new Map<string, T[]>();
		for (const check of checks) {
			const name = nameOf(check);
			if (name) {
				byName.set(name, [...(byName.get(name) ?? []), check]);
			}
		}
		for (const [name, group] of byName) {
			if (group.length < 2) {
				continue;
			}
			for (const check of group) {
				const others = group
					.filter((other) => other !== check)
					.map((other) => other.entry.relativePath)
					.join(', ');
				// A warning: the run goes ahead, with the first file by path.
				check.diagnostics.push(this.diagnostic(this.lineRange(check.lines, lineOf(check)), message(name, others), code, true));
			}
		}
	}

	/** Validates one file generator: name, settings and that its write method has code. */
	private checkFileGenerator(check: FileGeneratorCheck): void {
		const { entry, lines, diagnostics } = check;
		if (entry.error) {
			diagnostics.push(...this.parseErrorDiagnostics(entry.error, lines));
			return;
		}
		if (!entry.file) {
			return;
		}
		for (const issue of validateFileGenerator(entry.file, entry.text)) {
			// On the line of the setting concerned; the name and the settings
			// stand before the first section, the code inside `[code]`.
			const line = lines.findIndex((text) => new RegExp(`^\\s*${issue.key}\\s*=`).test(text));
			diagnostics.push(this.diagnostic(this.lineRange(lines, Math.max(0, line)), formatFileGeneratorIssueMessage(issue), issue.kind, !!issue.warning));
		}
	}

	/** Range of a 0-based line in the raw text (clamped to valid lines). */
	private lineRange(lines: string[], line: number): vscode.Range {
		const index = Math.min(Math.max(0, line), Math.max(0, lines.length - 1));
		return new vscode.Range(index, 0, index, lines[index]?.length ?? 0);
	}

	/** Creates a diagnostic tagged with this extension's source and the given rule code. */
	private diagnostic(range: vscode.Range, message: string, code: string, warning: boolean): vscode.Diagnostic {
		const diagnostic = new vscode.Diagnostic(
			range,
			message,
			warning ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Error,
		);
		diagnostic.source = 'Datenschmiede';
		diagnostic.code = code;
		return diagnostic;
	}

	/** Syntax error (broken TOML/CSV) at its position — derived from the parse error recorded in the index entry. */
	private parseErrorDiagnostics(err: ParseError, lines: string[]): vscode.Diagnostic[] {
		if (err.line !== undefined && err.column !== undefined) {
			const lineIndex = Math.min(Math.max(0, err.line - 1), Math.max(0, lines.length - 1));
			const lineText = lines[lineIndex] ?? '';
			const startCol = Math.min(Math.max(0, err.column - 1), lineText.length);
			const range = new vscode.Range(lineIndex, startCol, lineIndex, lineText.length);
			return [this.diagnostic(range, err.rawMessage, 'parse-error', false)];
		}
		return [];
	}

	/** Validates one table file and appends its diagnostics to {@link TableCheck.diagnostics}. */
	private checkTable(
		check: TableCheck,
		ctx: {
			tableOptions: ReturnType<typeof toTableOptions>;
			generators: ReturnType<typeof toGeneratorList>;
			lookups: ReturnType<typeof toLookupRefs>;
			edges: Map<string, string[]>;
			fileGeneratorNames: string[];
		},
	): void {
		const { entry, lines, columnLines, diagnostics } = check;
		if (entry.error) {
			diagnostics.push(...this.parseErrorDiagnostics(entry.error, lines));
			return;
		}
		const table = entry.table;
		if (!table) {
			// Unreadable file — there is no meaningful position in the text to report.
			return;
		}

		const issues = validateTable(table, ctx.tableOptions, ctx.generators, ctx.lookups, ctx.fileGeneratorNames);
		// Only computed when an output problem actually turns up — scanning for
		// the `[output]` line is pointless for the common column-only case.
		let outputLine: number | null = null;
		for (const issue of issues) {
			let line: number;
			if (issue.columnIndex === OUTPUT_ISSUE_INDEX) {
				outputLine ??= findOutputLine(entry.text);
				line = outputLine;
			} else {
				const info = columnLines[issue.columnIndex];
				line = info ? info.nameLine ?? info.columnsLine : 0;
			}
			diagnostics.push(
				this.diagnostic(this.lineRange(lines, line), formatTableIssueMessage(issue), issue.kind, !!issue.warning),
			);
		}

		// Circular references: via FK/generator chains between tables, or between
		// the columns of this table — in either case no generation order can be
		// resolved.
		const ownLabel = logicalTableName(table);
		if (ownLabel) {
			const cycle = findTableCycle(ownLabel, ctx.edges);
			if (cycle) {
				diagnostics.push(
					this.diagnostic(
						this.lineRange(lines, 0),
						vscode.l10n.t(
							'Circular reference between tables ({0}) — the generation order cannot be resolved.',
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
			diagnostics.push(
				this.diagnostic(
					this.lineRange(lines, info ? info.nameLine ?? info.columnsLine : 0),
					vscode.l10n.t(
						'Circular reference between columns ({0}) — the generation order cannot be resolved.',
						columnCycle.join(' → '),
					),
					'cycle-columns',
					true,
				),
			);
		}
	}

	/** Validates one project file (record counts, missing table files). */
	private checkProject(entry: ProjectEntry, tableEntries: TableEntry[]): vscode.Diagnostic[] {
		const lines = entry.text.split('\n');
		if (entry.error) {
			return this.parseErrorDiagnostics(entry.error, lines);
		}
		if (!entry.project) {
			return [];
		}

		const rows = buildTableRows(entry.project, tableEntries);
		const issues = [...validateProjectSettings(entry.project), ...validateProjectRecords(rows)];
		const lineInfoByPath = findTableLineInfo(entry.text);

		return issues.map((issue) => {
			// A problem of a project setting sits on that setting's own line, one
			// of a table on the line naming the table.
			const line = issue.key ? findProjectKeyLine(entry.text, issue.key) : lineInfoByPath.get(issue.path)?.pathLine;
			return this.diagnostic(this.lineRange(lines, line ?? 0), formatProjectIssueMessage(issue), issue.kind, !!issue.warning);
		});
	}

	/** Validates one lookup list: every row needs a parseable weight. */
	private checkLookup(entry: LookupEntry): vscode.Diagnostic[] {
		const lines = entry.text.split('\n');
		if (entry.error) {
			return this.parseErrorDiagnostics(entry.error, lines);
		}
		if (!entry.lookup) {
			return [];
		}

		const info = findLookupLineInfo(entry.text);
		const diagnostics: vscode.Diagnostic[] = [];
		entry.lookup.rows.forEach((row, index) => {
			if (parseWeight(row.weight) !== null) {
				return;
			}
			const missing = row.weight.trim() === '';
			diagnostics.push(
				this.diagnostic(
					this.lineRange(lines, info.rowLines[index] ?? 0),
					missing
						? vscode.l10n.t('Row {0} has no weight.', index + 1)
						: vscode.l10n.t('Row {0}: invalid weight (use e.g. "25" or "12.5").', index + 1),
					missing ? 'missing-weight' : 'invalid-weight',
					false,
				),
			);
		});
		return diagnostics;
	}

	/**
	 * Batched Python check of the code cells (ONE Python invocation for the
	 * whole workspace):
	 *
	 * 1. **Syntax**: every cell body of every `.tdgen` file is compiled (using
	 *    the same signature wrapper as python/generate.py); syntax errors show
	 *    up as a warning on the matching line.
	 * 2. **Custom validate check**: if a generator has a `validate` cell, it is
	 *    executed for EVERY column that uses the generator (with that column's
	 *    raw parameter values) — the returned warning texts are reported on the
	 *    column in the `.td` file. The code comes from the user's own workspace
	 *    (the same trust level as an actual generator run).
	 */
	private async runPythonCodeChecks(
		generatorChecks: GeneratorCheck[],
		tableChecks: TableCheck[],
		fileGeneratorChecks: FileGeneratorCheck[],
	): Promise<void> {
		interface CodeDef {
			id: number;
			parameters: string;
			generate: string;
			parse_params: string;
			display_value: string;
			validate: string;
		}
		const defs: CodeDef[] = [];
		const defOwner: GeneratorCheck[] = [];
		const defIndexByName = new Map<string, number>();
		for (const check of generatorChecks) {
			const generator = check.entry.file;
			if (!generator) {
				// Broken TOML is already reported elsewhere.
				continue;
			}
			if (generator.name.trim() && !defIndexByName.has(generator.name.trim())) {
				defIndexByName.set(generator.name.trim(), defs.length);
			}
			defs.push({
				id: defs.length,
				parameters: generator.code.parameters,
				generate: generator.code.generate,
				parse_params: generator.code.parseParams,
				display_value: generator.code.displayValue,
				validate: generator.code.validate,
			});
			defOwner.push(check);
		}
		// The write methods of the file generators, to be compiled only.
		const filegenOwner = fileGeneratorChecks.filter((check) => check.entry.file?.code.write.trim());
		const filegens = filegenOwner.map((check, id) => ({ id, write: check.entry.file?.code.write ?? '' }));
		if (defs.length === 0 && filegens.length === 0) {
			return;
		}

		// Collect the columns whose custom generator provides a validate cell.
		interface ValidationCheck {
			id: number;
			def_id: number;
			params: Record<string, string>;
			tableCheck: TableCheck;
			columnIndex: number;
			columnName: string;
		}
		const validationChecks: ValidationCheck[] = [];
		for (const tableCheck of tableChecks) {
			const table = tableCheck.entry.table;
			if (!table) {
				continue;
			}
			table.columns.forEach((column, columnIndex) => {
				const id = column.generator?.id ?? '';
				if (!isCustomGeneratorId(id)) {
					return;
				}
				const defIndex = defIndexByName.get(customGeneratorName(id).trim());
				if (defIndex === undefined || !defs[defIndex].validate.trim()) {
					return;
				}
				validationChecks.push({
					id: validationChecks.length,
					def_id: defIndex,
					params: column.generator?.params ?? {},
					tableCheck,
					columnIndex,
					columnName: column.name,
				});
			});
		}

		const payloadJson = JSON.stringify({
			defs,
			checks: validationChecks.map(({ id, def_id, params }) => ({ id, def_id, params })),
			filegens,
		});

		const findings = await this.pythonChecks.run(payloadJson);
		if (!findings) {
			return;
		}

		for (const finding of findings.filegenSyntax) {
			const target = filegenOwner[finding.id];
			if (!target) {
				continue;
			}
			// Line of the `write = """` key; the body starts on the line below it.
			const keyLine = target.lines.findIndex((line) => /^\s*write\s*=/.test(line));
			target.diagnostics.push(
				this.diagnostic(
					this.lineRange(target.lines, keyLine >= 0 ? keyLine + Math.max(1, finding.line) : 0),
					vscode.l10n.t('Python syntax error in "{0}": {1}', 'write', finding.message),
					'filegen-python-syntax',
					true,
				),
			);
		}

		for (const finding of findings.syntax) {
			const target = defOwner[finding.id];
			if (!target) {
				continue;
			}
			// Line of the `<cell> = """` key; the body starts on the line below
			// it (multi-line TOML string, see serializeGenerator).
			const keyLine = target.lines.findIndex((line) => new RegExp(`^\\s*${finding.cell}\\s*=`).test(line));
			const bodyLine = keyLine >= 0 ? keyLine + Math.max(1, finding.line) : 0;
			target.diagnostics.push(
				this.diagnostic(
					this.lineRange(target.lines, bodyLine),
					vscode.l10n.t('Python syntax error in "{0}": {1}', finding.cell, finding.message),
					'gen-file-python-syntax',
					true,
				),
			);
		}

		for (const validation of findings.validations) {
			const target = validationChecks[validation.id];
			if (!target) {
				continue;
			}
			const { lines, columnLines } = target.tableCheck;
			const info = columnLines[target.columnIndex];
			const line = info ? info.nameLine ?? info.columnsLine : 0;
			const label = target.columnName.trim() || vscode.l10n.t('column {0}', target.columnIndex + 1);
			for (const message of validation.messages) {
				target.tableCheck.diagnostics.push(
					this.diagnostic(
						this.lineRange(lines, line),
						vscode.l10n.t('Column "{0}": {1}', label, message),
						'gen-custom-validate',
						true,
					),
				);
			}
		}
	}

	/** Validates one generator file: name, parameter list and the code cells' contract. */
	private checkGenerator(check: GeneratorCheck): void {
		const { entry, lines, diagnostics } = check;
		if (entry.error) {
			diagnostics.push(...this.parseErrorDiagnostics(entry.error, lines));
			return;
		}
		const generator = entry.file;
		if (!generator) {
			return;
		}

		if (!generator.name.trim()) {
			// Without a name the generator cannot be referenced (see generator/custom.ts).
			diagnostics.push(
				this.diagnostic(
					this.lineRange(lines, 0),
					vscode.l10n.t('This generator has no name — it cannot be selected in the table editor without one.'),
					'gen-file-missing-name',
					false,
				),
			);
		}

		const parameterLines = findParameterLineInfo(entry.text);
		const seen = new Set<string>();
		generator.parameters.forEach((parameter, index) => {
			const info = parameterLines[index];
			const range = this.lineRange(lines, info ? info.nameLine ?? info.parametersLine : 0);
			const name = parameter.name.trim();
			const label = name || vscode.l10n.t('parameter {0}', index + 1);
			if (!name) {
				diagnostics.push(
					this.diagnostic(range, vscode.l10n.t('Parameter {0} has no name.', index + 1), 'gen-file-param-unnamed', true),
				);
			} else if (seen.has(name)) {
				diagnostics.push(
					this.diagnostic(
						range,
						vscode.l10n.t('Parameter name "{0}" is used more than once.', name),
						'gen-file-param-duplicate',
						true,
					),
				);
			}
			seen.add(name);
			if (!isKnownParameterType(parameter.type)) {
				diagnostics.push(
					this.diagnostic(
						range,
						vscode.l10n.t('Parameter "{0}" has an unknown data type "{1}".', label, parameter.type),
						'gen-file-param-type',
						true,
					),
				);
			}
		});

		if (!generator.code.generate.trim()) {
			diagnostics.push(
				this.diagnostic(
					this.lineRange(lines, 0),
					vscode.l10n.t('The generate method has no code — this generator will not produce any values.'),
					'gen-file-empty-generate',
					true,
				),
			);
		}

		// The parameters() cell must return a *literal* so the notebook
		// serializer can derive the [[parameters]] blocks from it (see
		// generator/notebookCells.ts) — otherwise the derived list stays at its
		// last valid state.
		if (generator.code.parameters.trim() && parametersFromBody(generator.code.parameters) === null) {
			const keyLine = lines.findIndex((line) => /^\s*parameters\s*=/.test(line));
			diagnostics.push(
				this.diagnostic(
					this.lineRange(lines, Math.max(0, keyLine)),
					vscode.l10n.t(
						'parameters() does not return a literal list of dicts — the derived parameter list cannot be updated.',
					),
					'gen-file-parameters-literal',
					true,
				),
			);
		}
	}
}
