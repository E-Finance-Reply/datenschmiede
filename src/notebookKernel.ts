import * as vscode from 'vscode';
import { ChildProcessWithoutNullStreams, spawn } from 'child_process';
import { resolveAnyInterpreter } from './project/python';
import { createStreamDecoder, pythonEnv } from './encoding';
import { log } from './outputChannel';

/** Key of the cell role inside the cell metadata (set by the notebook serializers). */
export const ROLE_KEY = 'datenschmiedeRole';

/** What distinguishes the kernels of the two notebook types. */
export interface NotebookKernelOptions {
	/** Id of the notebook controller, unique per notebook type. */
	controllerId: string;
	/** Notebook type the controller serves (see `contributes.notebooks` in package.json). */
	notebookType: string;
	/** How the run log names this kernel, e.g. "Generator notebook". */
	logName: string;
	/** Lookup lists handed to a starting kernel for `ctx.lookup(...)` — none when omitted. */
	lookups?: () => Promise<unknown[]>;
}

/** A running kernel process together with its outstanding replies. */
interface Kernel {
	child: ChildProcessWithoutNullStreams;
	pending: Map<number, (reply: KernelReply) => void>;
	nextId: number;
	buffer: string;
	/** Cells executed in this kernel so far — the counter behind the `[n]` badge next to a cell. */
	executions: number;
}

/** One reply line of the kernel protocol (see python/notebook_kernel.py). */
interface KernelReply {
	ok: boolean;
	outputs?: string[];
	error?: string;
	ename?: string;
	traceback?: string;
}

/**
 * Runs the cells of a notebook type in a **persistent Python process per
 * notebook** (python/notebook_kernel.py) and streams their output back:
 * variables, imports and functions survive between cell executions — full
 * Python as in a Jupyter kernel. The generator notebook (.tdgen) and the file
 * generator notebook (.filegen) each get a controller of their own, so the two
 * notebook types stay independent.
 */
export class NotebookKernelController implements vscode.Disposable {
	private readonly controller: vscode.NotebookController;
	/** One persistent kernel per open notebook (full Python state between cell executions). */
	private readonly kernels = new Map<string, Kernel>();
	private readonly closeSub: vscode.Disposable;

	constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly options: NotebookKernelOptions,
	) {
		this.controller = vscode.notebooks.createNotebookController(
			options.controllerId,
			options.notebookType,
			'Datenschmiede Python',
		);
		this.controller.supportedLanguages = ['python'];
		this.controller.supportsExecutionOrder = true;
		this.controller.description = vscode.l10n.t('Persistent Python process with the generator ctx');
		this.controller.executeHandler = (cells, notebook) => this.execute(cells, notebook);
		// Interrupting means restarting the kernel (like "Restart Kernel" in
		// Jupyter): this reliably terminates endlessly running cells too.
		this.controller.interruptHandler = (notebook) => this.restartKernel(notebook.uri.toString());

		this.closeSub = vscode.workspace.onDidCloseNotebookDocument((notebook) => {
			if (notebook.notebookType === options.notebookType) {
				this.killKernel(notebook.uri.toString());
			}
		});
	}

	public dispose(): void {
		for (const key of [...this.kernels.keys()]) {
			this.killKernel(key);
		}
		this.controller.dispose();
		this.closeSub.dispose();
	}

	/** Terminates the kernel of one notebook, if it is running. */
	private killKernel(key: string): void {
		const kernel = this.kernels.get(key);
		if (kernel) {
			kernel.child.kill();
			this.kernels.delete(key);
		}
	}

	/** Interrupt = restart the kernel; the next execution starts a fresh process. */
	private restartKernel(key: string): void {
		this.killKernel(key);
		log(`${this.options.logName} kernel restarted.`);
	}

	/** Returns the notebook's kernel, starting one if none is running; `null` without a usable interpreter. */
	private async getKernel(key: string): Promise<Kernel | null> {
		const existing = this.kernels.get(key);
		if (existing && existing.child.exitCode === null) {
			return existing;
		}
		this.kernels.delete(key);

		const interpreter = await resolveAnyInterpreter();
		if (!interpreter) {
			return null;
		}
		const scriptPath = vscode.Uri.joinPath(this.context.extensionUri, 'python', 'notebook_kernel.py').fsPath;
		const child = spawn(interpreter.path, [scriptPath], { env: pythonEnv() });
		const kernel: Kernel = { child, pending: new Map(), nextId: 1, buffer: '', executions: 0 };
		const decodeStdout = createStreamDecoder();

		child.stdout.on('data', (chunk: Buffer) => {
			kernel.buffer += decodeStdout(chunk);
			const lines = kernel.buffer.split('\n');
			kernel.buffer = lines.pop() ?? '';
			for (const line of lines) {
				if (!line.trim()) {
					continue;
				}
				try {
					const reply = JSON.parse(line);
					const resolve = kernel.pending.get(reply.id);
					if (resolve) {
						kernel.pending.delete(reply.id);
						resolve(reply);
					}
				} catch {
					// Not a protocol line (e.g. a print to stdout outside the
					// redirection) -> ignore it.
				}
			}
		});
		child.on('close', () => {
			// Answer every pending execution as aborted.
			for (const resolve of kernel.pending.values()) {
				resolve({ ok: false, ename: 'KernelDied', error: vscode.l10n.t('The Python kernel exited.') });
			}
			kernel.pending.clear();
		});

		const lookups = this.options.lookups ? await this.options.lookups() : [];
		child.stdin.write(`${JSON.stringify({ type: 'init', lookups })}\n`);

		this.kernels.set(key, kernel);
		log(`${this.options.logName} kernel started — ${interpreter.path}`);
		return kernel;
	}

	/** Executes the selected cells one after another in the notebook's kernel. */
	private async execute(cells: vscode.NotebookCell[], notebook: vscode.NotebookDocument): Promise<void> {
		for (const cell of cells) {
			const execution = this.controller.createNotebookCellExecution(cell);
			execution.start(Date.now());
			void execution.clearOutput();

			const kernel = await this.getKernel(notebook.uri.toString());
			if (!kernel) {
				void execution.appendOutput(
					new vscode.NotebookCellOutput([
						vscode.NotebookCellOutputItem.error({
							name: 'NoInterpreter',
							message: vscode.l10n.t('No Python 3.10+ interpreter available. Install one, then try again.'),
						}),
					]),
				);
				execution.end(false, Date.now());
				continue;
			}

			// Counted per kernel, as in Jupyter: the badge next to the cell says
			// in which order the cells ran, and a restarted kernel starts at 1
			// again (its Python state is gone with it).
			execution.executionOrder = ++kernel.executions;

			const role = (cell.metadata?.[ROLE_KEY] as string | undefined) ?? 'extra';
			const reply = await new Promise<KernelReply>((resolve) => {
				const id = kernel.nextId++;
				kernel.pending.set(id, resolve);
				kernel.child.stdin.write(`${JSON.stringify({ type: 'exec', id, role, code: cell.document.getText() })}\n`);
			});

			if (reply.ok) {
				const text = (reply.outputs ?? []).join('\n');
				if (text.trim()) {
					void execution.appendOutput(
						new vscode.NotebookCellOutput([vscode.NotebookCellOutputItem.text(text, 'text/plain')]),
					);
				}
				execution.end(true, Date.now());
			} else {
				const error = new Error(reply.error ?? 'error');
				error.name = reply.ename ?? 'Error';
				error.stack = reply.traceback;
				void execution.appendOutput(new vscode.NotebookCellOutput([vscode.NotebookCellOutputItem.error(error)]));
				execution.end(false, Date.now());
			}
		}
	}
}
