import { existsSync, promises as fs, statSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { decodeUtf8 } from '../encoding';
import { Project } from '../project/model';
import { Plan, buildPlan, planSetSummary, recordRangeText, scalePlan } from '../project/plan';
import { checkRequirementsFile } from '../project/requirementsCheck';
import { runRunnerProcess } from '../project/runnerProcess';
import { parseProjectText } from '../project/toml';
import { toGeneratorList } from '../workspace/items';
import { findWorkspaceRoot, readWorkspace } from '../workspace/source';
import { ParsedArgs, optionValue } from './args';
import { CommandContext, EXIT, reportInterpreter, text } from './context';
import { findInterpreter, interpreterCandidates } from './python';

/**
 * `run <project>`: what "Generate Test Data" does in the editor, from a
 * terminal or a pipeline — reads the workspace from disk, builds the same plan
 * (project/plan.ts) and hands it to the same runner (python/generate.py).
 */
export async function runCommand(args: ParsedArgs, context: CommandContext): Promise<number> {
	const { environment, strings } = context;
	const { out, err } = environment;

	if (args.positionals.length === 0) {
		err(strings.projectArgumentMissing);
		return EXIT.usage;
	}
	if (args.positionals.length > 1) {
		err(text(strings.tooManyArguments, args.positionals[1]));
		return EXIT.usage;
	}
	const projectFile = path.resolve(environment.cwd, args.positionals[0]);
	if (!projectFile.endsWith('.tdproject')) {
		err(text(strings.notAProject, projectFile));
		return EXIT.usage;
	}
	const scaleText = optionValue(args, 'scale');
	const scale = scaleText === undefined ? 1 : Number(scaleText);
	if (!Number.isFinite(scale) || scale <= 0) {
		err(text(strings.invalidScale, scaleText ?? ''));
		return EXIT.usage;
	}

	let project: Project;
	try {
		project = parseProjectText(decodeUtf8(await fs.readFile(projectFile)));
	} catch (error) {
		if (!existsSync(projectFile)) {
			err(text(strings.fileNotFound, projectFile));
			return EXIT.notFound;
		}
		err(text(strings.projectUnreadable, projectFile, error instanceof Error ? error.message : String(error)));
		return EXIT.problems;
	}
	if (project.tables.length === 0) {
		err(strings.noTables);
		return EXIT.problems;
	}

	const rootOption = optionValue(args, 'root');
	const root = rootOption
		? path.resolve(environment.cwd, rootOption)
		: findWorkspaceRoot(projectFile, [...project.tables, ...(project.sets ?? [])].map((file) => file.path));
	if (!existsSync(root) || !statSync(root).isDirectory()) {
		err(text(strings.folderNotFound, root));
		return EXIT.notFound;
	}

	// What the call sets replaces what the project says, and goes through the
	// same checks: a seed that is no number stops the run either way.
	project = {
		...project,
		seed: optionValue(args, 'seed') ?? project.seed,
		referenceDate: optionValue(args, 'date') ?? project.referenceDate,
	};
	const outputOption = optionValue(args, 'output');
	if (outputOption !== undefined) {
		// The project's own folder is meant from the project file; one named in
		// a call is meant from where the call was made.
		project.outputPath = path.resolve(environment.cwd, outputOption);
	}

	const items = await readWorkspace(root);
	const projectDir = path.dirname(projectFile);
	const built = buildPlan(projectDir, project, {
		tables: items.tables,
		generators: toGeneratorList(items.generators, items.fileGenerators),
		lookups: items.lookups,
		fileGenerators: items.fileGenerators,
		sets: items.sets,
	});
	if ('errors' in built) {
		err(strings.cannotGenerate);
		for (const message of built.errors) {
			err(`  - ${message}`);
		}
		return EXIT.problems;
	}
	const plan = scale === 1 ? built.plan : scalePlan(built.plan, scale);

	const planTarget = optionValue(args, 'emit-plan');
	if (planTarget !== undefined) {
		const json = JSON.stringify(plan, null, 2);
		if (planTarget === '-') {
			out(json);
		} else {
			const target = path.resolve(environment.cwd, planTarget);
			await fs.writeFile(target, `${json}\n`, 'utf8');
			out(text(strings.planWritten, target));
		}
		return EXIT.ok;
	}

	// Inline scripts start in the folder of the runtime scripts, never in the
	// workspace (see inlineScriptCwd in project/python.ts).
	const scriptCwd = path.join(environment.extensionRoot, 'python');
	const requested = optionValue(args, 'python') ?? environment.env.DATENSCHMIEDE_PYTHON;
	const python = await findInterpreter(interpreterCandidates(requested, project.python?.path, environment.platform), scriptCwd);
	if (!python.ok) {
		reportInterpreter(context, python);
		return EXIT.python;
	}
	const requirements = await checkRequirementsFile(python.path, projectDir, project, scriptCwd);
	if (requirements.kind === 'file-missing') {
		err(text(strings.requirementsFileMissing, requirements.file));
		return EXIT.notFound;
	}
	if (requirements.kind === 'missing') {
		err(text(strings.packagesMissing, requirements.packages.join(', ')));
		err(text(strings.installHint, `"${python.path}" -m pip install -r "${requirements.file}"`));
		return EXIT.python;
	}

	const json = args.options.has('json');
	if (!json) {
		out(text(strings.header, context.version, project.name.trim() || path.basename(projectFile)));
		out(text(strings.workspaceLine, root));
		out(text(strings.pythonLine, python.path, python.version));
		for (const table of plan.tables) {
			// A leading lookup list carries `records: 0` in the plan: the list
			// decides, and printing the zero would claim the table stays empty.
			if (table.driving_lookup) {
				out(text(strings.planPerLookupRow, table.label, table.driving_lookup));
			} else if (typeof table.records === 'number') {
				out(text(strings.planFixed, table.label, table.records));
			} else {
				out(text(strings.planPerParent, table.label, recordRangeText(table.records), table.driving_fk?.table ?? '?'));
			}
			// How many records a relationship is missing in this table, only the run can tell.
			for (const group of table.missing_records) {
				out(text(strings.planMissing, `${group.table}.${group.column}`));
			}
		}
		// What is combined from the tables once they are generated.
		for (const set of plan.sets ?? []) {
			out(`  ${planSetSummary(set)}`);
		}
	}
	if (args.options.has('check')) {
		out(text(strings.checkOk, plan.tables.length));
		return EXIT.ok;
	}
	return generate(plan, python.path, projectDir, json, context);
}

/** Runs the plan and reports what the runner says; returns the exit code of the call. */
async function generate(plan: Plan, pythonPath: string, projectDir: string, json: boolean, context: CommandContext): Promise<number> {
	const { environment, strings } = context;
	const { out, err } = environment;
	const planPath = path.join(os.tmpdir(), `datenschmiede-plan-${process.pid}-${Date.now()}.json`);
	await fs.writeFile(planPath, JSON.stringify(plan), 'utf8');

	const startedAt = Date.now();
	/** Set by the `done` event: without it the run has no result, however it ended. */
	let finished = false;
	let failure: 'packages' | 'error' | undefined;
	/** The table the lines of the run currently stand under (the last one that was started). */
	let started = '';
	/** The end of stderr that has no line break yet. */
	let stderrRest = '';
	try {
		const result = await runRunnerProcess({
			pythonPath,
			scriptPath: path.join(environment.extensionRoot, 'python', 'generate.py'),
			planPath,
			cwd: projectDir,
			signal: environment.signal,
			// Warnings of Python and of its packages, line by line as they come.
			onStderr: (chunk) => {
				const lines = (stderrRest + chunk).split('\n');
				stderrRest = lines.pop() ?? '';
				for (const line of lines) {
					err(line.replace(/\r$/, ''));
				}
			},
			onEvent: (event) => {
				if (event.event === 'done') {
					finished = true;
				} else if (event.event === 'error') {
					failure = event.code === 'missing-packages' ? 'packages' : 'error';
				}
				if (json) {
					out(JSON.stringify(event));
					return;
				}
				switch (event.event) {
					case 'start': {
						// A drawn seed is worth nothing unless it can be found again:
						// passed as --seed, it repeats exactly this run.
						out(text(event.seed_fixed ? strings.seedFixed : strings.seedDrawn, String(event.seed ?? '?')));
						out(text(plan.reference_date ? strings.referenceDateFixed : strings.referenceDateNow, String(event.reference_date ?? '?')));
						break;
					}
					case 'table_start': {
						const total = Number(event.total) || plan.tables.length + (plan.sets?.length ?? 0);
						started = String(event.table ?? '');
						out(text(strings.tableStart, Number(event.index) + 1, total, started));
						break;
					}
					case 'table_done': {
						const records = Number(event.records);
						const line = event.deferred
							? text(strings.tableDeferred, records)
							: event.file
								? text(strings.tableDone, records, String(event.file))
								: text(strings.tableNotWritten, records);
						// A table with foreign keys that are filled in afterwards is done
						// only after the tables it waits for — below another heading, so
						// the line names it.
						const table = String(event.table ?? '');
						out(table && table !== started ? line.replace(/^\s*/, (indent) => `${indent}${table}: `) : line);
						break;
					}
					case 'table_written': {
						out(text(strings.tableWritten, String(event.table ?? ''), Number(event.records), String(event.file ?? '')));
						break;
					}
					case 'log': {
						// ctx.log(...) from (custom) generators.
						out(`      » ${String(event.message ?? '')}`);
						break;
					}
					case 'done': {
						for (const extra of Array.isArray(event.extra_files) ? event.extra_files : []) {
							out(text(strings.extraFile, String(extra)));
						}
						const files = Array.isArray(event.files) ? event.files.length : 0;
						const folder = typeof event.output_dir === 'string' && event.output_dir ? event.output_dir : plan.project_dir;
						out(text(strings.done, files, folder, ((Date.now() - startedAt) / 1000).toFixed(1)));
						break;
					}
					case 'error': {
						if (event.code === 'missing-packages') {
							const packages: string[] = Array.isArray(event.packages) ? event.packages.map(String) : ['pandas', 'numpy'];
							err(text(strings.packagesMissing, packages.join(', ')));
							err(text(strings.installHint, `"${pythonPath}" -m pip install ${packages.join(' ')}`));
						} else {
							err(text(strings.failed, String(event.message ?? '')));
							if (typeof event.traceback === 'string' && event.traceback.trim()) {
								err(event.traceback.trimEnd());
							}
						}
						break;
					}
				}
			},
		});

		if (stderrRest) {
			err(stderrRest);
		}
		if (environment.signal?.aborted) {
			err(strings.interrupted);
			return EXIT.interrupted;
		}
		if (result.spawnError) {
			err(text(strings.pythonNotStarted, pythonPath, result.spawnError.message));
			return EXIT.python;
		}
		if (failure) {
			return failure === 'packages' ? EXIT.python : EXIT.failed;
		}
		if (!finished) {
			err(text(strings.failedWithoutResult, String(result.code)));
			return EXIT.failed;
		}
		return EXIT.ok;
	} finally {
		await fs.rm(planPath, { force: true }).catch(() => undefined);
	}
}
