import * as vscode from 'vscode';
import { spawn } from 'child_process';
import { createStreamDecoder, pythonEnv } from './encoding';
import { inlineScriptCwd, resolveAnyInterpreter } from './project/python';

/** Result of the batched Python check (see runPythonCodeChecks in diagnostics.ts). */
export interface PythonCheckResult {
	syntax: { id: number; cell: string; line: number; message: string }[];
	validations: { id: number; messages: string[] }[];
	/** Syntax errors in the `write` method of file generators (`id` = position in the payload's `filegens`). */
	filegenSyntax: { id: number; line: number; message: string }[];
}

/**
 * The Python process behind the code checks of the background validation (see
 * runPythonCodeChecks in diagnostics.ts): finds an interpreter, runs the batched
 * check script and remembers the last result, so an unchanged input starts no
 * process at all.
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
		const outcome = await this.spawnPythonCheck(pythonPath, payloadJson);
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

	/** Runs the batched Python check; `result: null` on any failure (spawn, crash, unparseable output). */
	private spawnPythonCheck(
		pythonPath: string,
		payloadJson: string,
	): Promise<{ result: PythonCheckResult | null; spawnFailed: boolean }> {
		const script = [
			'import sys, json',
			// The payload and the answer are UTF-8 in both directions — without
			// this the interpreter would use the Windows code page for its
			// standard streams and mangle umlauts in generator code and
			// validation messages.
			'for _s in (sys.stdin, sys.stdout): _s.reconfigure(encoding="utf-8")',
			'data = json.load(sys.stdin)',
			'out = {"syntax": [], "validations": [], "filegen_syntax": []}',
			// The write method of a file generator is only ever compiled here,
			// never run: what it does when called is up to a generator run.
			'for f in data.get("filegens", []):',
			'    body = f.get("write") or ""',
			'    if not body.strip():',
			'        continue',
			'    src = "def _f(df, ctx):\\n" + "\\n".join("    " + l for l in body.split("\\n")) + "\\n"',
			'    try:',
			'        compile(src, "write", "exec")',
			'    except SyntaxError as e:',
			'        out["filegen_syntax"].append({"id": f["id"], "line": (e.lineno or 2) - 1, "message": e.msg or "syntax error"})',
			'validators = {}',
			'for d in data.get("defs", []):',
			'    for cell in ("parameters", "generate", "parse_params", "display_value", "validate"):',
			'        body = d.get(cell) or ""',
			'        if not body.strip():',
			'            continue',
			'        src = "def _f(params, n=None, ctx=None):\\n" + "\\n".join("    " + l for l in body.split("\\n")) + "\\n"',
			'        try:',
			'            code = compile(src, cell, "exec")',
			'        except SyntaxError as e:',
			'            out["syntax"].append({"id": d["id"], "cell": cell, "line": (e.lineno or 2) - 1, "message": e.msg or "syntax error"})',
			'            continue',
			'        if cell == "validate":',
			'            ns = {}',
			'            try:',
			'                exec(code, ns)',
			'                validators[d["id"]] = ns["_f"]',
			'            except Exception:',
			'                pass',
			'for c in data.get("checks", []):',
			'    fn = validators.get(c.get("def_id"))',
			'    if fn is None:',
			'        continue',
			'    try:',
			'        raw = fn(dict(c.get("params") or {}))',
			'        messages = [str(m).strip() for m in (raw or []) if str(m).strip()]',
			'    except Exception as e:',
			'        messages = [f"validate raised {type(e).__name__}: {e}"]',
			'    if messages:',
			'        out["validations"].append({"id": c["id"], "messages": messages})',
			'print(json.dumps(out))',
		].join('\n');

		return new Promise((resolve) => {
			const child = spawn(pythonPath, ['-c', script], { env: pythonEnv(), cwd: inlineScriptCwd(this.context) });
			const decodeStdout = createStreamDecoder();
			let stdout = '';
			let spawnFailed = false;
			child.stdout.on('data', (chunk: Buffer) => {
				stdout += decodeStdout(chunk);
			});
			child.on('error', () => {
				spawnFailed = true;
			});
			child.on('close', () => {
				try {
					const result = JSON.parse(stdout.trim());
					resolve({
						result: {
							syntax: Array.isArray(result.syntax) ? result.syntax : [],
							validations: Array.isArray(result.validations) ? result.validations : [],
							filegenSyntax: Array.isArray(result.filegen_syntax) ? result.filegen_syntax : [],
						},
						spawnFailed,
					});
				} catch {
					resolve({ result: null, spawnFailed });
				}
			});
			child.stdin.on('error', () => undefined);
			child.stdin.write(payloadJson);
			child.stdin.end();
		});
	}
}
