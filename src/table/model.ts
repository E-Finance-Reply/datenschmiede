/**
 * Data model of a .td table definition.
 *
 * This model is the "truth" the webview works with. The extension host builds
 * it from the document's TOML text (see table/toml.ts) and serializes it back
 * to TOML after every change.
 */

import type { GeneratorConfig } from '../generator/types';

/** Predefined, commonly used data types for synthetic test data. */
export const COLUMN_TYPES = [
	'string',
	'text',
	'integer',
	'float',
	'decimal',
	'boolean',
	'date',
	'datetime',
	'time',
	'uuid',
	'email',
	'json',
] as const;

/**
 * Comparisons a condition of a foreign key can make (see FkCondition): equal,
 * not equal, the four orderings, and `in` — one of several values.
 */
export const FK_CONDITION_OPERATORS = ['=', '!=', '<', '<=', '>', '>=', 'in'] as const;

/** How a condition can be joined with the one before it (see FkCondition.connector). */
export const FK_CONDITION_CONNECTORS = ['and', 'or'] as const;

/**
 * One condition of a foreign key: only the records of the referenced table
 * whose `column` compares to `value` this way can be pointed at — "customers
 * whose status is active". A foreign key may carry several within one
 * relationship (see RelationKey), joined by `and` and `or` (see
 * Runner.fk_condition_mask in python/generate.py).
 */
export interface FkCondition {
	/** Column of the referenced table the condition looks at. */
	column: string;
	/** One of FK_CONDITION_OPERATORS; kept as written, so that validation can report an unknown one. */
	operator: string;
	/**
	 * What the column is compared with, as typed — a run reads it as the kind
	 * of value the column holds (a number, a date, a truth value, otherwise
	 * text). `in` takes a comma-separated list (see splitList in
	 * generator/types.ts). Left empty, `=` asks for the records without a value
	 * and `!=` for those with one.
	 */
	value: string;
	/**
	 * How the condition is joined with the one before it: `and` (absent) or
	 * `or` — anything else is kept as written, so that validation can report
	 * it. `and` binds tighter, as in SQL: `a and b or c` reads `(a and b) or c`
	 * (see fkConditionAlternatives). Means nothing on the first condition.
	 */
	connector?: string;
}

/** A blank condition (used by the relationships tab's "add condition"). */
export function createFkCondition(column = ''): FkCondition {
	return { column, operator: '=', value: '' };
}

/**
 * `true` for the comparisons that cannot do without a value: an ordering, and
 * a list. `=` and `!=` take an empty one to mean "has no value" / "has one".
 */
export function fkConditionNeedsValue(operator: string): boolean {
	return operator !== '=' && operator !== '!=';
}

/**
 * How a condition is joined with the one before it: `or` where it says so,
 * otherwise `and` — also for a connector nobody knows, which validation reports.
 */
export function fkConditionConnector(condition: { connector?: string }): 'and' | 'or' {
	return (condition.connector ?? '').trim().toLowerCase() === 'or' ? 'or' : 'and';
}

/**
 * The conditions of a foreign key as the alternatives they spell out: every
 * `or` starts a new one, and a record has to meet ALL conditions of at least
 * ONE alternative. `a and b or c` gives `[[a, b], [c]]`; no conditions give none.
 */
export function fkConditionAlternatives<T extends { connector?: string }>(conditions: readonly T[]): T[][] {
	const alternatives: T[][] = [];
	conditions.forEach((condition, index) => {
		if (index === 0 || fkConditionConnector(condition) === 'or') {
			alternatives.push([]);
		}
		alternatives[alternatives.length - 1].push(condition);
	});
	return alternatives;
}

/** A condition as one short text for display: `status = aktiv`, `land in DE, AT`, `email != ∅`. */
export function fkConditionText(condition: FkCondition): string {
	const value = condition.value.trim();
	return `${condition.column.trim() || '?'} ${condition.operator.trim() || '='} ${value === '' ? '∅' : value}`;
}

/** The words `and` and `or` as a reader sees them between two conditions — the keywords themselves, or a translation. */
export interface FkConnectorWords {
	and: string;
	or: string;
}

/** Several conditions as one text, joined the way they are: `status = aktiv and land = DE or vip = true`. */
export function fkConditionsText(conditions: readonly FkCondition[], words: FkConnectorWords = { and: 'and', or: 'or' }): string {
	return conditions.map((condition, index) => (index === 0 ? '' : `${words[fkConditionConnector(condition)]} `) + fkConditionText(condition)).join(' ');
}

