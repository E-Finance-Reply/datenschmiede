/**
 * Reads the saved result of a query on BigQuery's INFORMATION_SCHEMA and turns
 * it into the tables of a parsed script (see ddl/parser.ts) — the form every
 * SQL source of the import ends in.
 *
 * Two kinds of result are understood, told apart by their columns:
 *
 * - one with a `ddl` column (INFORMATION_SCHEMA.TABLES, which is what the query
 *   of query.ts asks): every cell is a CREATE TABLE statement and is read as
 *   one — with keys, descriptions and nested types;
 * - one with a row per column (INFORMATION_SCHEMA.COLUMNS or
 *   COLUMN_FIELD_PATHS): names, types and nullability, but no keys.
 *
 * The file may be CSV, a JSON array of objects or JSON Lines — whatever the
 * console's "Save results" or `bq query --format=…` wrote.
 *
 * Free of any vscode dependency.
 */

import { detectDelimiter, parseDelimited } from '../delimited';
import { DdlWarning, ParsedColumn, ParsedScript, ParsedTable, parseDdl, parseTypeText } from '../ddl/parser';

/** One row of a result: its values by column name in lower case, as text. */
export type ExportRow = Record<string, string | null>;

/** A value of a JSON result as text: `bq` writes numbers and booleans as strings anyway, the console does not. */
function cell(value: unknown): string | null {
	if (value === null || value === undefined) {
		return null;
	}
	if (typeof value === 'string') {
		return value;
	}
	return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function rowOf(value: unknown): ExportRow | null {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		return null;
	}
	const row: ExportRow = {};
	for (const [name, content] of Object.entries(value)) {
		row[name.toLowerCase()] = cell(content);
	}
	return row;
}

/**
 * The rows of a saved result. The format is told by the first character: `[`
 * starts a JSON array, `{` JSON Lines, anything else is delimited text with a
 * header line. A file that is none of them yields no rows.
 */
export function readExportRows(text: string): ExportRow[] {
	const content = text.replace(/^﻿/, '').trimStart();
	if (content.startsWith('[')) {
		try {
			const parsed: unknown = JSON.parse(content);
			return Array.isArray(parsed) ? parsed.map(rowOf).filter((row): row is ExportRow => row !== null) : [];
		} catch {
			return [];
		}
	}
	if (content.startsWith('{')) {
		const rows: ExportRow[] = [];
		for (const line of content.split(/\r?\n/)) {
			if (line.trim() === '') {
				continue;
			}
			try {
				const row = rowOf(JSON.parse(line));
				if (row) {
					rows.push(row);
				}
			} catch {
				// A line that is no object — a pretty-printed single object, a cut-off file — is skipped.
			}
		}
		return rows;
	}
	const [header, ...records] = parseDelimited(content, detectDelimiter(content));
	if (!header) {
		return [];
	}
	const names = header.map((name) => name.trim().toLowerCase());
	return records.map((record) => {
		const row: ExportRow = {};
		names.forEach((name, index) => {
			// An empty cell of a CSV export is a NULL: BigQuery writes nothing for it.
			row[name] = (record[index] ?? '') === '' ? null : record[index];
		});
		return row;
	});
}

/** What a result was recognised as. */
export type ExportShape = 'ddl' | 'columns' | 'unknown';

export interface ReadExport {
	shape: ExportShape;
	script: ParsedScript;
	/** Number of rows per table where the result has a `row_count`, by the table's name parts joined with dots, in lower case. */
	rowCounts: Map<string, number>;
	/** Column names of the result, for the message about one that was not recognised. */
	columns: string[];
}

const text = (row: ExportRow, name: string) => (row[name] ?? '').trim();

/** Tables from a result with a `ddl` column. */
function fromDdl(rows: ExportRow[]): ReadExport {
	const tables: ParsedTable[] = [];
	const warnings: DdlWarning[] = [];
	const rowCounts = new Map<string, number>();
	for (const row of rows) {
		const type = text(row, 'table_type');
		const ddl = text(row, 'ddl');
		// Views, snapshots and clones have a `ddl` too, but no columns of their own in it.
		if (ddl === '' || (type !== '' && type !== 'BASE TABLE')) {
			continue;
		}
		const parsed = parseDdl(ddl, 'bigquery');
		tables.push(...parsed.tables);
		// What a single statement leaves over is the tail of that statement, not a
		// skipped statement worth reporting; everything else is.
		warnings.push(...parsed.warnings.filter((warning) => warning.kind !== 'skipped-statements'));
		const count = Number(text(row, 'row_count'));
		if (parsed.tables[0] && text(row, 'row_count') !== '' && Number.isSafeInteger(count) && count >= 0) {
			rowCounts.set(parsed.tables[0].nameParts.join('.').toLowerCase(), count);
		}
	}
	return { shape: 'ddl', script: { flavor: 'bigquery', tables, warnings }, rowCounts, columns: [] };
}

/** Tables from a result with one row per column. */
function fromColumns(rows: ExportRow[]): ReadExport {
	const byTable = new Map<string, { table: ParsedTable; columns: { position: number; column: ParsedColumn }[] }>();
	for (const row of rows) {
		const tableName = text(row, 'table_name');
		const columnName = text(row, 'column_name');
		// COLUMN_FIELD_PATHS has a row per nested field as well; the type of the
		// column's own row already spells those out.
		const path = text(row, 'field_path');
		if (tableName === '' || columnName === '' || (path !== '' && path !== columnName)) {
			continue;
		}
		const nameParts = [text(row, 'table_catalog'), text(row, 'table_schema'), tableName].filter((part) => part !== '');
		const key = nameParts.join('.').toLowerCase();
		let entry = byTable.get(key);
		if (!entry) {
			entry = { table: { nameParts, columns: [], primaryKey: [], uniques: [], foreignKeys: [] }, columns: [] };
			byTable.set(key, entry);
		}
		if (entry.columns.some((item) => item.column.name === columnName)) {
			continue;
		}
		const position = Number(text(row, 'ordinal_position'));
		const description = text(row, 'description');
		entry.columns.push({
			position: Number.isFinite(position) && text(row, 'ordinal_position') !== '' ? position : entry.columns.length + 1,
			column: {
				name: columnName,
				type: parseTypeText(text(row, 'data_type') || 'STRING'),
				notNull: text(row, 'is_nullable').toUpperCase() === 'NO',
				primaryKey: false,
				unique: false,
				identity: false,
				...(description !== '' ? { comment: description } : {}),
			},
		});
	}
	const tables = [...byTable.values()].map(({ table, columns }) => ({
		...table,
		columns: columns.sort((a, b) => a.position - b.position).map((item) => item.column),
	}));
	return { shape: 'columns', script: { flavor: 'bigquery', tables, warnings: [] }, rowCounts: new Map(), columns: [] };
}

/** Reads a saved result (see the comment at the top of this file). */
export function readExport(content: string): ReadExport {
	const rows = readExportRows(content);
	const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
	if (columns.includes('ddl')) {
		return { ...fromDdl(rows), columns };
	}
	if (columns.includes('table_name') && columns.includes('column_name') && columns.includes('data_type')) {
		return { ...fromColumns(rows), columns };
	}
	return { shape: 'unknown', script: { flavor: 'bigquery', tables: [], warnings: [] }, rowCounts: new Map(), columns };
}
