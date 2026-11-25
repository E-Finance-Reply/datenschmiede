import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createStreamDecoder, pythonEnv } from '../encoding';

/**
 * One process of a script of python/ (the generator unless said otherwise),
 * started with a plan file and read as the JSON-lines protocol it speaks on
 * stdout. Without VS Code: the editor wraps it with its notifications and its
 * output channel (planRunner.ts), the command line with its terminal output
 * (src/cli).
 */

/** Everything one runner process needs. */
export interface RunnerProcessOptions {
	/** Interpreter used to start the script. */
	pythonPath: string;
	/** Absolute path of the script: the plan file is its first argument. */
	scriptPath: string;
	/** The plan (or request) as a JSON file. */
	planPath: string;
	/** Working directory of the runner (folder of the project/table file). */
	cwd: string;
	/** Every JSON line of stdout, parsed; lines that are no JSON object are skipped. */
	onEvent: (event: Record<string, unknown>) => void;
	/** Everything the process writes to stderr (warnings, unexpected output), as it arrives. */
	onStderr?: (text: string) => void;
	/** Aborting kills the process (cancelling a run). */
	signal?: AbortSignal;
}

/** Outcome of one runner process. */
export interface RunnerProcessResult {
	/** Exit code, `null` if the process was killed or never started. */
	code: number | null;
	/** Complete stderr of the process. */
	stderrText: string;
	/** Set if the interpreter could not be started at all. */
	spawnError?: Error;
}

/**
 * Starts the script and resolves once the process has ended, whatever way.
 *
 * The runner keeps finished tables in a DuckDB file and removes it when it
 * ends — but not when it is killed, which is what cancelling a run does. So the
 * folder for it is created here and removed here, whatever happened to the
 * process. Without it the runner falls back to a folder of its own.
 */
export async function runRunnerProcess(options: RunnerProcessOptions): Promise<RunnerProcessResult> {
	const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'datenschmiede-')).catch(() => undefined);

	return new Promise<RunnerProcessResult>((resolve) => {
		const child = spawn(options.pythonPath, [options.scriptPath, options.planPath, ...(tempDir ? [tempDir] : [])], {
			cwd: options.cwd,
			env: pythonEnv(),
		});
		const kill = () => child.kill();
		if (options.signal?.aborted) {
			kill();
		} else {
			options.signal?.addEventListener('abort', kill, { once: true });
		}

		let stdoutRest = '';
		let stderrText = '';
		let spawnError: Error | undefined;

		const handleLine = (line: string) => {
			const trimmed = line.trim();
			if (!trimmed) {
				return;
			}
			let event: unknown;
			try {
				event = JSON.parse(trimmed);
			} catch {
				return;
			}
			if (event && typeof event === 'object' && !Array.isArray(event)) {
				options.onEvent(event as Record<string, unknown>);
			}
		};

		// One decoder per stream, so that a multi-byte character split across two
		// chunks survives (see createStreamDecoder).
		const decodeStdout = createStreamDecoder();
		const decodeStderr = createStreamDecoder();

		child.stdout.on('data', (chunk: Buffer) => {
			stdoutRest += decodeStdout(chunk);
			const lines = stdoutRest.split('\n');
			stdoutRest = lines.pop() ?? '';
			for (const line of lines) {
				handleLine(line);
			}
		});
		child.stderr.on('data', (chunk: Buffer) => {
			const text = decodeStderr(chunk);
			stderrText += text;
			options.onStderr?.(text);
		});

		child.on('error', (err) => {
			spawnError = err;
		});
		child.on('close', (code) => {
			handleLine(stdoutRest);
			options.signal?.removeEventListener('abort', kill);
			if (tempDir) {
				// A few retries: on Windows the file of a process that was just
				// killed can stay locked for a moment.
				void fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
			}
			resolve({ code, stderrText, spawnError });
		});
	});
}