/**
 * What a relationship says about ONE foreign key of the table (see Relation):
 * which records of the table it references can be pointed at.
 */
export interface RelationKey {
	/** Name of the foreign key column of this table the entry is about. */
	column: string;
	/**
	 * Conditions the referenced record has to meet, joined by `and`/`or` (see
	 * FkCondition.connector). Empty: every record of the referenced table can
	 * be pointed at.
	 */
	conditions: FkCondition[];
	/**
	 * A run creates the records that are MISSING in the referenced table: one
	 * that meets the conditions where none does, and — for a foreign key that
	 * has to be unique, in a table whose number of records is known before the
	 * run — as many as it takes for every record to find one of its own (see
	 * Runner.fill_missing in python/generate.py). Only relevant with
	 * conditions and for a reference to another table (see relationCreatesMissing).
	 */
	createMissing?: boolean;
}

/**
 * One relationship of a table: for ALL its foreign keys at once, which records
 * each of them can point at — "customers from Germany get products sold in
 * Germany". A table may have any number of them, also none. Every record of
 * the table belongs to exactly one relationship, and its foreign keys only
 * point at records that meet the conditions this relationship has for them:
 * that is what a link table needs, whose two sides have to fit each other.
 *
 * How many records a table gets is always said by the project. Where a
 * foreign key decides that number (see outgoingFkColumn), every relationship
 * creates records of its own for the records that foreign key can point at in
 * it; otherwise the table's records are shared out among its relationships by
 * their shares (see relationFractions and Runner.run_table in python/generate.py).
 */
export interface Relation {
	/** What the relationship is called in the editor and in messages; may be empty. */
	name: string;
	/**
	 * The share of the table's records that belong to this relationship, as
	 * typed: a weight next to those of the other relationships — `70` and `30`,
	 * or just as well `7` and `3`. Empty in all of them: equal shares. Read only
	 * where the table has several relationships and no foreign key decides its
	 * number of records (see relationFractions).
	 */
	share: string;
	/** What the relationship says per foreign key; one without an entry here is not restricted. */
	keys: RelationKey[];
}

/** A blank relationship (used by the relationships tab's "add relationship"). */
export function createRelation(name = ''): Relation {
	return { name, share: '', keys: [] };
}

/**
 * Parses the share of a relationship (see Relation.share): a number from 0
 * on, with a point or a comma. `null` for anything else.
 */
export function parseRelationShare(raw: string): number | null {
	const text = (raw ?? '').trim().replace(',', '.');
	if (!/^\d+(\.\d+)?$/.test(text)) {
		return null;
	}
	const share = Number(text);
	return Number.isFinite(share) ? share : null;
}

/**
 * The part of a table's records each of its relationships gets, as fractions
 * that add up to 1 — the shares as typed are weights: `30` and `30` are a half
 * each, `2` and `1` two thirds and one third. Without any share the
 * relationships get the same part each.
 *
 * `null` where the shares say nothing a run could act on: one of them is no
 * number, only some relationships have one, or they add up to nothing (see
 * validateRelations in table/validation.ts for what is reported then).
 */
export function relationFractions(relations: readonly { share?: string }[]): number[] | null {
	const typed = relations.map((relation) => (relation.share ?? '').trim());
	if (typed.every((share) => share === '')) {
		return relations.map(() => 1 / relations.length);
	}
	const weights = typed.map((share) => (share === '' ? null : parseRelationShare(share)));
	const total = weights.reduce<number>((sum, weight) => sum + (weight ?? 0), 0);
	if (weights.some((weight) => weight === null) || total <= 0) {
		return null;
	}
	return weights.map((weight) => (weight ?? 0) / total);
}

