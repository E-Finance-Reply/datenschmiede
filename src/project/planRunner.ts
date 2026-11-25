import * as vscode from 'vscode';
import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { StructureNode, Table, createDefaultParquetOptions, createDefaultSqlOptions } from '../table/model';
import type { Plan, PlanOutput, PlanStructureNode } from './run';
import { getOutputChannel, log, showErrorWithDetails } from '../outputChannel';
import { createStreamDecoder, encodeUtf8, pythonEnv } from '../encoding';
import { installWithPip } from './requirements';

/**
 * Shared building blocks for the two callers of the Python runner
 * (python/generate.py): the full generator run (project/run.ts) and the table
 * preview (table/preview.ts). Everything both do identically lives here —
 * writing the plan file, starting the process, reading the JSON-lines protocol,
 * handling `log`/`error` events, cleaning up — so it does not have to be
 * maintained twice.
 */

/** A table's output configuration in plan format (counterpart to Table.output, snake_case for Python). */
export function toPlanOutput(table: Table): PlanOutput {
	const { csv, xlsx, json, xml, fixed } = table.output;
	// A table handed over by a form that predates these two blocks has none.
	const sql = { ...createDefaultSqlOptions(), ...(table.output.sql ?? {}) };
	const parquet = { ...createDefaultParquetOptions(), ...(table.output.parquet ?? {}) };
	const decimalScale = (parquet.decimalScale ?? '').trim();
	return {
		file_name: table.output.fileName,
		format: table.output.format || 'csv',
		csv: {
			delimiter: csv.delimiter,
			quote_all: csv.quoteAll,
			decimal: csv.decimal,
			date_format: csv.dateFormat,
			datetime_format: csv.datetimeFormat,
			include_header: csv.includeHeader,
			encoding: csv.encoding,
			line_ending: csv.lineEnding || '',
			null_token: csv.nullToken ?? '',
			bool_true: csv.boolTrue || 'True',
			bool_false: csv.boolFalse || 'False',
		},
		xlsx: {
			sheet_name: xlsx.sheetName,
			start_cell: xlsx.startCell,
			include_header: xlsx.includeHeader,
			freeze_header: xlsx.freezeHeader,
			auto_filter: xlsx.autoFilter,
			auto_fit_columns: xlsx.autoFitColumns,
			date_format: xlsx.dateFormat,
			datetime_format: xlsx.datetimeFormat,
		},
		json: {
			root_name: json.rootName,
			indent: json.indent,
			json_lines: json.jsonLines,
			ascii_only: json.asciiOnly,
			date_format: json.dateFormat,
			datetime_format: json.datetimeFormat,
			encoding: json.encoding,
			omit_nulls: !!json.omitNulls,
			nodes: toPlanStructureNodes(json.nodes),
		},
		xml: {
			root_element: xml.rootElement,
			record_element: xml.recordElement,
			indent: xml.indent,
			declaration: xml.declaration,
			date_format: xml.dateFormat,
			datetime_format: xml.datetimeFormat,
			encoding: xml.encoding,
			null_handling: xml.nullHandling || 'empty',
			nodes: toPlanStructureNodes(xml.nodes),
		},
		fixed: {
			include_header: fixed.includeHeader,
			truncate: fixed.truncate,
			line_ending: fixed.lineEnding,
			date_format: fixed.dateFormat,
			datetime_format: fixed.datetimeFormat,
			decimal: fixed.decimal,
			encoding: fixed.encoding,
			fields: fixed.fields.map((field) => ({
				column: field.column.trim(),
				width: Math.max(0, Math.trunc(field.width)),
				align: field.align || 'left',
				pad: field.pad || ' ',
			})),
		},
		sql: {
			dialect: sql.dialect || 'ansi',
			table_name: sql.tableName,
			create_table: sql.createTable || 'none',
			constraints: sql.constraints,
			batch_size: Math.max(0, Math.trunc(sql.batchSize) || 0),
			transaction: sql.transaction,
			line_ending: sql.lineEnding || 'lf',
			encoding: sql.encoding || 'utf-8',
		},
		parquet: {
			compression: parquet.compression || 'snappy',
			timestamp_unit: parquet.timestampUnit || 'us',
			decimal_scale: /^\d+$/.test(decimalScale) ? Number(decimalScale) : null,
		},
	};
}

/** The JSON/XML target structure in plan format — nested, unlike the flat list on disk. */
function toPlanStructureNodes(nodes: StructureNode[]): PlanStructureNode[] {
	return nodes.map((node) => ({
		name: node.name.trim(),
		kind: node.kind,
		value_type: node.valueType || 'auto',
		source_kind: node.sourceKind || 'column',
		source: node.source,
		...(node.kind === 'children' ? { table: (node.table ?? '').trim(), via: (node.via ?? '').trim() } : {}),
		children: toPlanStructureNodes(node.children),
	}));
}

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
	// The runner keeps finished tables in a DuckDB file and removes it when it
	// ends — but not when it is killed, which is what cancelling a run does. So
	// the folder for it is created here and removed here, whatever happened to
	// the process. Without it the runner falls back to a folder of its own.
	const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'datenschmiede-')).catch(() => undefined);

	return new Promise<PlanProcessResult>((resolve) => {
		const child = spawn(options.pythonPath, [scriptPath, options.planUri.fsPath, ...(tempDir ? [tempDir] : [])], {
			cwd: options.cwd,
			env: pythonEnv(),
		});
		options.token?.onCancellationRequested(() => {
			if (options.onCancel) {
				options.onCancel();
			}
			child.kill();
		});

		let stdoutRest = '';
		let stderrText = '';
		let reportedError = false;

		const handleEvent = (line: string) => {
			const trimmed = line.trim();
			if (!trimmed) {
				return;
			}
			let event: Record<string, unknown>;
			try {
				event = JSON.parse(trimmed);
			} catch {
				return;
			}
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
				handleEvent(line);
			}
		});
		child.stderr.on('data', (chunk: Buffer) => {
			const text = decodeStderr(chunk);
			stderrText += text;
			// Python stderr (warnings, unexpected output) goes to the
			// "Datenschmiede" output channel in full.
			channel.append(text);
		});

		child.on('error', (err) => {
			reportedError = true;
			log(`ERROR: unable to start python: ${String(err.message)}`);
			void showErrorWithDetails(vscode.l10n.t('Unable to start Python: {0}', String(err.message)));
		});
		child.on('close', (code) => {
			handleEvent(stdoutRest);
			void vscode.workspace.fs.delete(options.planUri).then(undefined, () => undefined);
			if (tempDir) {
				// A few retries: on Windows the file of a process that was just
				// killed can stay locked for a moment.
				void fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
			}
			resolve({
				code,
				cancelled: options.token?.isCancellationRequested ?? false,
				reportedError,
				stderrText,
			});
		});
	});
}
