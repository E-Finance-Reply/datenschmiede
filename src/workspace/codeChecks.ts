import { spawn } from 'child_process';
import { createStreamDecoder, pythonEnv } from '../encoding';
import { customGeneratorName, isCustomGeneratorId } from '../generator/custom';
import { l10n } from '../l10n';
import { findColumnLineInfo } from '../table/toml';
import { WorkspaceFindings, addFindings, lineFinding } from './findings';
import { FileGeneratorItem, GeneratorItem, TableItem, WorkspaceItems } from './items';

/**
 * The checks of a workspace that need a Python interpreter (ONE Python start
 * for the whole workspace):
 *
 * 1. **Syntax**: every cell body of every `.tdgen` file and the `write` method
 *    of every `.filegen` file is compiled (using the same signature wrapper as
 *    python/generate.py); syntax errors show up as a warning on the matching
 *    line.
 * 2. **Custom validate check**: if a generator has a `validate` cell, it is
 *    executed for EVERY column that uses the generator (with that column's raw
 *    parameter values) — the returned warning texts are reported on the column
 *    in the `.td` file. The code comes from the user's own workspace (the same
 *    trust level as an actual generator run).
 *
 * Without VS Code: what to check and where a result belongs is decided here,
 * for the background validation of the editor (src/diagnostics.ts, which adds
 * the interpreter and a cache) and for `validate --python` of the command line.
 */

/** Result of the batched Python check. */
export interface PythonCheckResult {
	syntax: { id: number; cell: string; line: number; message: string }[];
	validations: { id: number; messages: string[] }[];
	/** Syntax errors in the `write` method of file generators (`id` = position in the payload's `filegens`). */
	filegenSyntax: { id: number; line: number; message: string }[];
}

/** One prepared check run: what Python gets, and where its answers belong. */
export interface CodeCheckRequest {
	/** Input of the check script (stdin). An unchanged input gives an unchanged result. */
	payloadJson: string;
	/** Turns a result into findings and adds them to those of the files concerned. */
	apply(result: PythonCheckResult, findings: WorkspaceFindings): void;
}

/** Prepares the Python checks of a workspace — `null` if it holds no code to check. */
export function prepareCodeChecks(items: WorkspaceItems): CodeCheckRequest | null {
	interface CodeDef {
		id: number;
		parameters: string;
		generate: string;
		parse_params: string;
		display_value: string;
		validate: string;
	}
	const defs: CodeDef[] = [];
	const defOwner: GeneratorItem[] = [];
	const defIndexByName = new Map<string, number>();
	for (const entry of items.generators) {
		const generator = entry.file;
		if (!generator) {
			// Broken TOML is already reported elsewhere.
			continue;
		}
		if (generator.name.trim() && !defIndexByName.has(generator.name.trim())) {
			defIndexByName.set(generator.name.trim(), defs.length);
		}
		defs.push({
			id: defs.length,
			parameters: generator.code.parameters,
			generate: generator.code.generate,
			parse_params: generator.code.parseParams,
			display_value: generator.code.displayValue,
			validate: generator.code.validate,
		});
		defOwner.push(entry);
	}
	// The write methods of the file generators, to be compiled only.
	const filegenOwner: FileGeneratorItem[] = items.fileGenerators.filter((entry) => entry.file?.code.write.trim());
	const filegens = filegenOwner.map((entry, id) => ({ id, write: entry.file?.code.write ?? '' }));
	if (defs.length === 0 && filegens.length === 0) {
		return null;
	}

	// Collect the columns whose custom generator provides a validate cell.
	interface ValidationCheck {
		id: number;
		def_id: number;
		params: Record<string, string>;
		table: TableItem;
		columnIndex: number;
		columnName: string;
	}
	const validationChecks: ValidationCheck[] = [];
	for (const entry of items.tables) {
		entry.table?.columns.forEach((column, columnIndex) => {
			const id = column.generator?.id ?? '';
			if (!isCustomGeneratorId(id)) {
				return;
			}
			const defIndex = defIndexByName.get(customGeneratorName(id).trim());
			if (defIndex === undefined || !defs[defIndex].validate.trim()) {
				return;
			}
			validationChecks.push({
				id: validationChecks.length,
				def_id: defIndex,
				params: column.generator?.params ?? {},
				table: entry,
				columnIndex,
				columnName: column.name,
			});
		});
	}

	const payloadJson = JSON.stringify({
		defs,
		checks: validationChecks.map(({ id, def_id, params }) => ({ id, def_id, params })),
		filegens,
	});

	const apply = (result: PythonCheckResult, findings: WorkspaceFindings): void => {
		for (const finding of result.filegenSyntax) {
			const target = filegenOwner[finding.id];
			if (!target) {
				continue;
			}
			const lines = target.text.split('\n');
			// Line of the `write = """` key; the body starts on the line below it.
			const keyLine = lines.findIndex((line) => /^\s*write\s*=/.test(line));
			addFindings(findings, target, [
				lineFinding(
					lines,
					keyLine >= 0 ? keyLine + Math.max(1, finding.line) : 0,
					l10n.t('Python syntax error in "{0}": {1}', 'write', finding.message),
					'filegen-python-syntax',
					true,
				),
			]);
		}

		for (const finding of result.syntax) {
			const target = defOwner[finding.id];
			if (!target) {
				continue;
			}
			const lines = target.text.split('\n');
			// Line of the `<cell> = """` key; the body starts on the line below
			// it (multi-line TOML string, see serializeGenerator).
			const keyLine = lines.findIndex((line) => new RegExp(`^\\s*${finding.cell}\\s*=`).test(line));
			addFindings(findings, target, [
				lineFinding(
					lines,
					keyLine >= 0 ? keyLine + Math.max(1, finding.line) : 0,
					l10n.t('Python syntax error in "{0}": {1}', finding.cell, finding.message),
					'gen-file-python-syntax',
					true,
				),
			]);
		}

		for (const validation of result.validations) {
			const target = validationChecks[validation.id];
			if (!target) {
				continue;
			}
			const lines = target.table.text.split('\n');
			const info = findColumnLineInfo(target.table.text)[target.columnIndex];
			const line = info ? info.nameLine ?? info.columnsLine : 0;
			const label = target.columnName.trim() || l10n.t('column {0}', target.columnIndex + 1);
			addFindings(
				findings,
				target.table,
				validation.messages.map((message) =>
					lineFinding(lines, line, l10n.t('Column "{0}": {1}', label, message), 'gen-custom-validate', true),
				),
			);
		}
	};

	return { payloadJson, apply };
}

/** The check script, handed to the interpreter inline (`-c`); it reads the payload from stdin. */
const CHECK_SCRIPT = [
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

/**
 * Runs the batched Python check; `result: null` on any failure (spawn, crash,
 * unparseable output).
 *
 * @param cwd Working directory of the process. Python puts it first on its
 * module search path for an inline script, so it must be a folder that holds
 * nothing but the runtime scripts (see inlineScriptCwd in project/python.ts) —
 * never the workspace.
 */
export function runCodeChecks(
	pythonPath: string,
	payloadJson: string,
	cwd: string,
): Promise<{ result: PythonCheckResult | null; spawnFailed: boolean }> {
	return new Promise((resolve) => {
		const child = spawn(pythonPath, ['-c', CHECK_SCRIPT], { env: pythonEnv(), cwd });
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