/** A single column of a table definition. */
export interface Column {
	name: string;
	type: string;
	pk: boolean;
	fk: boolean;
	/** Logical identity (`schema.name`) of the referenced table (only relevant while `fk` is true). */
	fkTable: string;
	/** Name of the referenced column in that table (only relevant while `fk` is true). */
	fkColumn: string;
	/**
	 * Filled in afterwards: the foreign key gets its values only once the
	 * referenced table exists, instead of that table having to be generated
	 * first. This is what lets two tables reference each other — one of the two
	 * foreign keys has to wait. Such a foreign key never decides the number of
	 * records (see outgoingFkColumn), and a reference to the table itself has no
	 * use for it. Only relevant while `fk` is true (see fkDeferredOf).
	 */
	fkDeferred?: boolean;
	description: string;
	/**
	 * Hidden column: still visible everywhere in the extension (editor, FK
	 * targets, preview) and generated as usual during a generator run — it is
	 * merely omitted from the output file (see python/generate.py). This allows
	 * helper columns whose values serve as an FK source, for example.
	 */
	hidden: boolean;
	/**
	 * The column's values must be distinct: a run draws duplicates again, or
	 * stops when its generator cannot yield enough different values (see
	 * Runner.make_unique in python/generate.py). The table's only primary key
	 * column is unique without this mark; of a composite primary key only the
	 * combination is (see uniqueColumns).
	 */
	unique: boolean;
	/**
	 * Share of this column's values that a run leaves empty (NULL), in percent
	 * as typed ("10", "2.5") — empty for none. A run empties exactly that share
	 * of the records (see Runner.null_mask in python/generate.py). Kept as a
	 * string like `records` in a project, so an invalid value survives for
	 * validation to report; see parseNullPercent.
	 */
	nullPercent: string;
	/**
	 * Generator of this column (see src/generator/) — `undefined` while none is
	 * selected; a generator run then falls back to a per-data-type default (FK
	 * columns automatically get the foreign key generator).
	 */
	generator?: GeneratorConfig;
}

/**
 * Built-in output file types a table can be written as (see python/generate.py).
 * `temp` is the odd one out: the records are generated as usual — other tables
 * can reference them by foreign key, generators can read them — but nothing is
 * written to disk.
 *
 * A table may additionally point at a custom file generator via
 * `format = "custom:<name>"` (see filegen/model.ts).
 */
export const OUTPUT_FORMATS = ['csv', 'xlsx', 'json', 'xml', 'fixed', 'sql', 'parquet', 'temp'] as const;

/** File extension per format — "fixed" writes .txt, "temp" writes nothing at all. */
const OUTPUT_EXTENSIONS: Record<string, string> = {
	csv: 'csv',
	xlsx: 'xlsx',
	json: 'json',
	xml: 'xml',
	fixed: 'txt',
	sql: 'sql',
	parquet: 'parquet',
	temp: '',
};

/**
 * File extension a format writes (also drives the `.xyz` hint next to the file
 * name field). For a custom file generator the extension comes from the
 * generator file, which this vscode-free helper cannot see — the caller
 * resolves that itself (see the table editor and project/run.ts).
 */
export function outputExtension(format: string): string {
	return OUTPUT_EXTENSIONS[(format || '').trim().toLowerCase()] ?? 'csv';
}

/** `true` for the file type that generates records without writing a file. */
export function isTemporaryFormat(format: string): boolean {
	return (format || '').trim().toLowerCase() === 'temp';
}

/** CSV output settings of a table (see python/generate.py for the counterpart). */
export interface CsvOptions {
	/** Column separator, e.g. ";" or ",". */
	delimiter: string;
	/** Wrap every value in double quotes (otherwise only where required). */
	quoteAll: boolean;
	/** Decimal separator for numeric values, "." or ",". */
	decimal: string;
	/** Date format (Python strftime, e.g. "%Y-%m-%d"). */
	dateFormat: string;
	/** Timestamp format (Python strftime, e.g. "%Y-%m-%d %H:%M:%S"). */
	datetimeFormat: string;
	/** Write a header row containing the column names. */
	includeHeader: boolean;
	/** File encoding, e.g. "utf-8". */
	encoding: string;
	/**
	 * Line ending: "lf", "crlf", or empty for the one of the system the run
	 * happens on (what every file written before this setting existed got).
	 */
	lineEnding: string;
	/**
	 * Text written for a missing value (NULL), e.g. "NULL" or "\N" — empty
	 * writes nothing. Always unquoted, also where every value is quoted: that
	 * is what tells a missing value from an empty text.
	 */
	nullToken: string;
	/** Text written for the boolean value true, e.g. "True", "1" or "J". */
	boolTrue: string;
	/** Text written for the boolean value false, e.g. "False", "0" or "N". */
	boolFalse: string;
}

/** CSV line endings a table can ask for — besides the empty "as the system has it". */
export const CSV_LINE_ENDINGS = ['lf', 'crlf'] as const;

/** Ways a missing value is written in XML (see xml_value_element in python/generate.py). */
export const XML_NULL_HANDLINGS = ['empty', 'omit', 'nil'] as const;

/**
 * Parses the share of empty values of a column: a number from 0 to 100,
 * decimals with a point or a comma. `null` for anything else.
 */
export function parseNullPercent(raw: string): number | null {
	const text = (raw ?? '').trim().replace(',', '.');
	if (!/^\d+(\.\d+)?$/.test(text)) {
		return null;
	}
	const percent = Number(text);
	return percent >= 0 && percent <= 100 ? percent : null;
}

