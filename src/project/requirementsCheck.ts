import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import * as path from 'path';
import { Project } from './model';
import { createStreamDecoder, pythonEnv } from '../encoding';

/**
 * The check of a project's `requirements.txt` against an interpreter, without
 * VS Code: the editor offers to install what is missing (requirements.ts), the
 * command line names it and stops.
 */

/** Outcome of the pre-run check. */
export type RequirementsCheck =
	| { kind: 'ok' }
	/** The configured file does not exist (or cannot be read). */
	| { kind: 'file-missing'; file: string }
	/** Distributions the interpreter does not have. */
	| { kind: 'missing'; file: string; packages: string[] };

/** Absolute path of the configured requirements file, or `null` when none is set. */
function requirementsFile(projectDir: string, project: Project): string | null {
	const configured = project.requirements.trim();
	if (!configured) {
		return null;
	}
	return path.isAbsolute(configured) ? configured : path.resolve(projectDir, configured);
}

const CHECK_SCRIPT = [
	'import sys, re',
	'from importlib.metadata import distribution, PackageNotFoundError',
	'missing = []',
	'with open(sys.argv[1], encoding="utf-8") as handle:',
	'    for raw in handle:',
	'        line = raw.split("#", 1)[0].strip()',
	// Options (-r, --index-url, …), editable installs and direct URLs are
	// skipped: their name cannot be derived reliably, and a wrong guess
	// would report a package as missing that is perfectly there.
	'        if not line or line.startswith("-") or "://" in line:',
	'            continue',
	'        name = re.split(r"[<>=!~\\[;]", line, maxsplit=1)[0].strip()',
	'        if not name:',
	'            continue',
	'        try:',
	'            distribution(name)',
	'        except PackageNotFoundError:',
	'            missing.append(name)',
	'print("\\n".join(missing))',
].join('\n');

/**
 * Checks an interpreter against the project's requirements file.
 *
 * The check runs offline: the file's distribution names are looked up with
 * `importlib.metadata`, so it costs one short Python start and never touches
 * the network. Version specifiers are deliberately ignored — the point is to
 * catch "the package is not installed at all", which is what makes a generator
 * fail with ModuleNotFoundError.
 *
 * @param projectDir Folder of the project file: a relative path is meant from there.
 * @param scriptCwd Working directory of the inline script (see inlineScriptCwd in python.ts).
 */
export async function checkRequirementsFile(
	pythonPath: string,
	projectDir: string,
	project: Project,
	scriptCwd: string,
): Promise<RequirementsCheck> {
	const file = requirementsFile(projectDir, project);
	if (!file) {
		return { kind: 'ok' };
	}
	try {
		await fs.stat(file);
	} catch {
		return { kind: 'file-missing', file };
	}

	const missing = await new Promise<string[]>((resolve) => {
		const child = spawn(pythonPath, ['-c', CHECK_SCRIPT, file], { env: pythonEnv(), cwd: scriptCwd });
		const decode = createStreamDecoder();
		let stdout = '';
		child.stdout.on('data', (chunk: Buffer) => {
			stdout += decode(chunk);
		});
		// A failing check must not block the run — generation then reports the
		// real import error itself.
		child.on('error', () => resolve([]));
		child.on('close', () => resolve(stdout.split('\n').map((n) => n.trim()).filter((n) => n.length > 0)));
	});

	return missing.length > 0 ? { kind: 'missing', file, packages: missing } : { kind: 'ok' };
}
