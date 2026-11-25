import { readFileSync } from 'fs';
import * as path from 'path';
import { bundleTranslator, formatMessage, useTranslator } from '../l10n';
import { OptionKind, parseArgs } from './args';
import { CliEnvironment, CommandContext, EXIT, text } from './context';
import { runCommand } from './runCommand';
import { getCliStrings } from './strings';
import { validateCommand } from './validateCommand';

/**
 * The command line of the extension: `run` generates a project and `validate`
 * checks a folder, both without VS Code — for a terminal, a script or a
 * pipeline. It ships inside the extension (`dist/cli.js`) and uses its runtime
 * scripts (`python/`) and its translations (`l10n/`).
 */

const GENERAL: Record<string, OptionKind> = { help: 'flag', version: 'flag', lang: 'value' };

/** The commands and the options each of them knows. */
const COMMANDS: Record<string, { options: Record<string, OptionKind>; run: typeof runCommand }> = {
	run: {
		options: {
			...GENERAL,
			root: 'value',
			python: 'value',
			seed: 'value',
			date: 'value',
			output: 'value',
			scale: 'value',
			check: 'flag',
			'emit-plan': 'value',
			json: 'flag',
		},
		run: runCommand,
	},
	validate: {
		options: { ...GENERAL, python: 'value', strict: 'flag', json: 'flag' },
		run: validateCommand,
	},
};

/**
 * The language of a call: `--lang`, then DATENSCHMIEDE_LANG, then the system's.
 * Read before anything else, so even "unknown option" comes in that language.
 */
function languageOf(argv: string[], environment: CliEnvironment): string {
	const index = argv.findIndex((argument) => argument === '--lang' || argument.startsWith('--lang='));
	const written = index < 0 ? undefined : argv[index].includes('=') ? argv[index].slice('--lang='.length) : argv[index + 1];
	return written || environment.env.DATENSCHMIEDE_LANG || environment.locale;
}

/** Version of the extension, from its manifest; empty if that cannot be read. */
function versionOf(extensionRoot: string): string {
	try {
		const manifest: unknown = JSON.parse(readFileSync(path.join(extensionRoot, 'package.json'), 'utf8'));
		const version = (manifest as { version?: unknown }).version;
		return typeof version === 'string' ? version : '';
	} catch {
		return '';
	}
}

/**
 * Makes the messages of the checks come in the language of the call: German
 * from the bundle the editor uses, anything else as written in the code.
 */
function useLanguage(language: string, extensionRoot: string): void {
	if (language.toLowerCase().split(/[-_]/)[0] === 'de') {
		try {
			const bundle: unknown = JSON.parse(readFileSync(path.join(extensionRoot, 'l10n', 'bundle.l10n.de.json'), 'utf8'));
			if (bundle && typeof bundle === 'object') {
				useTranslator(bundleTranslator(bundle as Record<string, unknown>));
				return;
			}
		} catch {
			// Without the bundle the messages of the checks stay English.
		}
	}
	useTranslator((message, ...args) => formatMessage(message, args));
}

/**
 * Runs one call of the command line.
 *
 * @param argv The arguments after the script name.
 * @returns The exit code of the process (see EXIT).
 */
export async function runCli(argv: string[], environment: CliEnvironment): Promise<number> {
	const language = languageOf(argv, environment);
	const strings = getCliStrings(language);
	useLanguage(language, environment.extensionRoot);
	const context: CommandContext = { environment, strings, version: versionOf(environment.extensionRoot) };
	const { out, err } = environment;

	const name = argv[0];
	const command = name !== undefined ? COMMANDS[name] : undefined;
	if (!command) {
		// No command: the call asks about the tool itself, or is wrong.
		const args = parseArgs(argv, GENERAL);
		if (!('kind' in args) && args.options.has('version')) {
			out(context.version);
			return EXIT.ok;
		}
		if (name === 'help' || (!('kind' in args) && args.options.has('help'))) {
			out(text(strings.usage, context.version));
			return EXIT.ok;
		}
		if (name !== undefined && !name.startsWith('-')) {
			err(text(strings.unknownCommand, name));
		} else if ('kind' in args) {
			err(text(strings.unknownOption, args.option));
		}
		err(name === undefined ? text(strings.usage, context.version) : strings.seeHelp);
		return EXIT.usage;
	}

	const args = parseArgs(argv.slice(1), command.options);
	if ('kind' in args) {
		const message = { 'unknown-option': strings.unknownOption, 'missing-value': strings.missingValue, 'unexpected-value': strings.unexpectedValue };
		err(text(message[args.kind], args.option));
		err(strings.seeHelp);
		return EXIT.usage;
	}
	if (args.options.has('help')) {
		out(text(strings.usage, context.version));
		return EXIT.ok;
	}
	if (args.options.has('version')) {
		out(context.version);
		return EXIT.ok;
	}
	return command.run(args, context);
}
