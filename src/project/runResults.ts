import * as vscode from 'vscode';

/**
 * Remembers, per project, the result of the last generator run — the *real*
 * record count per table (with cardinality ranges such as "1..3" the run rolls
 * the dice, so the actual count is only known afterwards). Stored in the
 * workspaceState (machine/workspace-local, not part of the `.tdproject` file —
 * a run artifact, not configuration); displayed in the project editor's ER
 * diagram (see project/diagram.ts). The event connects the run command
 * (project/run.ts) with the open project webviews
 * (project/editorProvider.ts) without either knowing about the other.
 */

/** The stored outcome of one generator run. */
export interface RunResult {
	/** Time the run finished (epoch milliseconds). */
	finishedAt: number;
	/** Real record count per logical table identity (`schema.name`). */
	counts: Record<string, number>;
	/**
	 * The seed the run used — the project's own, or the one drawn for this run.
	 * Entering it in the project repeats exactly that run (missing in results
	 * stored before runs had a seed).
	 */
	seed?: number;
	/** "Today" of that run's generated values (`2026-01-31T14:30:00`) — the other half of what repeats it. */
	referenceDate?: string;
}

/** What made a run's values what they are: entered in the project, both repeat the run. */
export interface RunOrigin {
	seed?: number;
	referenceDate?: string;
}

const STATE_KEY = 'datenschmiede.lastRunResults';

const emitter = new vscode.EventEmitter<vscode.Uri>();
/** Fires with the project URI after every stored run result. */
export const onDidSaveRunResult = emitter.event;

/**
 * Stores the result of a successful run and notifies open project webviews.
 *
 * @param counts Record count of every table of the run — also of temporary
 * ones, which write no file but still have rows the diagram shows.
 */
export async function saveRunResult(
	context: vscode.ExtensionContext,
	projectUri: vscode.Uri,
	counts: Record<string, number>,
	origin: RunOrigin = {},
): Promise<void> {
	const all = { ...context.workspaceState.get<Record<string, RunResult>>(STATE_KEY, {}) };
	all[projectUri.toString()] = {
		finishedAt: Date.now(),
		counts,
		...(origin.seed !== undefined ? { seed: origin.seed } : {}),
		...(origin.referenceDate ? { referenceDate: origin.referenceDate } : {}),
	};
	await context.workspaceState.update(STATE_KEY, all);
	emitter.fire(projectUri);
}

/** The stored result of a project's last run, or `null` if it has never run. */
export function getRunResult(context: vscode.ExtensionContext, projectUri: vscode.Uri): RunResult | null {
	const all = context.workspaceState.get<Record<string, RunResult>>(STATE_KEY, {});
	return all[projectUri.toString()] ?? null;
}
