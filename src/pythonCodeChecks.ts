import * as vscode from 'vscode';
import { inlineScriptCwd, resolveAnyInterpreter } from './project/python';
import { PythonCheckResult, runCodeChecks } from './workspace/codeChecks';

/**
 * The Python process behind the code checks of the background validation (see
 * workspace/codeChecks.ts for what is checked): finds an interpreter, runs the
 * batched check script and remembers the last result, so an unchanged input
 * starts no process at all.
 */
export class PythonCodeChecks {
	constructor(private readonly context: vscode.ExtensionContext) {}

	/**
	 * Resolved interpreter for the syntax check. A failure is deliberately NOT
	 * cached forever: as long as no interpreter has been found, every scan asks
	 * again (cheap, via the Python extension API) — so installing or selecting
	 * Python after startup enables the checks without a reload.
	 */
	private pythonPath: string | null = null;
	private resolvingPython: Promise<string | null> | null = null;

	/** Returns the interpreter path, resolving it at most once concurrently. */
	private getPythonPath(): Promise<string | null> {
		if (this.pythonPath) {
			return Promise.resolve(this.pythonPath);
		}
		if (!this.resolvingPython) {
			this.resolvingPython = resolveAnyInterpreter().then((status) => {
				this.resolvingPython = null;
				this.pythonPath = status?.path ?? null;
				return this.pythonPath;
			});
		}
		return this.resolvingPython;
	}

	/**
	 * Input (defs + checks as JSON) and result of the last successful Python
	 * run: if a scan changes neither the generator code nor the checked column
	 * parameters (the common case while typing in `.td` descriptions and the
	 * like), the previous result is reused instead of starting another Python
	 * process. Line positions are recomputed against the current text on every
	 * scan anyway.
	 */
	private lastPythonPayload = '';
	private lastPythonFindings: PythonCheckResult = { syntax: [], validations: [], filegenSyntax: [] };

	/**
	 * The findings for one input (defs + checks as JSON): those of the previous
	 * run while the input is unchanged, otherwise those of a new Python process.
	 * `null` without an interpreter or when the check itself failed.
	 */
	public async run(payloadJson: string): Promise<PythonCheckResult | null> {
		if (payloadJson === this.lastPythonPayload) {
			return this.lastPythonFindings;
		}
		const pythonPath = await this.getPythonPath();
		if (!pythonPath) {
			return null;
		}
		const outcome = await runCodeChecks(pythonPath, payloadJson, inlineScriptCwd(this.context));
		if (outcome.spawnFailed) {
			// Interpreter can no longer be started -> re-resolve on the next scan.
			this.pythonPath = null;
		}
		if (!outcome.result) {
			return null;
		}
		this.lastPythonPayload = payloadJson;
		this.lastPythonFindings = outcome.result;
		return outcome.result;
	}
}
