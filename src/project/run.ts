import * as vscode from 'vscode';
import { Project } from './model';
import { buildPlan, planSetSummary, planTableSummary } from './plan';
import { parseProjectText, serializeProject } from './toml';
import { pickPythonInterpreter, resolveLinkedInterpreter } from './python';
import { replaceDocumentText } from '../editorWebview';
import { listTables, readFileText } from '../table/repository';
import { listGenerators } from '../generator/repository';
import { listLookups } from '../lookup/repository';
import { listFileGenerators } from '../filegen/repository';
import { listSets } from '../setop/repository';
import { toGeneratorList } from '../workspace/items';
import { checkRequirements, reportRequirements } from './requirements';
import { runPlanProcess, writePlanFile } from './planRunner';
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
	const [entries, generatorEntries, lookupEntries, fileGeneratorEntries, setEntries] = await Promise.all([
		listTables(),
		listGenerators(),
		listLookups(),
		listFileGenerators(),
		listSets(),
	]);
	const plan = buildPlan(vscode.Uri.joinPath(uri, '..').fsPath, project, {
		tables: entries,
		generators: toGeneratorList(generatorEntries, fileGeneratorEntries),
		lookups: lookupEntries,
		fileGenerators: fileGeneratorEntries,
		sets: setEntries,
	});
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
		channel.appendLine(`    ${planTableSummary(table)}`);
	}
	for (const set of plan.plan.sets ?? []) {
		channel.appendLine(`    ${planSetSummary(set)}`);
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
							// A set operation is reported like a table, once all tables exist.
							log(`${event.kind === 'set' ? 'Set operation' : 'Table'} ${String(event.table ?? '')} (${Number(event.index) + 1}/${total}) …`);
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
export function activeProjectUri(): vscode.Uri | undefined {
	const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
	if (input instanceof vscode.TabInputCustom && input.uri.path.endsWith('.tdproject')) {
		return input.uri;
	}
	if (input instanceof vscode.TabInputText && input.uri.path.endsWith('.tdproject')) {
		return input.uri;
	}
	return undefined;
}