/** Excel output settings of a table (written via pandas/openpyxl, see python/generate.py). */
export interface XlsxOptions {
	/**
	 * Worksheet name — a template with the same `{…}` variables as the file
	 * name (see FILE_NAME_VARIABLES). Empty -> the table name.
	 */
	sheetName: string;
	/** Top-left cell the table is placed at, e.g. "A1" or "B3". */
	startCell: string;
	/** Write a header row containing the column names. */
	includeHeader: boolean;
	/** Freeze everything above the first data row, so the header stays visible while scrolling. */
	freezeHeader: boolean;
	/** Put Excel's auto filter on the header row. */
	autoFilter: boolean;
	/** Widen every column to roughly fit its content. */
	autoFitColumns: boolean;
	/** Date format (Python strftime, e.g. "%Y-%m-%d") — dates are written as text. */
	dateFormat: string;
	/** Timestamp format (Python strftime, e.g. "%Y-%m-%d %H:%M:%S"). */
	datetimeFormat: string;
}

/** Node kinds of a JSON/XML target structure (see StructureNode). */
export const STRUCTURE_NODE_KINDS = ['object', 'array', 'value', 'attribute', 'children'] as const;

export type StructureNodeKind = (typeof STRUCTURE_NODE_KINDS)[number];

/** Value types a mapped leaf can be written as (`auto` keeps the generated value's own type). */
export const STRUCTURE_VALUE_TYPES = ['auto', 'string', 'number', 'integer', 'boolean'] as const;

/** Where a leaf takes its value from: a generated column, or a fixed text. */
export const STRUCTURE_SOURCE_KINDS = ['column', 'constant'] as const;

export type StructureSourceKind = (typeof STRUCTURE_SOURCE_KINDS)[number];

/**
 * One node of the JSON/XML target structure — the tree describes exactly ONE
 * record; the writer repeats it for every generated row (see python/generate.py).
 *
 * Structure (name/kind/valueType) and mapping (sourceKind/source) are edited in
 * two separate tabs of the table editor, but deliberately live in the same tree:
 * the mapping belongs to the leaf it fills, so renaming or moving a node keeps
 * its mapping attached.
 */
export interface StructureNode {
	/** Property name (JSON) or element/attribute name (XML). */
	name: string;
	/** `object`/`array` carry children; `value`/`attribute` are the mapped leaves. */
	kind: StructureNodeKind;
	/** Value type of a leaf, one of STRUCTURE_VALUE_TYPES (XML always writes text). */
	valueType: string;
	/** Mapping of a leaf: a column of this table, or a constant. */
	sourceKind: StructureSourceKind;
	/** Column name (`sourceKind === 'column'`) or the literal text (`'constant'`). */
	source: string;
	/**
	 * `children` only: logical name of the table whose records are nested here —
	 * one object (JSON) or element (XML) per record of it that points at the
	 * record being written.
	 */
	table?: string;
	/**
	 * `children` only: the foreign key column of `table` through which its
	 * records point here — at the table the structure belongs to or, below
	 * another `children` node, at that node's table.
	 */
	via?: string;
	/**
	 * Child nodes of `object`/`array` (empty for leaves). Below a `children`
	 * node they are the structure of ONE record of its table, and their leaves
	 * take their values from that table's columns; empty there means one value
	 * per column the table writes.
	 */
	children: StructureNode[];
}

/** JSON output settings of a table. */
export interface JsonOptions {
	/**
	 * Property the record array is wrapped in, e.g. `{"customers": [ … ]}` —
	 * empty writes a bare top-level array.
	 */
	rootName: string;
	/** Indentation spaces of the pretty printer; 0 writes the whole document on one line. */
	indent: number;
	/** JSON Lines (NDJSON): one record object per line, without the surrounding array. */
	jsonLines: boolean;
	/** Escape every non-ASCII character as `\uXXXX` instead of writing it directly. */
	asciiOnly: boolean;
	/** Date format (Python strftime) — dates and timestamps are written as strings. */
	dateFormat: string;
	/** Timestamp format (Python strftime). */
	datetimeFormat: string;
	/** File encoding, e.g. "utf-8". */
	encoding: string;
	/** Leave out the properties that have no value instead of writing them as `null`. */
	omitNulls: boolean;
	/** Structure of ONE record — empty falls back to one property per visible column. */
	nodes: StructureNode[];
}

