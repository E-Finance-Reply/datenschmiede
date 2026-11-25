import * as vscode from 'vscode';
import { Project, parseReferenceDate, parseSeed } from './model';
import { parseProjectText, serializeProject } from './toml';
import { validateProjectSettings } from './validation';
import { formatProjectIssueMessage, formatTableIssueMessage } from '../diagnosticMessages';
import { pickPythonInterpreter, resolveLinkedInterpreter } from './python';
import { replaceDocumentText } from '../editorWebview';
import { parseCardinality, parseCount } from '../table/cardinality';
import { Table, parseNullPercent } from '../table/model';
import { TableEntry, listTables, readFileText, tableLabel } from '../table/repository';
import { GeneratorConfig, ownForeignKeysOf, referenceContext } from '../generator/types';
import { GeneratorBase, generatorsById } from '../generator/base';
import { listGenerators, toGeneratorList } from '../generator/repository';
import { CustomGenerator } from '../generator/custom';
import { listLookups } from '../lookup/repository';
import { listFileGenerators, toPlanFileGenerators } from '../filegen/repository';
import { checkRequirements, reportRequirements } from './requirements';
import { runPlanProcess, toPlanOutput, writePlanFile } from './planRunner';
import { RunOrigin, saveRunResult } from './runResults';
import { getOutputChannel, log, showErrorWithDetails } from '../outputChannel';

/**
 * "Generate Test Data" command (run button in the project editor's title bar,
 * or the start button on the webview's overview tab).
 *
 * Builds a plan (JSON) from the project (.tdproject), its tables (.td), the
 * lookup lists (.lkp) and the custom generators (.tdgen) and hands it to the
 * Python runner (python/generate.py) using the linked interpreter. The runner
 * first determines the generation order (tables topologically, then column by
 * column within each) and then produces the data vectorized with pandas/numpy;
 * its progress (JSON lines on stdout) is surfaced as VS Code progress. Output
 * lands in the `output/` folder next to the project file.
 */
export async function runGenerationCommand(context: vscode.ExtensionContext, resource?: vscode.Uri): Promise<void> {
	const uri = resource ?? activeProjectUri();
	if (!uri) {
		void vscode.window.showErrorMessage(vscode.l10n.t('Open a test data project (.tdproject) first.'));
		return;
	}

	// The run button, the title bar and Ctrl+F5 all end up here, and none of
	// them is disabled while a run is in progress.
	const key = uri.toString();
	if (refusesSecondRun(key)) {
		return;
	}
	const prepared = await prepareRun(context, uri);
	if (!prepared) {
		return;
	}
	// Asked again, and set without an await in between: preparing takes a moment
	// and can wait for an answer, and a second click in that time gets this far
	// too. A project that only waits for such an answer is not marked as running:
	// the next click has to ask again instead of claiming that a run is going on.
	if (refusesSecondRun(key)) {
		return;
	}
	runningProjects.add(key);
	try {
		await runGeneration(context, uri, prepared.project, prepared.pythonPath);
	} finally {
		runningProjects.delete(key);
	}
}

/**
 * Projects (by URI) whose run is in progress. A second run of the same project
 * would write the same output files at the same time.
 */
const runningProjects = new Set<string>();

/** Says so and returns `true` if the project is being generated right now. */
function refusesSecondRun(key: string): boolean {
	if (!runningProjects.has(key)) {
		return false;
	}
	void vscode.window.showInformationMessage(vscode.l10n.t('Test data for this project is already being generated.'));
	return true;
}

/**
 * What a run needs before it starts: the project as its file holds it, a usable
 * interpreter and the packages the project asks for. Says what is missing, and
 * offers to link an interpreter or to install the packages.
 *
 * @returns Project and interpreter path, or `undefined` if the run cannot start.
 */
