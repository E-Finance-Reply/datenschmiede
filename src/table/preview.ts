import * as vscode from 'vscode';
import { parseTableText } from './toml';
import { TableEntry, listTables } from './repository';
import { computeRequiredClosure } from './references';
import { listGenerators } from '../generator/repository';
import { listLookups } from '../lookup/repository';
import { listFileGenerators } from '../filegen/repository';
import { GeneratorBase } from '../generator/base';
import { CustomGenerator } from '../generator/custom';
import { resolveAnyInterpreter } from '../project/python';
import {
	Plan,
	PlanTable,
	attachAdditionalRecords,
	buildPlanColumns,
	buildPlanRelations,
	toPlanCustomGenerators,
	toPlanFileGenerators,
	toPlanLookups,
	toPlanOutput,
} from '../project/plan';
import { runPlanProcess, writePlanFile } from '../project/planRunner';
import { tableLabel, toGeneratorList } from '../workspace/items';
import { log, showErrorWithDetails } from '../outputChannel';

/** Number of records produced for a table preview. */
export const PREVIEW_LIMIT = 20;

/** Column names and generated rows of a preview run. */
export interface PreviewResult {
	columns: string[];
	/** The values as text; `null` where a record has no value (see Column.nullPercent). */
	rows: (string | null)[][];
	/**
	 * The records rendered in the table's configured output format — only
	 * present for JSON/XML, where the mapping tab shows the document itself
	 * instead of a value grid (see python/generate.py).
	 */
	text?: string;
}

/**
 * Preview for the table editor: generates PREVIEW_LIMIT records of the open
 * table using its current configuration — including every column — through the
 * same Python runner as a full generator run (python/generate.py, preview mode:
 * nothing is written).
 *
 * Referenced tables (FK/generator chains) are generated along with it, each
 * with the fixed count PREVIEW_LIMIT rather than the project cardinalities —
 * the preview needs neither a project nor a linked interpreter and instead uses
 * the Python environment active in VS Code (3.10+).
 *
 * @returns The result, or `null` on errors (this function shows the message
 * itself).
 */
export async function runTablePreview(
	context: vscode.ExtensionContext,
	document: vscode.TextDocument,
): Promise<PreviewResult | null> {
	try {
		parseTableText(document.getText());
	} catch {
		void vscode.window.showErrorMessage(
			vscode.l10n.t('This .td file contains invalid TOML — fix it before generating a preview.'),
		);
		return null;
	}

	const interpreter = await resolveAnyInterpreter();
	if (!interpreter) {
		void vscode.window.showErrorMessage(
			vscode.l10n.t('No Python 3.10+ interpreter available for the preview. Install one, then try again.'),
		);
		return null;
	}

	const [entries, generatorEntries, lookupEntries, fileGeneratorEntries] = await Promise.all([
		listTables(),
		listGenerators(),
		listLookups(),
		listFileGenerators(),
	]);
	const generators = toGeneratorList(generatorEntries, fileGeneratorEntries);

	const byPath = new Map(entries.map((entry) => [entry.relativePath, entry] as const));
	const targetPath = vscode.workspace.asRelativePath(document.uri, false);
	const target = byPath.get(targetPath);
	if (!target?.table) {
		void vscode.window.showErrorMessage(vscode.l10n.t('"{0}" was not found.', targetPath));
		return null;
	}
	const targetLabel = tableLabel(target.table, target.relativePath);

	const errors: string[] = [];
	const usedCustomGenerators = new Map<string, CustomGenerator>();
	const tables = previewTables([targetPath], entries, generators, errors, usedCustomGenerators);

	if (errors.length > 0) {
		void vscode.window.showErrorMessage(vscode.l10n.t('Cannot generate test data: {0}', errors[0]));
		return null;
	}

	const plan: Plan = {
		project_dir: vscode.Uri.joinPath(document.uri, '..').fsPath,
		output_path: '',
		project_name: '',
		tables,
		lookups: toPlanLookups(lookupEntries),
		custom_generators: toPlanCustomGenerators(usedCustomGenerators),
		file_generators: toPlanFileGenerators(fileGeneratorEntries),
		preview: { table: targetLabel, limit: PREVIEW_LIMIT },
	};
	return runPreviewPlan(context, document, plan, interpreter.path);
}