/** XML output settings of a table. */
export interface XmlOptions {
	/** Name of the document element wrapping all records, e.g. "customers". */
	rootElement: string;
	/** Name of the element repeated per record, e.g. "customer". */
	recordElement: string;
	/** Indentation spaces per level; 0 writes the whole document on one line. */
	indent: number;
	/** Write the `<?xml …?>` declaration as the first line. */
	declaration: boolean;
	/** Date format (Python strftime). */
	dateFormat: string;
	/** Timestamp format (Python strftime). */
	datetimeFormat: string;
	/** File encoding, e.g. "utf-8" (also written into the declaration). */
	encoding: string;
	/**
	 * How a missing value is written, one of XML_NULL_HANDLINGS: as an empty
	 * element ("empty"), not at all ("omit"), or as `xsi:nil="true"` ("nil").
	 */
	nullHandling: string;
	/** Structure of ONE record element — empty falls back to one child element per visible column. */
	nodes: StructureNode[];
}

/** Horizontal alignment of a value inside its fixed-length field. */
export const FIXED_ALIGNMENTS = ['left', 'right'] as const;

export type FixedAlignment = (typeof FIXED_ALIGNMENTS)[number];

/**
 * One field of a fixed-length record: a column padded to an exact width. The
 * fields sit next to each other without a separator, so their order and widths
 * alone determine where a value starts and ends in the line.
 */
export interface FixedField {
	/** Name of the column whose value fills the field (empty writes only padding). */
	column: string;
	/** Width in characters — the field always occupies exactly this many. */
	width: number;
	/** Where the value sits when it is shorter than the field. */
	align: FixedAlignment;
	/** Character the remaining room is filled with (first character is used; empty -> space). */
	pad: string;
}

/** Fixed-length (flat file) output settings of a table. */
export interface FixedOptions {
	/** Write a header line, its column names padded into the same fields. */
	includeHeader: boolean;
	/**
	 * Cut values that do not fit their field. Off, an over-long value pushes
	 * everything behind it out of position — which is why this is on by default.
	 */
	truncate: boolean;
	/** Line ending: "lf" or "crlf" (fixed-length files often go to systems that insist on CRLF). */
	lineEnding: string;
	/** Date format (Python strftime). */
	dateFormat: string;
	/** Timestamp format (Python strftime). */
	datetimeFormat: string;
	/** Decimal separator for numeric values, "." or ",". */
	decimal: string;
	/** File encoding, e.g. "utf-8". */
	encoding: string;
	/** The fields in writing order — empty falls back to one field per visible column. */
	fields: FixedField[];
}

/**
 * SQL flavours a script can be written for (see DIALECTS in
 * python/sql_writer.py, which holds what each of them does its own way).
 */
export const SQL_DIALECTS = ['ansi', 'bigquery', 'postgres', 'sqlserver', 'mysql'] as const;

/** What an SQL script does about the table itself before it fills it. */
export const SQL_CREATE_MODES = ['none', 'create', 'drop_create'] as const;

/** SQL output settings of a table: INSERT statements, optionally preceded by CREATE TABLE. */
export interface SqlOptions {
	/** One of SQL_DIALECTS — decides quoting, literals, type names and batch limits. */
	dialect: string;
	/**
	 * Name of the table in the script, as a template with the file name's
	 * `{…}` variables; dots separate schema and table. Empty -> the table's own
	 * schema and name.
	 */
	tableName: string;
	/** One of SQL_CREATE_MODES: only fill the table, create it first, or drop and create it. */
	createTable: string;
	/** Write primary key and unique constraints into CREATE TABLE (and foreign keys into the load script). */
	constraints: boolean;
	/** Records per INSERT statement; 0 uses what suits the dialect. */
	batchSize: number;
	/** Wrap the INSERT statements in one transaction. */
	transaction: boolean;
	/** Line ending: "lf" or "crlf". */
	lineEnding: string;
	/** File encoding, e.g. "utf-8". */
	encoding: string;
}

/** Compressions a Parquet file can be written with. */
export const PARQUET_COMPRESSIONS = ['snappy', 'zstd', 'gzip', 'none'] as const;

/** Resolutions a Parquet timestamp can be stored in. */
export const PARQUET_TIMESTAMP_UNITS = ['us', 'ms', 'ns'] as const;

/** Parquet output settings of a table (written via pyarrow, see python/generate.py). */
export interface ParquetOptions {
	/** One of PARQUET_COMPRESSIONS. */
	compression: string;
	/** One of PARQUET_TIMESTAMP_UNITS — microseconds are what the common loaders read. */
	timestampUnit: string;
	/**
	 * Decimal places of `decimal` columns as typed: with a number they are
	 * written as exact decimals of that scale, empty as floating point numbers.
	 */
	decimalScale: string;
}

