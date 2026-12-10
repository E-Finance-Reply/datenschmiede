/**
 * Generic, format-agnostic TOML building blocks — shared by the five `toml.ts`
 * modules (.td, .tdset, .tdproject, .tdgen, .filegen). Deliberately kept separate from
 * them so that a genuinely shared piece such as `ParseError` is not "hidden"
 * inside one of the file-format-specific modules.
 */

import { parse, TomlError } from 'smol-toml';

/**
 * Thrown when the text of a project file cannot be parsed (for example because
 * it was hand-edited into an invalid state) — TOML, and the CSV of a `.lkp`.
 *
 * Deliberately free of any vscode dependency so it stays easy to test;
 * translating and formatting the message via vscode.l10n is the job of the
 * caller (formatParseError in editorWebview.ts, src/diagnostics.ts).
 */
export class ParseError extends Error {
	/** 1-based line the error occurred on, if known. */
	public readonly line?: number;
	/** 1-based column the error occurred on, if known. */
	public readonly column?: number;
	/** The TOML parser's original, untranslated message. */
	public readonly rawMessage: string;

	constructor(rawMessage: string, position?: { line: number; column: number }) {
		super(rawMessage);
		this.rawMessage = rawMessage;
		this.line = position?.line;
		this.column = position?.column;
	}
}

/** Parses TOML text into its raw top-level table; a syntax error becomes a {@link ParseError} with its position. */
export function parseToml(text: string): Record<string, unknown> {
	try {
		return parse(text);
	} catch (err) {
		if (err instanceof TomlError) {
			throw new ParseError(err.message, { line: err.line, column: err.column });
		}
		throw new ParseError(err instanceof Error ? err.message : String(err));
	}
}

/** Coerces an unknown TOML value to a string, treating anything else as empty. */
export function toStr(value: unknown): string {
	return typeof value === 'string' ? value : '';
}

/** Reads a nested TOML table, treating anything else as empty. */
export function subTable(value: unknown): Record<string, unknown> {
	return (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
}

/**
 * Forces the multi-line TOML string form for code bodies (even for a single
 * line), so the file stays readable as raw text and a save round-trip does not
 * flip between the single-line and multi-line forms.
 */
export function ensureMultiline(code: string): string {
	const text = code ?? '';
	return text.includes('\n') ? text : `${text}\n`;
}

/** A string of decimal digits; the group holds them without leading zeros ("0500" -> "500", "000" -> "0"). */
const DIGITS_PATTERN = /^0*([1-9]\d*|0)$/;

/**
 * Formats a string of decimal digits as a TOML integer — or returns `null` if
 * there is none for it, so that the caller can write the value as a string.
 *
 * Leading zeros are dropped: TOML has no such integer (`0500` is a syntax
 * error that makes the whole file unreadable), and it is the same number.
 * Beyond Number.MAX_SAFE_INTEGER there is no integer for us either: the parser
 * refuses to read what it cannot represent losslessly. The digits are only
 * tested, never converted — nothing is rounded on the way into the file.
 */
export function tomlInteger(digits: string): string | null {
	const canonical = DIGITS_PATTERN.exec(digits)?.[1];
	// The parser's own limit (parseInt and Number.isSafeInteger in smol-toml).
	return canonical !== undefined && Number.isSafeInteger(Number(canonical)) ? canonical : null;
}

/** Formats a JS string as a TOML string (single-line or multi-line). */
export function tomlString(value: string): string {
	const text = value ?? '';
	if (!text.includes('\n')) {
		// Single-line "basic string": TOML's escape rules (\" \\ \n \t \r \b \f
		// \uXXXX) are exactly JSON's, so JSON.stringify is sufficient.
		return JSON.stringify(text);
	}

	// Multi-line "basic string", e.g. for descriptions containing line breaks.
	let body = text.replace(/\\/g, '\\\\');
	// An occurrence of """ inside the text would fake the end of the string ->
	// escape one quote to prevent that.
	body = body.replace(/"""/g, '""\\"');
	// If the text ends with a quote it would merge with the three closing
	// quotes -> escape it as well.
	if (body.endsWith('"')) {
		body = `${body.slice(0, -1)}\\"`;
	}
	// TOML strips the newline immediately following the opening """ while
	// parsing (which is convenient for readability here). It does NOT do so
	// before the closing """, so no extra newline may be inserted there —
	// otherwise the parsed value would differ after a save round-trip.
	return `"""\n${body}"""`;
}