async function prepareRun(
	context: vscode.ExtensionContext,
	uri: vscode.Uri,
): Promise<{ project: Project; pythonPath: string } | undefined> {
	let project: Project;
	try {
		project = parseProjectText(await readFileText(uri));
	} catch {
		void vscode.window.showErrorMessage(
			vscode.l10n.t('This project file contains invalid TOML and cannot be updated. Fix it as text first.'),
		);
		return undefined;
	}

	if (project.tables.length === 0) {
		void vscode.window.showErrorMessage(vscode.l10n.t('This project has no tables selected yet.'));
		return undefined;
	}

	// Resolve the linked interpreter (Python 3.10+, see project/python.ts).
	let pythonLink = project.python;
	if (!pythonLink) {
		const linked = await linkInterpreterForRun(uri, project);
		if (!linked?.python) {
			return undefined;
		}
		project = linked;
		pythonLink = linked.python;
	}
	const pythonStatus = await resolveLinkedInterpreter(pythonLink);
	if (!pythonStatus.resolved || !pythonStatus.ok) {
		void vscode.window.showErrorMessage(
			vscode.l10n.t('The linked Python interpreter is not usable (missing or older than 3.10): {0}', pythonStatus.path),
		);
		return undefined;
	}

	// Extra packages the project declares (custom generators typically import
	// them) — missing ones are offered for installation and stop the run, since
	// generation would only fail with ModuleNotFoundError.
	const requirements = await checkRequirements(context, pythonStatus.path, uri, project);
	if (!(await reportRequirements(requirements, pythonStatus.path))) {
		return undefined;
	}
	return { project, pythonPath: pythonStatus.path };
}