/** Output settings of a table: file name (with `{…}` variables) and file-type configuration. */
export interface OutputConfig {
	/**
	 * File name without extension, as a template with `{…}` variables —
	 * constant text plus dynamic parts such as `{date}`, `{timestamp}` or
	 * `{column:name}` (that column's value from the first generated record),
	 * see FILE_NAME_VARIABLES. Empty -> `schema_name` at run time.
	 */
	fileName: string;
	/** Output file type, one of OUTPUT_FORMATS. */
	format: string;
	/**
	 * The values this table sets for the parameters of its custom file
	 * generator (`format = "custom:<name>"`, see FileGeneratorFile.parameters),
	 * by parameter name and as typed — the counterpart of a column's
	 * `generator_params`. Empty for every other file type.
	 */
	params: Record<string, string>;
	csv: CsvOptions;
	xlsx: XlsxOptions;
	json: JsonOptions;
	xml: XmlOptions;
	fixed: FixedOptions;
	sql: SqlOptions;
	parquet: ParquetOptions;
}

/** Built-in file name variables (`{…}`) that a generator run resolves while writing. */
export const FILE_NAME_VARIABLES = ['date', 'time', 'datetime', 'timestamp', 'schema', 'table', 'records'] as const;

/** Output configuration used for newly created tables. */
export function createDefaultOutput(): OutputConfig {
	return {
		fileName: '',
		format: 'csv',
		params: {},
		csv: {
			delimiter: ';',
			quoteAll: true,
			decimal: '.',
			dateFormat: '%Y-%m-%d',
			datetimeFormat: '%Y-%m-%d %H:%M:%S',
			includeHeader: true,
			encoding: 'utf-8',
			lineEnding: '',
			nullToken: '',
			boolTrue: 'True',
			boolFalse: 'False',
		},
		xlsx: createDefaultXlsxOptions(),
		json: createDefaultJsonOptions(),
		xml: createDefaultXmlOptions(),
		fixed: createDefaultFixedOptions(),
		sql: createDefaultSqlOptions(),
		parquet: createDefaultParquetOptions(),
	};
}

/** SQL defaults — plain INSERT statements in the neutral dialect, the table left as it is. */
export function createDefaultSqlOptions(): SqlOptions {
	return {
		dialect: 'ansi',
		tableName: '',
		createTable: 'none',
		constraints: true,
		batchSize: 0,
		transaction: false,
		lineEnding: 'lf',
		encoding: 'utf-8',
	};
}

/** Parquet defaults — snappy compression, timestamps in microseconds, decimals as floating point numbers. */
export function createDefaultParquetOptions(): ParquetOptions {
	return { compression: 'snappy', timestampUnit: 'us', decimalScale: '' };
}

/** Fixed-length defaults — space-padded, left-aligned, LF line endings. */
export function createDefaultFixedOptions(): FixedOptions {
	return {
		includeHeader: false,
		truncate: true,
		lineEnding: 'lf',
		dateFormat: '%Y%m%d',
		datetimeFormat: '%Y%m%d%H%M%S',
		decimal: '.',
		encoding: 'utf-8',
		fields: [],
	};
}

/**
 * Names of the columns that reach the output file, in column order: every
 * named one that is not hidden. What a custom file generator is handed (see
 * FileContext.columns in python/generate.py) and so what one of its
 * `own_column` parameters can name.
 */
export function writtenColumnNames(table: { columns: { name: string; hidden?: boolean }[] }): string[] {
	return table.columns.filter((column) => !column.hidden && column.name.trim() !== '').map((column) => column.name.trim());
}

/** Width a derived fixed-length field gets — a starting point the user adjusts per field. */
export const FIXED_DEFAULT_WIDTH = 20;

/** A blank fixed-length field (used by the layout tab's "add field"). */
export function createFixedField(column = ''): FixedField {
	return { column, width: FIXED_DEFAULT_WIDTH, align: 'left', pad: ' ' };
}

/**
 * Default layout: one field per column that is written to the output file, in
 * column order. Used both by the layout tab's "derive from columns" button and
 * — in python/generate.py — whenever a table has no layout of its own.
 */
export function fixedFieldsFromColumns(columns: Column[]): FixedField[] {
	return columns
		.filter((column) => !column.hidden && column.name.trim() !== '')
		.map((column) => createFixedField(column.name.trim()));
}

