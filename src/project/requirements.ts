import * as vscode from 'vscode';
import * as path from 'path';
import { Project } from './model';
import { inlineScriptCwd } from './python';
import { RequirementsCheck, checkRequirementsFile } from './requirementsCheck';
import { log } from '../outputChannel';

/**
 * The project's `requirements.txt`: packages a run needs beyond the built-in
 * ones (pandas/numpy, plus faker/openpyxl/duckdb where used) — typically
 * whatever a custom `.tdgen` or `.filegen` imports.
 *
 * Before a run the linked interpreter is checked against the file and anything
 * missing is offered for installation in a visible terminal, exactly like the
 * missing-package prompt of the runner itself. Nothing is installed silently.
 */

/** Checks the linked interpreter against the requirements file (see checkRequirementsFile). */
export function checkRequirements(
	context: vscode.ExtensionContext,
	pythonPath: string,
	projectUri: vscode.Uri,
	project: Project,
): Promise<RequirementsCheck> {
	return checkRequirementsFile(pythonPath, vscode.Uri.joinPath(projectUri, '..').fsPath, project, inlineScriptCwd(context));
}

/**
 * Reports the check to the user and says whether the run may continue.
 * Installing happens visibly in a terminal, using exactly the interpreter the
 * project is linked to.
 */
export async function reportRequirements(
	check: RequirementsCheck,
	pythonPath: string,
): Promise<boolean> {
	if (check.kind === 'ok') {
		return true;
	}
	if (check.kind === 'file-missing') {
		void vscode.window.showErrorMessage(
			vscode.l10n.t('The requirements file "{0}" was not found.', check.file),
		);
		return false;
	}

	log(`Missing packages from ${check.file}: ${check.packages.join(', ')}`);
	const installLabel = vscode.l10n.t('Install packages');
	const choice = await vscode.window.showErrorMessage(
		vscode.l10n.t('Python packages from the project requirements are missing: {0}', check.packages.join(', ')),
		installLabel,
	);
	if (choice === installLabel) {
		// Visible in a terminal rather than hidden in the background — the same
		// treatment the runner gives its own missing packages.
		installWithPip(pythonPath, { requirementsFile: check.file });
	}
	return false;
}

/** Type of the task that installs packages (see `taskDefinitions` in package.json). */
const PIP_TASK_TYPE = 'datenschmiede-pip';

/**
 * A distribution name as PyPI accepts it: letters, digits, `.`, `_` and `-`,
 * never starting with one of the last three — so a "package" from a runner
 * event cannot be an option of pip (`--index-url=…`) in disguise.
 */
const DISTRIBUTION_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;

/**
 * Starts `pip install` visibly in a terminal, with exactly the given
 * interpreter — for a requirements file or for a list of packages.
 *
 * It runs as a task that starts the interpreter directly, with its arguments
 * as a list: no shell reads them. That is what makes it work the same in
 * PowerShell, cmd, bash and zsh — and what keeps a path from a project file or
 * a name from a runner event from ending the command and starting another
 * one, however it is spelled.
 */
export function installWithPip(pythonPath: string, target: { requirementsFile: string } | { packages: string[] }): void {
	let what: string[];
	let cwd: string | undefined;
	if ('requirementsFile' in target) {
		what = ['-r', target.requirementsFile];
		// Relative entries inside the file (`-r other.txt`, a local path) are
		// meant relative to the file.
		cwd = path.dirname(target.requirementsFile);
	} else {
		what = target.packages.filter((name) => DISTRIBUTION_NAME.test(name));
		if (what.length === 0) {
			return;
		}
	}
	const task = new vscode.Task(
		{ type: PIP_TASK_TYPE },
		vscode.workspace.workspaceFolders?.[0] ?? vscode.TaskScope.Global,
		vscode.l10n.t('Install packages'),
		'Datenschmiede',
		new vscode.ProcessExecution(pythonPath, ['-m', 'pip', 'install', ...what], cwd ? { cwd } : undefined),
	);
	// Always shown, in a panel of its own: installing is something to watch.
	task.presentationOptions = {
		reveal: vscode.TaskRevealKind.Always,
		panel: vscode.TaskPanelKind.Dedicated,
		focus: true,
		clear: true,
	};
	void vscode.tasks.executeTask(task);
}
