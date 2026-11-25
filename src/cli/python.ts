import { spawn } from 'child_process';
import { existsSync, statSync } from 'fs';
import * as path from 'path';
import { createStreamDecoder, pythonEnv } from '../encoding';

/**
 * The Python interpreter of the command line. The editor asks the Python
 * extension (project/python.ts); here there is none, so the interpreter is
 * named — by an option, by the environment, by the project — or found on the
 * search path.
 */

/** Minimum version, as in the editor. */
const MIN_PYTHON = { major: 3, minor: 10 };

/** What a start of an interpreter told about it. */
export type InterpreterProbe =
	| { ok: true; path: string; version: string }
	| { ok: false; path: string; reason: 'not-started'; detail: string }
	| { ok: false; path: string; reason: 'too-old'; version: string };

/**
 * The interpreter a project links to, as something that can be started: the
 * link holds the path of an interpreter or of an environment folder (see
 * PythonLink), and on another machine it may point nowhere at all.
 */
export function linkedInterpreter(linkPath: string, platform: NodeJS.Platform): string | undefined {
	if (!linkPath.trim() || !existsSync(linkPath)) {
		return undefined;
	}
	if (!statSync(linkPath).isDirectory()) {
		return linkPath;
	}
	const inside = platform === 'win32' ? [path.join('Scripts', 'python.exe'), 'python.exe'] : [path.join('bin', 'python')];
	return inside.map((relative) => path.join(linkPath, relative)).find((candidate) => existsSync(candidate));
}

/**
 * The interpreters to try, in order: the one asked for and nothing else, or
 * the one of the project followed by what the search path offers.
 */
export function interpreterCandidates(
	requested: string | undefined,
	linkPath: string | undefined,
	platform: NodeJS.Platform,
): string[] {
	if (requested?.trim()) {
		return [requested.trim()];
	}
	const linked = linkPath ? linkedInterpreter(linkPath, platform) : undefined;
	// On Windows "python3" is usually the stub that opens the store.
	const onPath = platform === 'win32' ? ['python'] : ['python3', 'python'];
	return [...(linked ? [linked] : []), ...onPath];
}

/** Starts an interpreter once to learn whether it runs and how old it is. */
export function probeInterpreter(pythonPath: string, scriptCwd: string): Promise<InterpreterProbe> {
	return new Promise((resolve) => {
		const child = spawn(pythonPath, ['-c', 'import sys; print("%d.%d.%d" % sys.version_info[:3])'], {
			env: pythonEnv(),
			cwd: scriptCwd,
		});
		const decode = createStreamDecoder();
		let stdout = '';
		let failure = '';
		child.stdout.on('data', (chunk: Buffer) => {
			stdout += decode(chunk);
		});
		child.on('error', (err) => {
			failure = err.message;
		});
		child.on('close', (code) => {
			const match = /^(\d+)\.(\d+)\.(\d+)/.exec(stdout.trim());
			if (!match) {
				resolve({ ok: false, path: pythonPath, reason: 'not-started', detail: failure || `exit code ${String(code)}` });
				return;
			}
			const [major, minor] = [Number(match[1]), Number(match[2])];
			const recent = major > MIN_PYTHON.major || (major === MIN_PYTHON.major && minor >= MIN_PYTHON.minor);
			resolve(recent ? { ok: true, path: pythonPath, version: match[0] } : { ok: false, path: pythonPath, reason: 'too-old', version: match[0] });
		});
	});
}

/**
 * The first candidate that runs and is recent enough — or, if none is, what
 * was wrong with the first one: that is the interpreter the caller meant.
 */
export async function findInterpreter(candidates: string[], scriptCwd: string): Promise<InterpreterProbe> {
	let first: InterpreterProbe | undefined;
	for (const candidate of candidates) {
		const probe = await probeInterpreter(candidate, scriptCwd);
		if (probe.ok) {
			return probe;
		}
		first ??= probe;
	}
	return first ?? { ok: false, path: '', reason: 'not-started', detail: 'no interpreter named' };
}