/** One generator run of a prepared project, from building the plan to the result message. */
async function runGeneration(
	context: vscode.ExtensionContext,
	uri: vscode.Uri,
	project: Project,
	pythonPath: string,
): Promise<void> {
	const [entries, generatorEntries, lookupEntries, fileGeneratorEntries] = await Promise.all([
		listTables(),
		listGenerators(),
		listLookups(),
		listFileGenerators(),
	]);
	const generators = toGeneratorList(generatorEntries);

	const plan = buildPlan(uri, project, entries, generators, lookupEntries, fileGeneratorEntries);
	if ('errors' in plan) {
		void vscode.window.showErrorMessage(
			vscode.l10n.t('Cannot generate test data: {0}', plan.errors[0]) +
				(plan.errors.length > 1 ? ` (+${plan.errors.length - 1})` : ''),
		);
		return;
	}

	// Write the plan as JSON into the extension's global storage (not part of
	// the workspace) and start the Python runner with it.
	const planUri = await writePlanFile(context, plan.plan, 'plan');

	const projectName = project.name.trim() || vscode.workspace.asRelativePath(uri, false);
	const channel = getOutputChannel();
	// Reveal the run log (without stealing focus) and start with a plan
	// summary — progress (tables and columns) is appended below it live.
	channel.show(true);
	log(`Run "${projectName}" — ${pythonPath}`);
	for (const table of plan.plan.tables) {
		// A leading lookup list carries `records: 0` in the plan (the runner
		// ignores it, the list length decides) — printing that zero would claim
		// the table generates nothing.
		const records = table.driving_lookup
			? `one record per row of lookup list "${table.driving_lookup}"`
			: typeof table.records === 'number'
				? `${table.records} records`
				: `${table.records.min}..${table.records.max} per ${table.driving_fk?.table ?? '?'}`;
		channel.appendLine(`    ${table.label}: ${records}`);
	}
	const startedAt = Date.now();

	await vscode.window.withProgress(
		{
			location: vscode.ProgressLocation.Notification,
			title: vscode.l10n.t('Generating test data — {0}', projectName),
			cancellable: true,
		},
		async (progress, token) => {
			let doneFiles: { table: string; file: string; records: number }[] | null = null;
			/** Output folder as resolved by the runner (variables substituted), from the done event. */
			let doneOutputDir = '';
			/** Record count of every finished table — also of temporary ones, which appear in no file list. */
			const counts: Record<string, number> = {};
			/** Seed and reference date as the runner reports them: the project's, or what it took for this run. */
			const origin: RunOrigin = {};

			// Process start, protocol parsing and the shared `log`/`error`
			// handling live in the common runner (planRunner.ts) — only the
			// run-specific events (progress + result) are handled here.
			const result = await runPlanProcess({
				pythonPath,
				context,
				planUri,
				cwd: vscode.Uri.joinPath(uri, '..').fsPath,
				token,
				onCancel: () => log(`Run "${projectName}" cancelled.`),
				errorMessage: (message) => vscode.l10n.t('Test data generation failed: {0}', message),
				onEvent: (event) => {
					switch (event.event) {
						case 'start': {
							if (typeof event.seed === 'number') {
								origin.seed = event.seed;
							}
							if (typeof event.reference_date === 'string') {
								origin.referenceDate = event.reference_date;
							}
							// A drawn seed is worth nothing unless it can be found
							// again: entered in the project, both values repeat exactly
							// this run.
							log(
								`Seed ${String(origin.seed ?? '?')}${event.seed_fixed ? '' : ' (drawn for this run)'}, ` +
									`reference date ${origin.referenceDate ?? '?'}${plan.plan.reference_date ? '' : ' (the moment of this run)'}.`,
							);
							break;
						}
						case 'table_start': {
							progress.report({ message: String(event.table ?? '') });
							const total = Number(event.total) || plan.plan.tables.length;
							log(`Table ${String(event.table ?? '')} (${Number(event.index) + 1}/${total}) …`);
							break;
						}
						case 'column_done': {
							// Column-by-column progress in the log (without a timestamp prefix).
							channel.appendLine(`    ✓ ${String(event.column ?? '')} (${Number(event.records)} values)`);
							break;
						}
						case 'table_done': {
							const total = Number(event.total) || plan.plan.tables.length;
							progress.report({
								increment: 100 / total,
								message: `${String(event.table ?? '')} (${Number(event.index) + 1}/${total})`,
							});
							// A table whose file nests the records of others is written
							// once those exist (see `table_written` below).
							log(
								event.deferred
									? `  ${String(event.table ?? '')}: ${Number(event.records)} records, written once the tables nested in its file are generated`
									: `  ${String(event.table ?? '')}: ${Number(event.records)} records -> ${String(event.file ?? '')}`,
							);
							if (typeof event.table === 'string' && typeof event.records === 'number') {
								counts[event.table] = event.records;
							}
							break;
						}
						case 'table_written': {
							log(`  ${String(event.table ?? '')}: ${Number(event.records)} records with their nested records -> ${String(event.file ?? '')}`);
							break;
						}
						case 'done': {
							doneFiles = Array.isArray(event.files) ? (event.files as typeof doneFiles) : [];
							doneOutputDir = typeof event.output_dir === 'string' ? event.output_dir : '';
							// Files of the run as a whole rather than of one table (the
							// load order of SQL scripts) — named in the log, not counted
							// among the table files.
							for (const extra of Array.isArray(event.extra_files) ? event.extra_files : []) {
								log(`  also written: ${String(extra)}`);
							}
							break;
						}
					}
				},
			});

			if (result.cancelled) {
				return;
			}
			if (doneFiles) {
				const files: { table: string; file: string; records: number }[] = doneFiles;
				const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
				log(`Run "${projectName}" finished in ${seconds}s: ${files.length} file(s) in ${doneOutputDir || plan.plan.project_dir}`);
				// Remember the real record counts for the ER diagram and the seed
				// that produced them (see runResults.ts).
				await saveRunResult(context, uri, counts, origin);
				const openLabel = vscode.l10n.t('Open Output Folder');
				void vscode.window
					.showInformationMessage(
						vscode.l10n.t(
							'Test data generated: {0} file(s) in "{1}".',
							files.length,
							doneOutputDir || plan.plan.project_dir,
						),
						openLabel,
					)
					.then((choice) => {
						if (choice === openLabel && files.length > 0) {
							void vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(files[0].file));
						}
					});
			} else if (!result.reportedError) {
				log(`ERROR: run exited with code ${String(result.code)} without a result.`);
				void showErrorWithDetails(
					vscode.l10n.t(
						'Test data generation failed (exit code {0}). {1}',
						String(result.code),
						result.stderrText.slice(-400),
					),
				);
			}
		},
	);
}

/**
 * A run without a linked interpreter: asks the same question the project editor
 * asks when opening such a project (see python.ts#ensurePythonLinked) — but
 * here with the buttons that answer it, writes the choice into the project file
 * and hands back the updated project so the run can carry on.
 *
 * @returns The project including the link, or `null` if the user declined.
 */
async function linkInterpreterForRun(uri: vscode.Uri, project: Project): Promise<Project | null> {
	const selectLabel = vscode.l10n.t('Select Interpreter');
	const choice = await vscode.window.showErrorMessage(
		vscode.l10n.t('This test data project has no linked Python interpreter yet. Select one now?'),
		selectLabel,
		vscode.l10n.t('Cancel'),
	);
	if (choice !== selectLabel) {
		return null;
	}
	const link = await pickPythonInterpreter();
	if (!link) {
		return null;
	}

	// Write it into the project file the same way the editor does — through the
	// document, so an open custom editor picks the change up instead of being
	// overwritten behind its back.
	const updated: Project = { ...project, python: link };
	const document = await vscode.workspace.openTextDocument(uri);
	await replaceDocumentText(document, serializeProject(updated));
	return updated;
}