/** Total record length of a fixed-length layout. */
export function fixedRecordLength(fields: FixedField[]): number {
	return fields.reduce((total, field) => total + Math.max(0, Math.trunc(field.width)), 0);
}

/** Excel defaults — the table starts at A1 with a frozen, filterable header row. */
export function createDefaultXlsxOptions(): XlsxOptions {
	return {
		sheetName: '{table}',
		startCell: 'A1',
		includeHeader: true,
		freezeHeader: true,
		autoFilter: false,
		autoFitColumns: true,
		dateFormat: '%Y-%m-%d',
		datetimeFormat: '%Y-%m-%d %H:%M:%S',
	};
}

/** JSON defaults — a bare, two-space indented array of flat record objects. */
export function createDefaultJsonOptions(): JsonOptions {
	return {
		rootName: '',
		indent: 2,
		jsonLines: false,
		asciiOnly: false,
		dateFormat: '%Y-%m-%d',
		datetimeFormat: '%Y-%m-%dT%H:%M:%S',
		encoding: 'utf-8',
		omitNulls: false,
		nodes: [],
	};
}

/** XML defaults — `<rows><row>…</row></rows>` with a declaration and two-space indentation. */
export function createDefaultXmlOptions(): XmlOptions {
	return {
		rootElement: 'rows',
		recordElement: 'row',
		indent: 2,
		declaration: true,
		dateFormat: '%Y-%m-%d',
		datetimeFormat: '%Y-%m-%dT%H:%M:%S',
		encoding: 'utf-8',
		nullHandling: 'empty',
		nodes: [],
	};
}

/** A blank structure node of the given kind (used by the schema tab's "add node"). */
export function createStructureNode(kind: StructureNodeKind = 'value', name = ''): StructureNode {
	return { name, kind, valueType: 'auto', sourceKind: 'column', source: '', children: [] };
}

/**
 * Flat default structure: one mapped leaf per column that is written to the
 * output file. Used both by the schema tab's "derive from columns" button and —
 * in python/generate.py — whenever a table has no structure of its own, so
 * switching a table to JSON/XML produces sensible output right away.
 */
export function structureFromColumns(columns: Column[], kind: StructureNodeKind = 'value'): StructureNode[] {
	return columns
		.filter((column) => !column.hidden && column.name.trim() !== '')
		.map((column) => ({
			name: column.name.trim(),
			kind,
			valueType: 'auto',
			sourceKind: 'column' as StructureSourceKind,
			source: column.name.trim(),
			children: [],
		}));
}

/**
 * Logical names of the tables a structure nests records of (`children` nodes,
 * at any depth) — what the file of the table can only be written with (see
 * Runner.embedded_tables in python/generate.py).
 */
export function embeddedTables(nodes: StructureNode[]): string[] {
	const found = new Set<string>();
	walkStructure(nodes, (node) => {
		const table = (node.table ?? '').trim();
		if (node.kind === 'children' && table !== '') {
			found.add(table);
		}
	});
	return [...found];
}

/** Depth-first walk over a structure tree, yielding every node with its path of names. */
export function walkStructure(
	nodes: StructureNode[],
	visit: (node: StructureNode, path: string[], parent: StructureNode | null) => void,
	parentPath: string[] = [],
	parent: StructureNode | null = null,
): void {
	for (const node of nodes) {
		const path = [...parentPath, node.name];
		visit(node, path, parent);
		if (node.children.length > 0) {
			walkStructure(node.children, visit, path, node);
		}
	}
}

/** A complete `.td` table definition. */
export interface Table {
	schema: string;
	name: string;
	description: string;
	/**
	 * Name of a lookup list (`.lkp`) that LEADS this table: it then gets
	 * exactly one record per list row, each row used exactly once and in list
	 * order — instead of a fixed count from the project. Every lookup generator
	 * on this table reads that same row, so a predefined list of business
	 * partner IDs becomes one record each, with all its other columns matching.
	 * Empty -> the record count comes from the project as usual.
	 */
	drivingLookup: string;
	columns: Column[];
	/**
	 * The relationships of the table (see Relation): which records its foreign
	 * keys point at, for all of them at once. Absent or empty: every foreign
	 * key points at any record of the table it references.
	 */
	relations?: Relation[];
	output: OutputConfig;
}

/** Creates a blank table, used when a new `.td` file is created. */
export function createEmptyTable(name = ''): Table {
	return { schema: '', name, description: '', drivingLookup: '', columns: [], output: createDefaultOutput() };
}