/**
 * The tables of a preview in plan format: the given ones and everything they
 * need (the FK/generator closure), each with the fixed count PREVIEW_LIMIT —
 * the project's cardinalities are irrelevant for a preview. Problems are added
 * to `errors`.
 */
export function previewTables(
	targetPaths: string[],
	entries: TableEntry[],
	generators: GeneratorBase[],
	errors: string[],
	usedCustomGenerators: Map<string, CustomGenerator>,
): PlanTable[] {
	const byPath = new Map(entries.map((entry) => [entry.relativePath, entry] as const));
	const closure = computeRequiredClosure(new Set(targetPaths), entries, generators);
	const tables: PlanTable[] = [];
	// As a set: where two tables reference each other, the closure leads back to the table itself.
	for (const path of new Set([...targetPaths, ...closure])) {
		const entry = byPath.get(path);
		if (!entry?.table) {
			continue;
		}
		const table = entry.table;
		const label = tableLabel(table, entry.relativePath);
		tables.push({
			path: entry.relativePath,
			schema: table.schema.trim(),
			name: table.name.trim() || entry.relativePath,
			label,
			records: PREVIEW_LIMIT,
			driving_fk: null,
			driving_fk_column: null,
			// A leading lookup list also governs the preview — the record count
			// then comes from the list, not from PREVIEW_LIMIT.
			driving_lookup: table.drivingLookup.trim() || null,
			additional_records: [],
			// No foreign key decides the records of a preview: a relationship's own number of them is not read.
			relations: buildPlanRelations(table, label, errors, false),
			columns: buildPlanColumns(table, label, generators, errors, usedCustomGenerators),
			output: toPlanOutput(table, label, generators),
		});
	}
	// The records a foreign key adds to the table it points at are part of the
	// preview as well — a handful of them: enough to see the reference at work.
	attachAdditionalRecords(tables, errors, PREVIEW_LIMIT);
	return tables;
}

/**
 * Runs a preview plan (one with `preview` set) through the Python runner and
 * returns what it reports for the target — or `null` on errors, which this
 * function shows itself.
 *
 * @param document The file the preview is of: its folder is where the runner works.
 */
export async function runPreviewPlan(
	context: vscode.ExtensionContext,
	document: vscode.TextDocument,
	plan: Plan,
	pythonPath: string,
): Promise<PreviewResult | null> {
	const targetLabel = plan.preview?.table ?? '';
	const interpreter = { path: pythonPath };
	const planUri = await writePlanFile(context, plan, 'preview');

	log(`Preview "${targetLabel}" — ${interpreter.path}`);

	return vscode.window.withProgress(
		// Same notification style as a real generation run, so a preview that
		// takes a moment is visible rather than hidden in the status bar.
		{ location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Generating preview…'), cancellable: false },
		async () => {
			let result: PreviewResult | null = null;

			// Process start, protocol parsing and the shared `log`/`error`
			// handling live in the common runner (planRunner.ts).
			const run = await runPlanProcess({
				pythonPath: interpreter.path,
				context,
				planUri,
				cwd: vscode.Uri.joinPath(document.uri, '..').fsPath,
				errorMessage: (message) => vscode.l10n.t('Preview failed: {0}', message),
				onEvent: (event) => {
					if (event.event === 'preview') {
						result = {
							columns: Array.isArray(event.columns) ? (event.columns as string[]) : [],
							rows: Array.isArray(event.rows) ? (event.rows as (string | null)[][]) : [],
							text: typeof event.text === 'string' ? event.text : undefined,
						};
					}
				},
			});

			if (result) {
				log(`Preview "${targetLabel}" finished: ${(result as PreviewResult).rows.length} rows.`);
			} else if (!run.reportedError) {
				log(`ERROR: preview exited with code ${String(run.code)} without a result.`);
				void showErrorWithDetails(
					vscode.l10n.t('Preview failed (exit code {0}). {1}', String(run.code), run.stderrText.slice(-400)),
				);
			}
			return result;
		},
	);
}