/** Project URI of the active editor tab, if a .tdproject is open there (invocation via the Command Palette). */
function activeProjectUri(): vscode.Uri | undefined {
	const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
	if (input instanceof vscode.TabInputCustom && input.uri.path.endsWith('.tdproject')) {
		return input.uri;
	}
	if (input instanceof vscode.TabInputText && input.uri.path.endsWith('.tdproject')) {
		return input.uri;
	}
	return undefined;
}

/** One column as handed to python/generate.py (snake_case: this is the wire format). */
export interface PlanColumn {
	name: string;
	type: string;
	pk: boolean;
	fk: boolean;
	fk_table: string;
	fk_column: string;
	/** Column is generated but not written to the output file (see Column.hidden). */
	hidden: boolean;
	/** The values must be distinct (see Column.unique); a primary key is read from `pk`. */
	unique: boolean;
	/** Share of the values to leave empty, 0..100 (see Column.nullPercent). */
	null_percent: number;
	generator: (GeneratorConfig & { table_refs: string[]; own_column_refs: string[] }) | null;
}

/** One table of the plan, including its record count and output settings. */
export interface PlanTable {
	path: string;
	schema: string;
	name: string;
	label: string;
	records: number | { min: number; max: number };
	driving_fk: { table: string; column: string } | null;
	driving_fk_column: string | null;
	/**
	 * Name of the lookup list leading this table: it then gets exactly one
	 * record per list row (each row used once, in list order) and `records` is
	 * ignored — see Table.drivingLookup and run_table in python/generate.py.
	 */
	driving_lookup: string | null;
	columns: PlanColumn[];
	output: PlanOutput;
}

/** One node of the JSON/XML target structure in plan format (see StructureNode). */
export interface PlanStructureNode {
	name: string;
	kind: string;
	value_type: string;
	source_kind: string;
	source: string;
	/** `children` nodes only: the table whose records are nested, and its foreign key column that links them. */
	table?: string;
	via?: string;
	children: PlanStructureNode[];
}

/** A table's output configuration in plan format (snake_case: this is the wire format). */
export interface PlanOutput {
	file_name: string;
	format: string;
	csv: {
		delimiter: string;
		quote_all: boolean;
		decimal: string;
		date_format: string;
		datetime_format: string;
		include_header: boolean;
		encoding: string;
		line_ending: string;
		null_token: string;
		bool_true: string;
		bool_false: string;
	};
	xlsx: {
		sheet_name: string;
		start_cell: string;
		include_header: boolean;
		freeze_header: boolean;
		auto_filter: boolean;
		auto_fit_columns: boolean;
		date_format: string;
		datetime_format: string;
	};
	json: {
		root_name: string;
		indent: number;
		json_lines: boolean;
		ascii_only: boolean;
		date_format: string;
		datetime_format: string;
		encoding: string;
		omit_nulls: boolean;
		nodes: PlanStructureNode[];
	};
	xml: {
		root_element: string;
		record_element: string;
		indent: number;
		declaration: boolean;
		date_format: string;
		datetime_format: string;
		encoding: string;
		null_handling: string;
		nodes: PlanStructureNode[];
	};
	fixed: {
		include_header: boolean;
		truncate: boolean;
		line_ending: string;
		date_format: string;
		datetime_format: string;
		decimal: string;
		encoding: string;
		fields: { column: string; width: number; align: string; pad: string }[];
	};
	sql: {
		dialect: string;
		table_name: string;
		create_table: string;
		constraints: boolean;
		batch_size: number;
		transaction: boolean;
		line_ending: string;
		encoding: string;
	};
	parquet: {
		compression: string;
		timestamp_unit: string;
		/** Scale of exact decimals, or `null` to write `decimal` columns as floating point numbers. */
		decimal_scale: number | null;
	};
}

