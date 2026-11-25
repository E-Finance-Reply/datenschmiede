/**
 * A table from the header of a delimited data file: one column per header
 * cell, typed by a look at the first rows. Nothing of those rows is kept — the
 * draft holds names and types, never a value — and no Python runs; for ranges,
 * value lists and relationships between files there is the profile (see
 * import/profile/).
 *
 * Free of any vscode dependency.
 */

import { OutputConfig, createDefaultOutput } from '../table/model';
import { TextEncoding, decodeBytes, detectDelimiter, parseDelimited, uniqueHeaderNames } from './delimited';
import { DraftColumn, DraftTable } from './model';
import { applyNameSuggestion } from './suggest';

/** How much of a file is read for its header and the type guess. */
export const HEADER_READ_BYTES = 256 * 1024;
/** Rows the type of a column is guessed from. */
const TYPE_SAMPLE_ROWS = 200;

/** Texts that stand for "no value" in exported data. */
const NULL_TOKENS = new Set(['', 'NULL', 'null', '\\N', 'NA', 'N/A', '#N/A', 'NaN']);

const BOOLEAN_WORDS = new Set(['true', 'false', 'yes', 'no', 'ja', 'nein', 'wahr', 'falsch', 'y', 'n', 'j']);

/** What the values of a column look like, beyond their type. */
export interface ValueGuess {
	type: string;
	/** Decimal mark of a float or decimal column. */
	decimal?: '.' | ',';
	/** strftime pattern of a date or timestamp column. */
	dateFormat?: string;
}

const DATE_FORMATS: [pattern: RegExp, format: string][] = [
	[/^\d{4}-\d{2}-\d{2}$/, '%Y-%m-%d'],
	[/^\d{2}\.\d{2}\.\d{4}$/, '%d.%m.%Y'],
	[/^\d{2}\/\d{2}\/\d{4}$/, '%m/%d/%Y'],
];

const DATETIME_FORMATS: [pattern: RegExp, format: string][] = [
	[/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/, '%Y-%m-%d %H:%M:%S'],
	[/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}$/, '%Y-%m-%d %H:%M'],
	[/^\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}:\d{2}$/, '%d.%m.%Y %H:%M:%S'],
	[/^\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}$/, '%d.%m.%Y %H:%M'],
];

/**
 * Guesses the type of a column from some of its values. Every value has to
 * fit: one that does not makes the column a string, which holds anything.
 * Values that stand for "empty" say nothing and are skipped; a column with no
 * other value is a string.
 */
export function guessType(values: string[]): ValueGuess {
	const present = values.map((value) => value.trim()).filter((value) => !NULL_TOKENS.has(value));
	if (present.length === 0) {
		return { type: 'string' };
	}
	const all = (pattern: RegExp) => present.every((value) => pattern.test(value));

	if (present.every((value) => BOOLEAN_WORDS.has(value.toLowerCase()))) {
		return { type: 'boolean' };
	}
	// A leading zero makes a number a code ("00123", a postcode): as a number it would lose it.
	if (all(/^[+-]?(0|[1-9]\d*)$/)) {
		return { type: 'integer' };
	}
	for (const decimal of ['.', ','] as const) {
		const mark = decimal === '.' ? '\\.' : ',';
		if (all(new RegExp(`^[+-]?(0|[1-9]\\d*)(${mark}\\d+)?$`)) && present.some((value) => value.includes(decimal))) {
			// Money has the same few decimals in every row; a measurement does not.
			const decimals = new Set(present.map((value) => (value.split(decimal)[1] ?? '').length));
			return { type: decimals.size === 1 && [...decimals][0] <= 4 ? 'decimal' : 'float', decimal };
		}
	}
	for (const [pattern, format] of DATE_FORMATS) {
		if (all(pattern)) {
			return { type: 'date', dateFormat: format };
		}
	}
	for (const [pattern, format] of DATETIME_FORMATS) {
		if (all(pattern)) {
			return { type: 'datetime', dateFormat: format };
		}
	}
	if (all(/^\d{2}:\d{2}(:\d{2})?$/)) {
		return { type: 'time' };
	}
	if (all(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)) {
		return { type: 'uuid' };
	}
	if (all(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)) {
		return { type: 'email' };
	}
	return { type: present.some((value) => value.length > 255 || value.includes('\n')) ? 'text' : 'string' };
}

/** What a delimited file says about itself. */
export interface CsvShape {
	encoding: TextEncoding;
	delimiter: string;
	/** Column names as a table can have them (see uniqueHeaderNames). */
	names: string[];
	/** Header cells as written. */
	header: string[];
	guesses: ValueGuess[];
	/** Values in the file are quoted — read off the header line. */
	quoted: boolean;
}

/**
 * Reads the shape of a delimited file from its first bytes. `complete` says
 * whether those bytes are the whole file: if not, the last line is cut off
 * somewhere and is left out.
 */
export function readCsvShape(bytes: Uint8Array, complete: boolean): CsvShape | null {
	const { text, encoding } = decodeBytes(bytes);
	const delimiter = detectDelimiter(text);
	const records = parseDelimited(text, delimiter, TYPE_SAMPLE_ROWS + 2);
	if (!complete && records.length > 1) {
		records.pop();
	}
	const header = records[0];
	if (!header || header.every((cell) => cell.trim() === '')) {
		return null;
	}
	const rows = records.slice(1, TYPE_SAMPLE_ROWS + 1);
	return {
		encoding,
		delimiter,
		header,
		names: uniqueHeaderNames(header),
		guesses: header.map((_cell, index) => guessType(rows.map((row) => row[index] ?? ''))),
		quoted: text.trimStart().startsWith('"'),
	};
}

/**
 * Output settings that make the generated file look like the one the table
 * was read from: its delimiter, encoding, decimal mark and date formats.
 */
function outputLike(shape: CsvShape): OutputConfig {
	const output = createDefaultOutput();
	output.csv.delimiter = shape.delimiter;
	output.csv.quoteAll = shape.quoted;
	output.csv.encoding = shape.encoding === 'utf-16le' ? 'utf-16' : shape.encoding;
	if (shape.guesses.some((guess) => guess.decimal === ',')) {
		output.csv.decimal = ',';
	}
	const date = shape.guesses.find((guess) => guess.type === 'date')?.dateFormat;
	if (date) {
		output.csv.dateFormat = date;
	}
	const datetime = shape.guesses.find((guess) => guess.type === 'datetime')?.dateFormat;
	if (datetime) {
		output.csv.datetimeFormat = datetime;
	}
	return output;
}

/**
 * The draft table of a delimited file: named after the file, one column per
 * header cell. `null` for a file without a usable first line.
 */
export function csvHeaderToDraftTable(fileName: string, bytes: Uint8Array, complete: boolean): DraftTable | null {
	const shape = readCsvShape(bytes, complete);
	if (!shape) {
		return null;
	}
	const columns = shape.names.map((name, index): DraftColumn => {
		const sourceName = shape.header[index].trim();
		return applyNameSuggestion({
			include: true,
			name,
			sourceName: sourceName === name ? '' : sourceName,
			type: shape.guesses[index].type,
			sourceType: '',
			pk: false,
			fk: null,
			nullPercent: '',
			unique: false,
			description: '',
			notes: [],
		});
	});
	return {
		include: true,
		overwrite: false,
		schema: '',
		name: fileName.replace(/\.[^.]+$/, ''),
		description: '',
		sourceName: fileName,
		columns,
		records: '',
		recordsPerParent: '',
		output: outputLike(shape),
		notes: [],
	};
}
