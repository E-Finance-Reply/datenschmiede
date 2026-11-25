/**
 * Reading delimited text someone else wrote: an exported query result, a data
 * file whose header becomes a table, rows pasted from a spreadsheet.
 *
 * Unlike the reader of the extension's own `.lkp` format (lookup/csv.ts), this
 * one never refuses a file. A stray quote in the middle of a value, a quoted
 * value followed by more text, a missing closing quote at the end: each is read
 * the way spreadsheet programs read it, because the alternative — an error —
 * would only tell the user that their export is not the CSV of the textbook.
 *
 * Free of any vscode dependency.
 */

/** Delimiters looked for, in the order that decides a tie. */
const DELIMITERS = [';', ',', '\t', '|'] as const;

/** How text was decoded from bytes (see decodeBytes). */
export type TextEncoding = 'utf-8' | 'utf-8-sig' | 'utf-16le' | 'cp1252';

/**
 * Decodes the bytes of a text file of unknown encoding: by its byte order mark
 * if it has one, as UTF-8 if it is valid UTF-8, and otherwise as Windows-1252 —
 * which is what a file with umlauts is that is not UTF-8, as far as this
 * extension's users are concerned. The mark itself is not part of the text.
 */
export function decodeBytes(bytes: Uint8Array): { text: string; encoding: TextEncoding } {
	if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
		return { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'utf-8-sig' };
	}
	if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
		return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'utf-16le' };
	}
	try {
		return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'utf-8' };
	} catch {
		return { text: new TextDecoder('windows-1252').decode(bytes), encoding: 'cp1252' };
	}
}

/**
 * Counts, per candidate delimiter, how often it occurs outside quotes in each
 * of the first lines, and picks the one that occurs in every line the same
 * number of times; among several, the one with the most columns. Without a
 * consistent candidate the most frequent one wins, and without any occurrence
 * at all (a single column) the comma.
 */
export function detectDelimiter(text: string): string {
	const lines = sampleLines(text, 20);
	if (lines.length === 0) {
		return ',';
	}
	let best: { delimiter: string; consistent: boolean; count: number } | undefined;
	for (const delimiter of DELIMITERS) {
		const counts = lines.map((line) => countOutsideQuotes(line, delimiter));
		const first = counts[0];
		const consistent = first > 0 && counts.every((count) => count === first);
		const total = counts.reduce((sum, count) => sum + count, 0);
		if (total === 0) {
			continue;
		}
		const count = consistent ? first : total / counts.length;
		if (!best || (consistent && !best.consistent) || (consistent === best.consistent && count > best.count)) {
			best = { delimiter, consistent, count };
		}
	}
	return best?.delimiter ?? ',';
}

/** The first non-empty lines of a text, without reading it as a whole; a line break inside quotes still ends a line here, which is good enough for counting. */
function sampleLines(text: string, limit: number): string[] {
	const lines: string[] = [];
	let start = 0;
	while (lines.length < limit && start < text.length) {
		let end = text.indexOf('\n', start);
		if (end < 0) {
			end = text.length;
		}
		const line = text.slice(start, end).replace(/\r$/, '');
		if (line.trim().length > 0) {
			lines.push(line);
		}
		start = end + 1;
	}
	return lines;
}

function countOutsideQuotes(line: string, delimiter: string): number {
	let count = 0;
	let quoted = false;
	for (const char of line) {
		if (char === '"') {
			quoted = !quoted;
		} else if (char === delimiter && !quoted) {
			count++;
		}
	}
	return count;
}

/**
 * Splits delimited text into records of fields.
 *
 * A field is quoted when it starts with a double quote; inside it `""` is a
 * quote and line breaks belong to the value. A quote anywhere else is an
 * ordinary character. Lines without any content are skipped; a last line
 * without a line break counts. Reading stops after `maxRecords` records.
 */
export function parseDelimited(text: string, delimiter: string, maxRecords = Number.POSITIVE_INFINITY): string[][] {
	const records: string[][] = [];
	let fields: string[] = [];
	let field = '';
	let quoted = false;
	/** The current field was opened with a quote (and may have been closed again). */
	let wasQuoted = false;
	/** The current record has anything in it: a character, a delimiter or a pair of quotes. */
	let started = false;

	const endRecord = () => {
		if (started) {
			fields.push(field);
			records.push(fields);
		}
		fields = [];
		field = '';
		wasQuoted = false;
		started = false;
	};

	for (let i = 0; i < text.length && records.length < maxRecords; i++) {
		const char = text[i];
		if (quoted) {
			if (char !== '"') {
				field += char;
			} else if (text[i + 1] === '"') {
				field += '"';
				i++;
			} else {
				quoted = false;
			}
		} else if (char === '"' && field.length === 0 && !wasQuoted) {
			quoted = true;
			wasQuoted = true;
			started = true;
		} else if (char === delimiter) {
			fields.push(field);
			field = '';
			wasQuoted = false;
			started = true;
		} else if (char === '\n') {
			endRecord();
		} else if (char === '\r') {
			// Part of \r\n, or a line break of its own in a file from an old Mac.
			if (text[i + 1] !== '\n') {
				endRecord();
			}
		} else {
			field += char;
			started = true;
		}
	}
	if (records.length < maxRecords) {
		endRecord();
	}
	return records;
}

/**
 * Makes column names out of a header row: trimmed, an empty one named after
 * its position (`column_3`), a repeated one numbered (`name`, `name_2`) — a
 * table cannot have two columns of one name, and a file can.
 */
export function uniqueHeaderNames(header: string[]): string[] {
	const seen = new Map<string, number>();
	return header.map((raw, index) => {
		const base = raw.trim() || `column_${index + 1}`;
		let name = base;
		let count = seen.get(base.toLowerCase()) ?? 0;
		while (count > 0 && seen.has(name.toLowerCase())) {
			count++;
			name = `${base}_${count}`;
		}
		seen.set(base.toLowerCase(), Math.max(count, 1));
		seen.set(name.toLowerCase(), 1);
		return name;
	});
}