/** The complete job handed to the Python runner on stdin. */
export interface Plan {
	/** Folder of the project (or table) file — the anchor for the (relative) output folder. */
	project_dir: string;
	/** Output folder template with `{…}` variables (empty -> `output`), resolved in python/generate.py. */
	output_path: string;
	/** Project name for the `{project}` variable. */
	project_name: string;
	tables: PlanTable[];
	lookups: { name: string; columns: string[]; rows: { values: string[]; weight: string }[] }[];
	custom_generators: {
		name: string;
		parameters: { name: string; type: string }[];
		generate: string;
		parse_params: string;
		display_value: string;
		validate: string;
	}[];
	/** Custom file generators (.filegen) used by the plan's tables. */
	file_generators: { name: string; extension: string; structure: string; write: string }[];
	/** Preview mode (see table/preview.ts): write nothing, report this table's rows back instead. */
	preview?: { table: string; limit: number };
	/**
	 * Seed all random values derive from (see Project.seed). Left out, the
	 * runner draws one per run and reports it with its `start` event.
	 */
	seed?: number;
	/** "Today" for generated values, as `2026-01-31T14:30:00` (see Project.referenceDate); left out, the moment of the run. */
	reference_date?: string;
}

/**
 * Builds a table's plan columns including the resolved generator references
 * (table_refs/own_column_refs, which drive the generation order in
 * python/generate.py). Unresolvable generators are appended to `errors` as a
 * message; custom generators actually used are collected in
 * `usedCustomGenerators`. Shared basis for the full run (buildPlan) and the
 * table preview (table/preview.ts).
 */
export function buildPlanColumns(
	table: Table,
	label: string,
	generators: GeneratorBase[],
	errors: string[],
	usedCustomGenerators: Map<string, CustomGenerator>,
): PlanColumn[] {
	const ownColumns = table.columns.map((c) => c.name.trim()).filter((c) => c.length > 0);
	const ownForeignKeys = ownForeignKeysOf(table.columns);
	const byId = generatorsById(generators);
	return table.columns.map((column, columnIndex): PlanColumn => {
		let generator: PlanColumn['generator'] = null;
		const config = column.generator;
		if (config?.id.trim()) {
			const resolved = byId.get(config.id);
			if (!resolved) {
				errors.push(vscode.l10n.t('Column "{0}.{1}": generator "{2}" was not found.', label, column.name, config.id));
			} else {
				if (resolved instanceof CustomGenerator) {
					usedCustomGenerators.set(resolved.name, resolved);
				}
				const refs = resolved.requiredRefs(config, referenceContext(column, ownColumns, ownForeignKeys));
				generator = { ...config, table_refs: refs.tables, own_column_refs: refs.ownColumns };
			}
		}
		// A share that is no number stops the run with the message the Problems
		// view shows for it — generating without gaps would hide the mistake.
		const rawNullPercent = (column.nullPercent ?? '').trim();
		const nullPercent = rawNullPercent === '' ? 0 : parseNullPercent(rawNullPercent);
		if (nullPercent === null) {
			errors.push(
				formatTableIssueMessage({ columnIndex, columnName: column.name, kind: 'null-invalid', detail: rawNullPercent }),
			);
		}
		return {
			name: column.name,
			type: column.type,
			pk: column.pk,
			fk: column.fk,
			fk_table: column.fkTable.trim(),
			fk_column: column.fkColumn.trim(),
			hidden: column.hidden,
			unique: !!column.unique,
			null_percent: nullPercent ?? 0,
			generator,
		};
	});
}

/** Condenses the custom generators actually used into the plan format. */
export function toPlanCustomGenerators(usedCustomGenerators: Map<string, CustomGenerator>): Plan['custom_generators'] {
	return [...usedCustomGenerators.values()].map((generator) => ({
		name: generator.name,
		parameters: generator.file.parameters.map((p) => ({ name: p.name, type: p.type })),
		generate: generator.file.code.generate,
		parse_params: generator.file.code.parseParams,
		display_value: generator.file.code.displayValue,
		validate: generator.file.code.validate,
	}));
}

/** All readable lookup lists in plan format — custom code can address any list via ctx.lookup(...). */
export function toPlanLookups(lookupEntries: Awaited<ReturnType<typeof listLookups>>): Plan['lookups'] {
	// Of two lists with the same name the first one counts, as in the editors
	// and in validation (see toLookupRefs) — the runner would take the last.
	const seen = new Set<string>();
	return lookupEntries
		.filter((entry) => {
			if (!entry.lookup || seen.has(entry.name)) {
				return false;
			}
			seen.add(entry.name);
			return true;
		})
		.map((entry) => ({
			name: entry.name,
			columns: entry.lookup?.columns ?? [],
			rows: (entry.lookup?.rows ?? []).map((row) => ({ values: row.values, weight: row.weight })),
		}));
}

