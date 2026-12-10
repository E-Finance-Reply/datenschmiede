import * as vscode from 'vscode';
import { operandTableLabels } from './model';
import { setRequiredLabels } from './references';
import { parseSetText } from './toml';
import { listFileGenerators } from '../filegen/repository';
import { CustomGenerator } from '../generator/custom';
import { listGenerators } from '../generator/repository';
import { listLookups } from '../lookup/repository';
import { Plan, toPlanCustomGenerators, toPlanFileGenerators, toPlanLookups, toPlanSet } from '../project/plan';
import { resolveAnyInterpreter } from '../project/python';
import { PREVIEW_LIMIT, PreviewResult, previewTables, runPreviewPlan } from '../table/preview';
import { listTables } from '../table/repository';
import { toGeneratorList, toSetSourceTables } from '../workspace/items';

/**
 * Preview for the set operation editor: generates the tables the open set
 * operation combines — each with a handful of records, as a table preview
 * does (see table/preview.ts) — and reports the first records of the result.
 * Nothing is written.
 *
 * The tables of a preview are generated on their own, each with the same few
 * records: what they share is what their generators make them share (the
 * same sequence of numbers, the same lookup list), not what a project's
 * record counts would. The preview shows how the result is built and written;
 * how many records it holds only a run tells.
 *
 * @returns The result, or `null` on errors (this function shows the message itself).
 */
export async function runSetPreview(context: vscode.ExtensionContext, document: vscode.TextDocument): Promise<PreviewResult | null> {
	let set;
	try {
		set = parseSetText(document.getText());
	} catch {
		void vscode.window.showErrorMessage(vscode.l10n.t('This .tdset file contains invalid TOML — fix it before generating a preview.'));
		return null;
	}
	if (operandTableLabels(set).length === 0) {
		void vscode.window.showErrorMessage(vscode.l10n.t('This set operation has no tables yet — add the tables to combine first.'));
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
	const relativePath = vscode.workspace.asRelativePath(document.uri, false);

	const errors: string[] = [];
	const planSet = toPlanSet(relativePath, set, toSetSourceTables(entries), generators, errors);
	// The tables it reads, by the first file that carries each name — the rule
	// of every reference by logical name.
	const needed = setRequiredLabels(set, generators);
	const targetPaths = needed
		.map((label) => entries.find((entry) => entry.table && entry.label === label)?.relativePath)
		.filter((path): path is string => path !== undefined);
	const usedCustomGenerators = new Map<string, CustomGenerator>();
	const tables = previewTables(targetPaths, entries, generators, errors, usedCustomGenerators);

	if (errors.length > 0 || !planSet) {
		void vscode.window.showErrorMessage(vscode.l10n.t('Cannot generate test data: {0}', errors[0] ?? ''));
		return null;
	}

	const plan: Plan = {
		project_dir: vscode.Uri.joinPath(document.uri, '..').fsPath,
		output_path: '',
		project_name: '',
		tables,
		sets: [planSet],
		lookups: toPlanLookups(lookupEntries),
		custom_generators: toPlanCustomGenerators(usedCustomGenerators),
		file_generators: toPlanFileGenerators(fileGeneratorEntries),
		preview: { table: planSet.label, limit: PREVIEW_LIMIT },
	};
	return runPreviewPlan(context, document, plan, interpreter.path);
}