/**
 * Logical table identity `schema.name` (or just `name` if no schema is set), as
 * stored in `fk_table` — empty while the table has no name yet. Deliberately
 * free of any vscode/file system dependency so it can be used both by the
 * extension host (see table/repository.ts) and by the vscode-free checks in
 * table/validation.ts.
 */
export function logicalTableName(table: Table): string {
	const name = table.name.trim();
	if (!name) {
		return '';
	}
	const schema = table.schema.trim();
	return schema ? `${schema}.${name}` : name;
}

/**
 * What has to be unique in a table — the counterpart to Runner.unique_plan in
 * python/generate.py: the columns that must hold distinct values on their own
 * (marked unique, or the table's only primary key column), and the columns of
 * a composite primary key, of which only the combination is unique.
 */
export function uniqueColumns(table: Table): { single: Column[]; compositeKey: Column[] } {
	const keys = table.columns.filter((column) => column.pk);
	const single = table.columns.filter((column) => column.unique || (keys.length === 1 && column === keys[0]));
	return { single, compositeKey: keys.length > 1 ? keys : [] };
}

/** The relationships of a table (see Table.relations) — none for a table that has not got any. */
export function relationsOf(table: { relations?: Relation[] }): Relation[] {
	return Array.isArray(table.relations) ? table.relations : [];
}

/** How a relationship is named where it has to be told from the others: by its name, or by its position (from 1). */
export function relationLabel(relation: { name?: string }, index: number): string {
	return (relation.name ?? '').trim() || String(index + 1);
}

/**
 * The columns of a table that are foreign keys with a name — the ones a
 * relationship can say something about, in column order.
 */
export function foreignKeyColumns<T extends { name: string; fk: boolean }>(table: { columns: T[] }): T[] {
	return table.columns.filter((column) => column.fk && column.name.trim() !== '');
}

/**
 * What a relationship says about the foreign key column called `columnName`:
 * its first entry for it — a second one for the same column is ignored, and
 * reported (see validateRelations in table/validation.ts).
 */
export function relationKeyOf(relation: Relation, columnName: string): RelationKey | undefined {
	const name = columnName.trim();
	return name === '' ? undefined : (relation.keys ?? []).find((key) => key.column.trim() === name);
}

/** The conditions a relationship has for one foreign key column — none where it does not restrict it. */
export function relationConditionsOf(relation: Relation, columnName: string): FkCondition[] {
	const conditions = relationKeyOf(relation, columnName)?.conditions;
	return Array.isArray(conditions) ? conditions : [];
}

/**
 * `true` where an entry of a relationship asks for the records that are
 * missing in the referenced table to be created (see RelationKey.createMissing)
 * — never without conditions: there is nothing then for a record to be missing.
 */
export function relationCreatesMissing(key: RelationKey | undefined): boolean {
	return !!key && Array.isArray(key.conditions) && key.conditions.length > 0 && key.createMissing === true;
}

/**
 * What the relationships of a table say about one of its foreign key columns,
 * relationship by relationship: the conditions, and whether the records that
 * are missing are created. Only the relationships that restrict the column are
 * listed, each with its position in the table — none for a column that is no
 * foreign key (what is left of one that was unticked does not count).
 */
export function relationEntriesOf(
	table: { relations?: Relation[] },
	column: { name: string; fk: boolean },
): { relationIndex: number; relation: Relation; conditions: FkCondition[]; createMissing: boolean }[] {
	if (!column.fk) {
		return [];
	}
	return relationsOf(table).flatMap((relation, relationIndex) => {
		const key = relationKeyOf(relation, column.name);
		const conditions = key && Array.isArray(key.conditions) ? key.conditions : [];
		return conditions.length > 0 ? [{ relationIndex, relation, conditions, createMissing: relationCreatesMissing(key) }] : [];
	});
}

/**
 * `true` for a foreign key that is filled in afterwards (see Column.fkDeferred).
 * The flag of a column that is no foreign key (any more) does not count.
 */
export function fkDeferredOf(column: { fk: boolean; fkDeferred?: boolean }): boolean {
	return column.fk && column.fkDeferred === true;
}

/**
 * The first FK column that points at another table — the one whose cardinality
 * decides how many records the table gets (the same rule as the run's driving FK
 * column, see project/run.ts). A foreign key that is filled in afterwards is
 * passed over: the table it points at does not exist yet when the records are
 * counted.
 */
export function outgoingFkColumn(table: Table, ownLabel: string): Column | undefined {
	return table.columns.find(
		(column) => column.fk && !fkDeferredOf(column) && column.fkTable.trim() !== '' && column.fkTable.trim() !== ownLabel,
	);
}
