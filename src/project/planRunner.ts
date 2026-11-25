import * as vscode from 'vscode';
import type { Plan } from './plan';
import { runRunnerProcess } from './runnerProcess';
import { getOutputChannel, log, showErrorWithDetails } from '../outputChannel';
import { encodeUtf8 } from '../encoding';
import { installWithPip } from './requirements';

/**
 * Shared building blocks for the callers of the Python runner inside VS Code:
 * the full generator run (project/run.ts), the table preview (table/preview.ts)
 * and the profiling of data files (import/profile/run.ts). Everything they do
 * identically lives here — writing the plan file, handling `log`/`error`
 * events, cleaning up — so it does not have to be maintained twice. The process
 * itself and its protocol are those of runnerProcess.ts, which the command line
 * uses as well.
 */

/**
 * Writes the plan as JSON into the extension's global storage (not part of the
 * workspace); runPlanProcess deletes it again. The request of another script
 * of python/ travels the same way (see PlanProcessOptions.script).
 */
export async function writePlanFile(
	context: vscode.ExtensionContext,
	plan: Plan | object,
	prefix: string,
): Promise<vscode.Uri> {
	await vscode.workspace.fs.createDirectory(context.globalStorageUri);
	const planUri = vscode.Uri.joinPath(context.globalStorageUri, `${prefix}-${Date.now()}.json`);
	await vscode.workspace.fs.writeFile(planUri, encodeUtf8(JSON.stringify(plan)));
	return planUri;
}

/** Everything runPlanProcess needs to start and supervise one runner process. */
export interface PlanProcessOptions {
	/** Interpreter used to start the script. */
	pythonPath: string;
	/**
	 * Script of python/ to start — the generator unless said otherwise. Another
	 * script has to speak the same protocol: the plan file as its first
	 * argument, JSON lines on stdout, `error` events as generate.py reports them.
	 */
	script?: string;
	context: vscode.ExtensionContext;
	/** The plan file written by writePlanFile — deleted once the run finishes. */
	planUri: vscode.Uri;
	/** Working directory of the runner (folder of the project/table file). */
	cwd: string;
	/** Cancellation via the VS Code progress indicator (full run only). */
	token?: vscode.CancellationToken;
	/** Extra log output on cancellation (e.g. "Run … cancelled"). */
	onCancel?: () => void;
	/** Formats the notification for an `error` event (details go to the output channel). */
	errorMessage: (message: string) => string;
	/** All other events (table_start, table_done, done, preview, …) — `log` and `error` are handled by the runner itself. */
	onEvent: (event: Record<string, unknown>) => void;
}

/** Outcome of one runner process. */
export interface PlanProcessResult {
	code: number | null;
	cancelled: boolean;
	/** `true` if an error message was already shown (error event or spawn failure) — do not show a second one. */
	reportedError: boolean;
	stderrText: string;
}

/**
 * Starts python/generate.py with a plan file and interprets its JSON-lines
 * protocol (stdout):
 *
 * - `log` events (ctx.log(...) from custom generators) go to the
 *   "Datenschmiede" output channel, as does the complete stderr.
 * - `error` events are surfaced as a notification (wording via `errorMessage`),
 *   with the traceback in the output channel; if Python packages are missing
 *   (`missing-packages`), the notification offers to install them visibly in a
 *   terminal using exactly this interpreter.
 * - everything else is forwarded to `onEvent`.
 *
 * The plan file and the runner's temporary folder are deleted at the end;
 * whether an additional "finished without a result" message is needed is
 * decided by the caller from the result.
 */
export async function runPlanProcess(options: PlanProcessOptions): Promise<PlanProcessResult> {
	const channel = getOutputChannel();
	const scriptPath = vscode.Uri.joinPath(options.context.extensionUri, 'python', options.script ?? 'generate.py').fsPath;
	const abort = new AbortController();
	const cancelSub = options.token?.onCancellationRequested(() => {
		if (options.onCancel) {
			options.onCancel();
		}
		abort.abort();
	});
	let reportedError = false;

	const result = await runRunnerProcess({
		pythonPath: options.pythonPath,
		scriptPath,
		planPath: options.planUri.fsPath,
		cwd: options.cwd,
		signal: abort.signal,
		// Python stderr (warnings, unexpected output) goes to the
		// "Datenschmiede" output channel in full.
		onStderr: (text) => channel.append(text),
		onEvent: (event) => {
			switch (event.event) {
				case 'log': {
					// ctx.log(...) from (custom) generators.
					channel.appendLine(`    » ${String(event.message ?? '')}`);
					break;
				}
				case 'error': {
					reportedError = true;
					// Full details (including the Python traceback) go to the
					// output channel — the notification offers "Show Details"
					// for exactly that.
					log(`ERROR: ${String(event.message ?? '')}`);
					if (typeof event.traceback === 'string' && event.traceback.trim()) {
						channel.appendLine(event.traceback);
					}
					if (event.code === 'missing-packages') {
						const packages: string[] = Array.isArray(event.packages) ? event.packages.map(String) : ['pandas', 'numpy'];
						const installLabel = vscode.l10n.t('Install packages');
						void showErrorWithDetails(
							vscode.l10n.t('Python packages are missing for test data generation: {0}', packages.join(' ')),
							installLabel,
						).then((choice) => {
							if (choice === installLabel) {
								// Installation deliberately visible in a terminal rather
								// than hidden in the background — the interpreter in use
								// is addressed directly.
								installWithPip(options.pythonPath, { packages });
							}
						});
					} else {
						void showErrorWithDetails(options.errorMessage(String(event.message ?? '')));
					}
					break;
				}
				default:
					options.onEvent(event);
					break;
			}
		},
	});

	cancelSub?.dispose();
	void vscode.workspace.fs.delete(options.planUri).then(undefined, () => undefined);
	if (result.spawnError) {
		reportedError = true;
		log(`ERROR: unable to start python: ${String(result.spawnError.message)}`);
		void showErrorWithDetails(vscode.l10n.t('Unable to start Python: {0}', String(result.spawnError.message)));
	}
	return {
		code: result.code,
		cancelled: options.token?.isCancellationRequested ?? false,
		reportedError,
		stderrText: result.stderrText,
	};
}
