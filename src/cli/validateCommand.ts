import { existsSync, statSync } from 'fs';
import * as path from 'path';
import { prepareCodeChecks, runCodeChecks } from '../workspace/codeChecks';
import { WorkspaceItem } from '../workspace/items';
import { readWorkspace } from '../workspace/source';
import { validateWorkspace } from '../workspace/validate';
import { ParsedArgs, optionValue } from './args';
import { CommandContext, EXIT, reportInterpreter, text } from './context';
import { probeInterpreter } from './python';

/** One finding as `validate --json` prints it; line and column count from 1. */
interface ReportedFinding {
	file: string;
	line: number;
	column: number;
	severity: 'error' | 'warning';
	code: string;
	message: string;
}

/**
 * `validate [folder]`: the Problems view for a terminal or a pipeline — every
 * file below the folder, checked by the very rules the editor applies
 * (workspace/validate.ts). The checks that run Python are only made when an
 * interpreter is named: the editor has one, a pipeline may not.
 */
export async function validateCommand(args: ParsedArgs, context: CommandContext): Promise<number> {
	const { environment, strings } = context;
	const { out, err } = environment;

	if (args.positionals.length > 1) {
		err(text(strings.tooManyArguments, args.positionals[1]));
		return EXIT.usage;
	}
	const root = path.resolve(environment.cwd, args.positionals[0] ?? '.');
	if (!existsSync(root) || !statSync(root).isDirectory()) {
		err(text(strings.folderNotFound, root));
		return EXIT.notFound;
	}

	const items = await readWorkspace(root);
	const files: WorkspaceItem[] = [...items.tables, ...items.generators, ...items.fileGenerators, ...items.lookups, ...items.chains, ...items.projects];
	if (files.length === 0) {
		// A folder without a single file is a wrong folder rather than a clean one.
		err(text(strings.validateNothing, root));
		return EXIT.notFound;
	}
	const findings = validateWorkspace(items);

	const pythonPath = optionValue(args, 'python');
	if (pythonPath !== undefined) {
		const scriptCwd = path.join(environment.extensionRoot, 'python');
		const python = await probeInterpreter(pythonPath, scriptCwd);
		if (!python.ok) {
			reportInterpreter(context, python);
			return EXIT.python;
		}
		const codeChecks = prepareCodeChecks(items);
		if (codeChecks) {
			const { result } = await runCodeChecks(python.path, codeChecks.payloadJson, scriptCwd);
			if (!result) {
				err(text(strings.codeChecksFailed, python.path));
				return EXIT.python;
			}
			codeChecks.apply(result, findings);
		}
	}

	const reported: ReportedFinding[] = files
		.sort((a, b) => (a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0))
		.flatMap((file) =>
			[...(findings.get(file) ?? [])]
				.sort((a, b) => a.line - b.line)
				.map((finding) => ({
					file: file.relativePath,
					line: finding.line + 1,
					column: finding.column + 1,
					severity: finding.warning ? ('warning' as const) : ('error' as const),
					code: finding.code,
					message: finding.message,
				})),
		);
	const errors = reported.filter((finding) => finding.severity === 'error').length;
	const warnings = reported.length - errors;

	if (args.options.has('json')) {
		out(JSON.stringify({ root, files: files.length, errors, warnings, findings: reported }, null, 2));
	} else {
		for (const finding of reported) {
			const severity = finding.severity === 'error' ? strings.error : strings.warning;
			// A syntax error brings an excerpt of the file along; the place is
			// named already, so its first line says it all.
			out(`${finding.file}:${finding.line}:${finding.column}: ${severity} [${finding.code}] ${finding.message.split('\n')[0]}`);
		}
		out(reported.length === 0 ? text(strings.validateClean, files.length) : text(strings.validateSummary, files.length, errors, warnings));
	}
	return errors > 0 || (warnings > 0 && args.options.has('strict')) ? EXIT.problems : EXIT.ok;
}
