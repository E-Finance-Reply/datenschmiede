/**
 * From a saved BigQuery schema result to the draft of an import.
 *
 * Most of the way is the one of any SQL script (see ddl/toDraft.ts). What is
 * BigQuery's own are nested and repeated fields: a table definition has flat
 * columns, a BigQuery table may hold records within records. Such a table is
 * imported with one column per innermost field, named by its path
 * (`customer.address.city` becomes `customer_address_city`), and with the
 * nesting written down as the table's JSON target structure — so the generated
 * file is JSON Lines of the very shape the table loads.
 *
 * Free of any vscode dependency.
 */

import { StructureNode, createDefaultOutput, createStructureNode } from '../../table/model';
import { ParsedScript, ParsedTable, ParsedType, parseTypeText, structFields } from '../ddl/parser';
import { KnownTable, ddlToDraft } from '../ddl/toDraft';
import { DraftColumn, DraftTable, ImportDraft, draftLabel, drivingForeignKey } from '../model';
import { applyNameSuggestion } from '../suggest';
import { mapSqlType } from '../typeMap';
import { readExport } from './resultReader';

/** Levels of nesting followed; BigQuery itself allows fifteen. Deeper fields stay one JSON column. */
const MAX_DEPTH = 15;

/** The element type of an array type (`ARRAY<STRING>`, `STRING[]`), or `null` if the text does not show one. */
function elementType(type: ParsedType): ParsedType | null {
	const wrapped = /^ARRAY\s*<([\s\S]*)>$/i.exec(type.text.trim());
	if (wrapped) {
		return parseTypeText(wrapped[1]);
	}
	const suffixed = /^([\s\S]*?)\s*\[\s*\]$/.exec(type.text.trim());
	return suffixed ? parseTypeText(suffixed[1]) : null;
}

const isStruct = (type: ParsedType) => !type.array && (type.name === 'STRUCT' || type.name === 'RECORD');

/** Whether a table has a column that is more than one value. */
function isNested(table: ParsedTable): boolean {
	return table.columns.some((column) => column.type.array || isStruct(column.type));
}

/**
 * Flattens the columns of a nested table.
 *
 * @param columns The draft columns as ddl/toDraft.ts made them, one per column of `table`, in its order.
 * @returns The flat columns, and the structure of one record that maps them back into their nesting.
 */
function flatten(table: ParsedTable, columns: DraftColumn[]): { columns: DraftColumn[]; nodes: StructureNode[] } {
	const flat: DraftColumn[] = [];
	const taken = new Set<string>();
	/** A column name that is free: the path joined with `_`, numbered if another path yields the same. */
	const freeName = (path: string[]): string => {
		const base = path.join('_');
		let name = base;
		for (let number = 2; taken.has(name.toLowerCase()); number++) {
			name = `${base}_${number}`;
		}
		taken.add(name.toLowerCase());
		return name;
	};
	// Names of the columns that stay as they are come first, so that a flattened
	// path never takes the name of a real column.
	table.columns.forEach((column, index) => {
		if (!column.type.array && !isStruct(column.type)) {
			taken.add(columns[index].name.toLowerCase());
		}
	});

	/** A leaf: one generated column, and the node that writes it. */
	const leaf = (path: string[], type: ParsedType, depth: number): StructureNode => {
		const mapped = mapSqlType(type, 'bigquery');
		const name = freeName(path);
		flat.push(
			applyNameSuggestion({
				include: true,
				name,
				sourceName: '',
				type: mapped.type,
				sourceType: type.text,
				pk: false,
				fk: null,
				nullable: true,
				nullPercent: '',
				unique: false,
				description: '',
				notes: [
					...(depth > 0 || path.length > 1 ? [{ code: 'flattened', detail: path.join('.') }] : []),
					...(mapped.note ? [{ code: `type-${mapped.note}`, detail: type.text }] : []),
				],
			}),
		);
		return { ...createStructureNode('value', path[path.length - 1]), source: name };
	};

	/** The node of a field of any type, adding the columns below it. */
	const nodeOf = (path: string[], type: ParsedType, depth: number): StructureNode => {
		const name = path[path.length - 1];
		if (depth < MAX_DEPTH && type.array) {
			// One element per record: enough to show the shape, and a repeated
			// field of a real table may well hold one.
			const element = elementType(type);
			if (element) {
				return { ...createStructureNode('array', name), children: [nodeOf(path, element, depth + 1)] };
			}
		}
		if (depth < MAX_DEPTH && isStruct(type)) {
			const fields = structFields(type);
			if (fields.length > 0) {
				return { ...createStructureNode('object', name), children: fields.map((field) => nodeOf([...path, field.name], field.type, depth + 1)) };
			}
		}
		return leaf(path, type, depth);
	};

	const nodes = table.columns.map((column, index): StructureNode => {
		if (column.type.array || isStruct(column.type)) {
			return nodeOf([column.name], column.type, 0);
		}
		flat.push(columns[index]);
		return { ...createStructureNode('value', column.name), source: columns[index].name };
	});
	return { columns: flat, nodes };
}

/** Rewrites the draft of a nested table: flat columns, and JSON Lines with the table's own structure as its output. */
function unnest(draft: DraftTable, table: ParsedTable): void {
	const { columns, nodes } = flatten(table, draft.columns);
	draft.columns = columns;
	const output = createDefaultOutput();
	output.format = 'json';
	output.json.jsonLines = true;
	output.json.nodes = nodes;
	draft.output = output;
	draft.notes.push({ code: 'nested-json' });
}

/**
 * Builds the draft of an import from a parsed BigQuery schema.
 *
 * @param rowCounts Rows per table (name parts joined with dots, lower case), where known.
 */
export function bigQueryToDraft(script: ParsedScript, rowCounts: Map<string, number> = new Map(), known: KnownTable[] = []): ImportDraft {
	const draft = ddlToDraft(script, known);
	draft.source = 'bigquery';
	const bySourceName = new Map(script.tables.map((table) => [table.nameParts.join('.'), table] as const));
	for (const table of draft.tables) {
		const parsed = bySourceName.get(table.sourceName);
		if (parsed && isNested(parsed) && parsed.columns.length === table.columns.length) {
			unnest(table, parsed);
		}
		const count = rowCounts.get(table.sourceName.toLowerCase());
		if (count !== undefined) {
			table.rowCount = count;
			table.records = String(count);
		}
	}
	// A table that hangs on another is counted per parent record: with both row
	// counts known, that is their ratio — at least one, so that it gets records at all.
	const byLabel = new Map(draft.tables.map((table) => [draftLabel(table).toLowerCase(), table] as const));
	for (const table of draft.tables) {
		const parent = byLabel.get((drivingForeignKey(table)?.fk?.table ?? '').toLowerCase());
		if (table.rowCount !== undefined && parent?.rowCount) {
			table.recordsPerParent = String(Math.max(1, Math.round(table.rowCount / parent.rowCount)));
		}
	}
	return draft;
}

/** Builds the draft of an import from the text of a saved result (see resultReader.ts). */
export function bigQueryExportToDraft(content: string, known: KnownTable[] = []): ImportDraft {
	const read = readExport(content);
	const draft = bigQueryToDraft(read.script, read.rowCounts, known);
	if (read.shape === 'unknown') {
		draft.warnings = [{ code: 'export-unknown', detail: read.columns.slice(0, 8).join(', ') }];
	} else if (read.shape === 'columns' && draft.tables.length > 0) {
		draft.warnings.push({ code: 'export-no-keys' });
	}
	return draft;
}
