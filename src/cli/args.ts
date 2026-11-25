/**
 * The arguments of the command line, read without a library: a command,
 * positional arguments and `--options`, with or without a value.
 */

/** Whether an option stands alone (`--check`) or is followed by a value (`--seed 42`, `--seed=42`). */
export type OptionKind = 'flag' | 'value';

/** What a call consists of. */
export interface ParsedArgs {
	/** Arguments that are no option, in order. */
	positionals: string[];
	/** Options by name without the dashes; a flag has the value `true`. */
	options: Map<string, string | true>;
}

/** Why a call cannot be read; `option` is as it was written. */
export interface ArgsError {
	kind: 'unknown-option' | 'missing-value' | 'unexpected-value';
	option: string;
}

/** Short forms, as far as there are any. */
const ALIASES: Record<string, string> = { '-h': '--help', '-V': '--version' };

/**
 * Reads arguments against the options a command knows. An option given twice
 * counts once, with its last value; everything after `--` is positional.
 */
export function parseArgs(argv: string[], known: Record<string, OptionKind>): ParsedArgs | ArgsError {
	const positionals: string[] = [];
	const options = new Map<string, string | true>();
	for (let index = 0; index < argv.length; index += 1) {
		const argument = ALIASES[argv[index]] ?? argv[index];
		if (argument === '--') {
			positionals.push(...argv.slice(index + 1));
			break;
		}
		// A lone "-" is a value (the standard output), not an option.
		if (!argument.startsWith('-') || argument === '-') {
			positionals.push(argument);
			continue;
		}
		const equals = argument.indexOf('=');
		const written = equals < 0 ? argument : argument.slice(0, equals);
		const name = written.replace(/^--/, '');
		const kind = written.startsWith('--') ? known[name] : undefined;
		if (!kind) {
			return { kind: 'unknown-option', option: written };
		}
		if (kind === 'flag') {
			if (equals >= 0) {
				return { kind: 'unexpected-value', option: written };
			}
			options.set(name, true);
			continue;
		}
		if (equals >= 0) {
			options.set(name, argument.slice(equals + 1));
			continue;
		}
		const value = argv[index + 1];
		// "--seed --check" names no seed. A value may start with a dash only
		// when written as "--output=-x".
		if (value === undefined || (value.startsWith('-') && value !== '-')) {
			return { kind: 'missing-value', option: written };
		}
		options.set(name, value);
		index += 1;
	}
	return { positionals, options };
}

/** The value of a `value` option, or `undefined` if it was not given. */
export function optionValue(args: ParsedArgs, name: string): string | undefined {
	const value = args.options.get(name);
	return typeof value === 'string' ? value : undefined;
}
