import * as vscode from 'vscode';
import { log, showErrorWithDetails } from '../../outputChannel';
import { runPlanProcess, writePlanFile } from '../../project/planRunner';
import { resolveAnyInterpreter } from '../../project/python';
import { ProfileResult, profileRequest, readProfileResult } from './contract';
import { baseName } from './toDraft';

/**
 * Runs python/profile_data.py over the given data files and returns what it
 * found out about them.
 *
 * This is the one place where the extension reads data files a user points it
 * at, so it only ever starts from the import the user started, on exactly the
 * files they picked — never from the index, the diagnostics or on activation.
 * The script reads and counts; what it reports is described at its top and is
 * shown in the review before anything of it is written anywhere.
 *
 * @returns The result, or `null` if there is none (this function has then said why).
 */
export async function runProfile(context: vscode.ExtensionContext, files: vscode.Uri[]): Promise<ProfileResult | null> {
	const interpreter = await resolveAnyInterpreter();
	if (!interpreter) {
		void vscode.window.showErrorMessage(
			vscode.l10n.t('No Python 3.10+ interpreter available to read the data files. Install one, then try again.'),
		);
		return null;
	}

	const requestUri = await writePlanFile(
		context,
		profileRequest(files.map((file) => file.fsPath)),
		'profile',
	);
	// Names and counts only — the channel is a log, and a log is no place for data.
	log(`Profile of ${files.length} data files — ${interpreter.path}${files.map((file) => `\n    ${file.fsPath}`).join('')}`);

	return vscode.window.withProgress(
		{ location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Reading data files…'), cancellable: true },
		async (progress, token) => {
			let result: ProfileResult | null = null;
			const run = await runPlanProcess({
				pythonPath: interpreter.path,
				script: 'profile_data.py',
				context,
				planUri: requestUri,
				cwd: vscode.Uri.joinPath(files[0], '..').fsPath,
				token,
				errorMessage: (message) => vscode.l10n.t('The data files could not be read: {0}', message),
				onEvent: (event) => {
					if (event.event === 'file_start' && typeof event.path === 'string') {
						progress.report({ message: baseName(event.path) });
					} else if (event.event === 'file_done' && typeof event.path === 'string') {
						log(`    ${baseName(event.path)}: ${String(event.rows ?? '?')} rows`);
					} else if (event.event === 'result') {
						result = readProfileResult(event.result);
					}
				},
			});
			if (!result && !run.reportedError && !run.cancelled) {
				log(`ERROR: profile exited with code ${String(run.code)} without a result.`);
				void showErrorWithDetails(vscode.l10n.t('The data files could not be read (exit code {0}).', String(run.code)));
			}
			return run.cancelled ? null : result;
		},
	);
}
