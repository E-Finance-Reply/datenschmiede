/**
 * Rows for a lookup list from somewhere else: a block copied out of a
 * spreadsheet, a CSV file. Reading the text is import/delimited.ts; this file
 * decides what the cells mean — which row is the header, which column the
 * weight — and turns them into a list.
 *
 * Free of any vscode dependency.
 */

import { detectDelimiter, parseDelimited, uniqueHeaderNames } from '../import/delimited';
import { LookupList, LookupRow } from './model';

/** Name of the weight column in a `.lkp` file — a value column cannot be called that (see lookup/csv.ts). */
const RESERVED_COLUMN = 'weight';

/** Words in a header that mark a column of weights or counts. */
const WEIGHT_WORDS = ['weight', 'gewicht', 'gewichtung', 'anteil', 'share', 'percent', 'prozent', 'count', 'anzahl', 'häufigkeit', 'haeufigkeit', 'frequency', 'n'];

/**
 * A weight as people write it in a spreadsheet: "25", "12,5", "25 %", "1.234"
 * is NOT read as a thousand — a weight is a small number, and a dot is its
 * decimal mark. `null` for anything else.
 */
export function parseLooseWeight(raw: string): number | null {
	const text = raw.trim().replace(/\s*%$/, '').replace(',', '.');
	if (!/^\d+(\.\d+)?$/.test(text)) {
		return null;
	}
	const value = Number(text);
	return Number.isFinite(value) ? value : null;
}

/**
 * The cells of a block of text from the clipboard. A spreadsheet copies tabs
 * between cells; without a tab, a `;` or `,` that occurs equally often in
 * every line separates cells too, and otherwise each line is one cell — a
 * value may well contain a comma.
 */
export function parseClipboardTable(text: string): string[][] {
	if (text.includes('\t')) {
		return parseDelimited(text, '\t');
	}
	const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '');
	const delimiter = detectDelimiter(text);
	const counts = lines.map((line) => line.split(delimiter).length - 1);
	if (lines.length > 1 && counts[0] > 0 && counts.every((count) => count === counts[0])) {
		return parseDelimited(text, delimiter);
	}
	return lines.map((line) => [line]);
}

/**
 * Whether the first record is a header rather than data: it has a column whose
 * other cells are numbers while its own is not, or — in a table without any
 * numbers — it names a weight column.
 */
export function looksLikeHeader(records: string[][]): boolean {
	const [first, ...rest] = records;
	if (!first || rest.length === 0) {
		return false;
	}
	for (let index = 0; index < first.length; index++) {
		const cells = rest.map((row) => (row[index] ?? '').trim()).filter((cell) => cell !== '');
		if (cells.length > 0 && cells.every((cell) => parseLooseWeight(cell) !== null) && parseLooseWeight(first[index]) === null) {
			return true;
		}
	}
	return first.some((cell) => WEIGHT_WORDS.includes(cell.trim().toLowerCase()));
}

/**
 * The column that holds the weights: one whose header says so, else the last
 * column if it holds nothing but numbers and is not the only column. `null`
 * for none.
 */
export function guessWeightColumn(header: string[] | null, rows: string[][]): number | null {
	if (header) {
		const named = header.findIndex((cell) => WEIGHT_WORDS.includes(cell.trim().toLowerCase()));
		if (named >= 0) {
			return named;
		}
	}
	const width = Math.max(header?.length ?? 0, ...rows.map((row) => row.length));
	if (width < 2 || rows.length === 0) {
		return null;
	}
	const last = rows.map((row) => (row[width - 1] ?? '').trim());
	return last.every((cell) => cell !== '' && parseLooseWeight(cell) !== null) ? width - 1 : null;
}

/** Where the weights of imported rows come from. */
export type WeightSource =
	| { kind: 'equal' }
	| { kind: 'column'; index: number }
	/** Identical rows are merged into one, weighted by how often they occurred. */
	| { kind: 'count' };

/** A share in percent with two decimals, as a list written by hand has it. */
function percent(part: number, total: number): string {
	return total > 0 ? String(Math.round((part / total) * 10000) / 100) : '';
}

/**
 * Builds the columns and rows of a list from records.
 *
 * Weights end up as percent of the whole: counts are turned into shares, and
 * so is a weight column that does not add up to about 100 — one that does is
 * kept as written. A cell of a weight column that is no number leaves the
 * weight empty, which the editor marks; it is not guessed.
 */
export function recordsToLookup(records: string[][], hasHeader: boolean, weights: WeightSource): Pick<LookupList, 'columns' | 'rows'> {
	const data = hasHeader ? records.slice(1) : records;
	const width = Math.max(0, ...records.map((row) => row.length));
	const weightIndex = weights.kind === 'column' ? weights.index : -1;
	const valueIndexes = Array.from({ length: width }, (_unused, index) => index).filter((index) => index !== weightIndex);

	const header = hasHeader ? records[0] : [];
	const columns = uniqueHeaderNames(valueIndexes.map((index) => header[index] ?? '')).map((name) =>
		name.toLowerCase() === RESERVED_COLUMN ? `${name}_2` : name,
	);
	const valuesOf = (row: string[]) => valueIndexes.map((index) => (row[index] ?? '').trim());

	if (weights.kind === 'count') {
		const counts = new Map<string, { values: string[]; count: number }>();
		for (const row of data) {
			const values = valuesOf(row);
			const key = JSON.stringify(values);
			const entry = counts.get(key);
			if (entry) {
				entry.count++;
			} else {
				counts.set(key, { values, count: 1 });
			}
		}
		const entries = [...counts.values()].sort((a, b) => b.count - a.count);
		return { columns, rows: entries.map((entry) => ({ values: entry.values, weight: percent(entry.count, data.length) })) };
	}

	if (weights.kind === 'column') {
		const parsed = data.map((row) => parseLooseWeight(row[weightIndex] ?? ''));
		const total = parsed.reduce((sum: number, weight) => sum + (weight ?? 0), 0);
		const asWritten = Math.abs(total - 100) <= 0.5;
		return {
			columns,
			rows: data.map((row, index): LookupRow => {
				const weight = parsed[index];
				return { values: valuesOf(row), weight: weight === null ? '' : asWritten ? String(weight) : percent(weight, total) };
			}),
		};
	}

	return { columns, rows: data.map((row) => ({ values: valuesOf(row), weight: percent(1, data.length) })) };
}

/**
 * Appends imported rows to a list. Columns are matched by name (ignoring
 * case); an imported column the list does not have yet is added, and the
 * existing rows get an empty value there.
 */
export function appendToLookup(list: LookupList, imported: Pick<LookupList, 'columns' | 'rows'>): LookupList {
	const columns = [...list.columns];
	const position = imported.columns.map((name) => {
		const found = columns.findIndex((existing) => existing.trim().toLowerCase() === name.trim().toLowerCase());
		if (found >= 0) {
			return found;
		}
		columns.push(name);
		return columns.length - 1;
	});
	const widen = (values: string[]) => columns.map((_name, index) => values[index] ?? '');
	return {
		...list,
		columns,
		rows: [
			...list.rows.map((row) => ({ ...row, values: widen(row.values) })),
			...imported.rows.map((row) => {
				const values = columns.map(() => '');
				row.values.forEach((value, index) => {
					values[position[index]] = value;
				});
				return { values, weight: row.weight };
			}),
		],
	};
}
