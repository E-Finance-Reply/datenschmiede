import { formatMessage, TranslateArg } from '../l10n';
import { InterpreterProbe } from './python';
import { CliStrings } from './strings';

/**
 * What a command of the command line is given: where it runs, where it writes,
 * and the texts in the language of the call. Everything the process would
 * provide comes in through here, so a test can call a command as it is.
 */

/** The surroundings of a call. */
export interface CliEnvironment {
	/** Folder that holds `python/`, `l10n/` and `package.json`: the root of the installed extension. */
	extensionRoot: string;
	/** Folder relative paths of the call are meant from. */
	cwd: string;
	env: NodeJS.ProcessEnv;
	platform: NodeJS.Platform;
	/** Language of the system, e.g. `de-DE`; `--lang` and DATENSCHMIEDE_LANG come first. */
	locale: string;
	/** Writes one line to the standard output. */
	out: (line: string) => void;
	/** Writes one line to the standard error output. */
	err: (line: string) => void;
	/** Aborted when the call is interrupted (Ctrl+C). */
	signal?: AbortSignal;
}

/** What every command needs, prepared once per call. */
export interface CommandContext {
	environment: CliEnvironment;
	strings: CliStrings;
	/** Version of the extension the command line belongs to. */
	version: string;
}

/** How a call ended, as the exit code of the process. */
export const EXIT = {
	ok: 0,
	/** Python started, and generating failed. */
	failed: 1,
	/** The files have problems: a project that cannot run, findings of `validate`. */
	problems: 2,
	/** No usable interpreter, or packages are missing. */
	python: 3,
	notFound: 4,
	/** The call itself was wrong (EX_USAGE). */
	usage: 64,
	/** Interrupted by Ctrl+C (128 + SIGINT). */
	interrupted: 130,
} as const;

/** Fills the placeholders of a catalog text. */
export function text(template: string, ...args: TranslateArg[]): string {
	return formatMessage(template, args);
}

/** Says why no interpreter could be used. */
export function reportInterpreter(context: CommandContext, probe: InterpreterProbe & { ok: false }): void {
	const { strings, environment } = context;
	environment.err(
		probe.reason === 'too-old'
			? text(strings.pythonTooOld, probe.path, probe.version)
			: text(strings.pythonNotStarted, probe.path, probe.detail),
	);
}