/**
 * Builds the plan for python/generate.py — or a list of errors if the project
 * is not runnable yet (missing files, missing or invalid record counts,
 * unresolvable generators). The errors mirror the editors' diagnostics; here
 * they are merely summarized briefly for the run notification.
 */
function buildPlan(
	projectUri: vscode.Uri,
	project: Project,
	entries: TableEntry[],
	generators: GeneratorBase[],
	lookupEntries: Awaited<ReturnType<typeof listLookups>>,
	fileGeneratorEntries: Awaited<ReturnType<typeof listFileGenerators>>,
): { plan: Plan } | { errors: string[] } {
	// A seed or reference date that cannot be used stops the run with the
	// message the Problems view shows for it — silently generating with another
	// one would defeat what they are for.
	const errors: string[] = validateProjectSettings(project).map(formatProjectIssueMessage);
	const seed = parseSeed(project.seed);
	const referenceDate = parseReferenceDate(project.referenceDate);
	const byPath = new Map(entries.map((entry) => [entry.relativePath, entry] as const));
	const selectedLabels = new Set<string>();
	for (const projectTable of project.tables) {
		const entry = byPath.get(projectTable.path);
		if (entry?.table) {
			selectedLabels.add(tableLabel(entry.table, entry.relativePath));
		}
	}

	const usedCustomGenerators = new Map<string, CustomGenerator>();
	const tables: PlanTable[] = [];

	for (const projectTable of project.tables) {
		const entry = byPath.get(projectTable.path);
		if (!entry?.table) {
			errors.push(vscode.l10n.t('"{0}" was not found.', projectTable.path));
			continue;
		}
		const table = entry.table;
		const label = tableLabel(table, entry.relativePath);

		// Driving FK column: the first FK column with a valid target — together
		// with the cardinality it determines the row count (see
		// python/generate.py#run_table).
		const driving = table.columns.find(
			(column) =>
				column.fk &&
				column.fkTable.trim() !== '' &&
				column.fkTable.trim() !== label &&
				selectedLabels.has(column.fkTable.trim()),
		);

		// A leading lookup list determines the record count entirely (one per
		// list row), so neither a fixed count nor a cardinality is read.
		const drivingLookup = table.drivingLookup.trim();
		if (drivingLookup && !lookupEntries.some((entry) => entry.name === drivingLookup)) {
			errors.push(
				vscode.l10n.t('Table "{0}": leading lookup list "{1}" was not found.', label, drivingLookup),
			);
			continue;
		}

		const rawRecords = (projectTable.records ?? '').trim();
		let records: number | { min: number; max: number };
		if (drivingLookup) {
			// Ignored by the runner; kept as a number so the plan type stays simple.
			records = 0;
		} else if (driving) {
			const cardinality = parseCardinality(rawRecords);
			if (!cardinality) {
				errors.push(vscode.l10n.t('Table "{0}": invalid number of related records (use e.g. "5" or "1..3").', label));
				continue;
			}
			records = cardinality;
		} else {
			const count = parseCount(rawRecords);
			if (count === null) {
				errors.push(vscode.l10n.t('Table "{0}": invalid number of records (use e.g. "100").', label));
				continue;
			}
			records = count;
		}

		const columns = buildPlanColumns(table, label, generators, errors, usedCustomGenerators);

		tables.push({
			path: entry.relativePath,
			schema: table.schema.trim(),
			name: table.name.trim() || entry.relativePath,
			label,
			records,
			driving_fk: driving && !drivingLookup ? { table: driving.fkTable.trim(), column: driving.fkColumn.trim() } : null,
			driving_fk_column: driving && !drivingLookup ? driving.name : null,
			driving_lookup: drivingLookup || null,
			columns,
			output: toPlanOutput(table),
		});
	}

	if (errors.length > 0) {
		return { errors };
	}

	return {
		plan: {
			project_dir: vscode.Uri.joinPath(projectUri, '..').fsPath,
			output_path: project.outputPath,
			project_name: project.name.trim(),
			tables,
			lookups: toPlanLookups(lookupEntries),
			custom_generators: toPlanCustomGenerators(usedCustomGenerators),
			file_generators: toPlanFileGenerators(fileGeneratorEntries),
			...(seed !== null ? { seed } : {}),
			...(referenceDate !== null ? { reference_date: referenceDate } : {}),
		},
	};
}
