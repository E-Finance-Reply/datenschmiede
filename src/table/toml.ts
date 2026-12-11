import {
	CSV_LINE_ENDINGS,
	Column,
	CsvOptions,
	FIXED_ALIGNMENTS,
	FixedAlignment,
	FixedField,
	FixedOptions,
	FkCondition,
	JsonOptions,
	OutputConfig,
	PARQUET_COMPRESSIONS,
	PARQUET_TIMESTAMP_UNITS,
	ParquetOptions,
	Relation,
	RelationKey,
	SQL_CREATE_MODES,
	SQL_DIALECTS,
	STRUCTURE_NODE_KINDS,
	STRUCTURE_SOURCE_KINDS,
	STRUCTURE_VALUE_TYPES,
	StructureNode,
	StructureNodeKind,
	StructureSourceKind,
	SqlOptions,
	Table,
	XML_NULL_HANDLINGS,
	XlsxOptions,
	XmlOptions,
	createEmptyTable,
	createDefaultFixedOptions,
	createDefaultJsonOptions,
	createDefaultOutput,
	createDefaultParquetOptions,
	createDefaultSqlOptions,
	createDefaultXlsxOptions,
	createDefaultXmlOptions,
	fkConditionConnector,
	fkDeferredOf,
	parseNullPercent,
	parseRelationShare,
	relationCreatesMissing,
	relationsOf,
} from './model';
import { parseToml, subTable, toStr, tomlString } from '../tomlUtil';
import { encodeGeneratorConfigLines, parseGeneratorConfig } from '../generator/configToml';

/** Parses the TOML text of a .td file into our table model. */
export function parseTableText(text: string): Table {
	if (!text.trim()) {
		return createEmptyTable();
	}

	const data = parseToml(text);
	const rawColumns = Array.isArray(data.columns) ? data.columns : [];
	const columns: Column[] = rawColumns.map((raw) => toColumn(raw));

	const table: Table = {
		schema: toStr(data.schema),
		name: toStr(data.name),
		description: toStr(data.description),
		drivingLookup: toStr(data.driving_lookup),
		columns,
		output: toOutput(data.output),
	};
	// Only carried where there are any, so that a table without stays what it was.
	const relations = [...toLegacyRelation(rawColumns), ...toRelations(data.relations)];
	if (relations.length > 0) {
		table.relations = relations;
	}
	return table;
}

/** `true` for what TOML reads as a table: an object that is neither a list nor a date. */
function isTomlTable(entry: unknown): boolean {
	return entry !== null && typeof entry === 'object' && !Array.isArray(entry) && !(entry instanceof Date);
}

/**
 * Reads the `[[relations]]` blocks: the relationships of the table, each with
 * its `[[relations.keys]]` — what it says about one foreign key column. An
 * entry that is no table is dropped.
 *
 * Two things earlier files could say are no longer read, and are gone the
 * next time the table is saved: a relationship's own number of records per
 * referenced record (`records` — the project alone says how many records a
 * table gets), and a fixed number of `additional_records` for the referenced
 * table (see RelationKey.createMissing for what there is instead).
 */
function toRelations(raw: unknown): Relation[] {
	if (!Array.isArray(raw)) {
		return [];
	}
	return raw.filter(isTomlTable).map((entry): Relation => {
		const relation = subTable(entry);
		const keys = Array.isArray(relation.keys) ? relation.keys : [];
		return {
			name: toStr(relation.name),
			share: toNumberText(relation.share),
			keys: keys.filter(isTomlTable).map((rawKey): RelationKey => {
				const key = subTable(rawKey);
				return {
					column: toStr(key.column),
					conditions: toFkConditions(key.conditions),
					...(key.create_missing === true ? { createMissing: true } : {}),
				};
			}),
		};
	});
}

/**
 * What a file from before the relationships tab says: there the conditions
 * stood with the foreign key column itself (`fk_conditions`), each column for
 * itself and all of them at once — which is exactly ONE relationship with an
 * entry per such column. It is read as that, and written as `[[relations]]`
 * the next time the table is saved. The fixed number of records that came
 * with them (`fk_additional_records`) is not read any more (see toRelations).
 * What an unticked foreign key had left never counted, and still does not.
 */
function toLegacyRelation(rawColumns: unknown[]): Relation[] {
	const keys: RelationKey[] = [];
	for (const raw of rawColumns) {
		const c = subTable(raw);
		const conditions = c.fk === true ? toFkConditions(c.fk_conditions) : [];
		if (conditions.length === 0) {
			continue;
		}
		keys.push({ column: toStr(c.name), conditions });
	}
	return keys.length > 0 ? [{ name: '', share: '', keys }] : [];
}

/** Reads one `[[columns]]` block; unknown or missing values fall back to defaults. */
function toColumn(raw: unknown): Column {
	const c = subTable(raw);
	const column: Column = {
		name: toStr(c.name),
		type: toStr(c.type) || 'string',
		pk: c.pk === true,
		fk: c.fk === true,
		fkTable: toStr(c.fk_table),
		fkColumn: toStr(c.fk_column),
		description: toStr(c.description),
		hidden: c.hidden === true,
		unique: c.unique === true,
		nullPercent: toNumberText(c.null_percent),
	};
	if (c.fk_deferred === true) {
		column.fkDeferred = true;
	}
	// The generator part is parsed by the generator layer itself (see
	// generator/configToml.ts).
	const generator = parseGeneratorConfig(c);
	if (generator) {
		column.generator = generator;
	}
	return column;
}

/**
 * Reads the conditions of a foreign key: an array of inline tables, one per
 * condition. A comparison that is left out is `=`; one nobody knows is kept
 * for validation to report, and so is a `connector` that is neither `and` nor
 * `or`. The first condition has nothing before it to be joined with, so what
 * it says there is dropped. An entry that is no table is dropped.
 */
function toFkConditions(raw: unknown): FkCondition[] {
	if (!Array.isArray(raw)) {
		return [];
	}
	return raw.filter(isTomlTable).map((entry, index): FkCondition => {
		const condition = subTable(entry);
		const connector = toStr(condition.connector).trim();
		const joined = connector.toLowerCase();
		return {
			column: toStr(condition.column),
			operator: toStr(condition.operator).trim() || '=',
			value: toConditionValue(condition.value),
			// `and` is what a condition is without saying so.
			...(index > 0 && joined !== '' && joined !== 'and' ? { connector: joined === 'or' ? 'or' : connector } : {}),
		};
	});
}

/**
 * The value of a condition as the text the form shows. The editor always writes
 * a string; a number, a truth value or a date written by hand is read as the
 * text it stands for.
 */
function toConditionValue(value: unknown): string {
	if (typeof value === 'string') {
		return value;
	}
	if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') {
		return String(value);
	}
	return value instanceof Date ? value.toISOString() : '';
}

/**
 * Reads the `[output]` block (missing values fall back to the defaults, see
 * createDefaultOutput). A set operation (`.tdset`, see setop/toml.ts) carries
 * the very same block.
 */
export function toOutput(raw: unknown): OutputConfig {
	const output = createDefaultOutput();
	const o = subTable(raw);
	output.fileName = toStr(o.file_name);
	output.format = toStr(o.format) || 'csv';
	output.params = toOutputParams(subTable(o.params));
	output.csv = toCsv(subTable(o.csv), output.csv);
	output.xlsx = toXlsx(subTable(o.xlsx));
	output.json = toJson(subTable(o.json));
	output.xml = toXml(subTable(o.xml));
	output.fixed = toFixed(subTable(o.fixed));
	output.sql = toSql(subTable(o.sql));
	output.parquet = toParquet(subTable(o.parquet));
	return output;
}

/**
 * Reads `[output.params]`: the values for the parameters of the table's file
 * generator, each as the text it was typed as (a number or boolean written
 * bare by hand included). Which parameters there are is known to the file
 * generator alone, so every key is kept.
 */
function toOutputParams(raw: Record<string, unknown>): Record<string, string> {
	const params: Record<string, string> = {};
	for (const [key, value] of Object.entries(raw)) {
		if (typeof value === 'string') {
			params[key] = value;
		} else if (typeof value === 'number' || typeof value === 'boolean') {
			params[key] = String(value);
		}
	}
	return params;
}

/** One of the given values as the file names it (case-insensitive); anything else is the fallback. */
function toChoice(value: unknown, choices: readonly string[], fallback: string): string {
	const text = toStr(value).trim().toLowerCase();
	return choices.includes(text) ? text : fallback;
}

/** Reads the `[output.sql]` block. */
function toSql(raw: Record<string, unknown>): SqlOptions {
	const defaults = createDefaultSqlOptions();
	return {
		dialect: toChoice(raw.dialect, SQL_DIALECTS, defaults.dialect),
		tableName: toStr(raw.table_name),
		createTable: toChoice(raw.create_table, SQL_CREATE_MODES, defaults.createTable),
		constraints: toBool(raw.constraints, defaults.constraints),
		batchSize: toInt(raw.batch_size, defaults.batchSize),
		transaction: toBool(raw.transaction, defaults.transaction),
		lineEnding: toChoice(raw.line_ending, CSV_LINE_ENDINGS, defaults.lineEnding),
		encoding: toStr(raw.encoding) || defaults.encoding,
	};
}

/** Reads the `[output.parquet]` block. */
function toParquet(raw: Record<string, unknown>): ParquetOptions {
	const defaults = createDefaultParquetOptions();
	return {
		compression: toChoice(raw.compression, PARQUET_COMPRESSIONS, defaults.compression),
		timestampUnit: toChoice(raw.timestamp_unit, PARQUET_TIMESTAMP_UNITS, defaults.timestampUnit),
		decimalScale: toNumberText(raw.decimal_scale),
	};
}

/** Reads the `[output.csv]` block. */
function toCsv(raw: Record<string, unknown>, defaults: CsvOptions): CsvOptions {
	return {
		delimiter: toStr(raw.delimiter) || defaults.delimiter,
		quoteAll: toBool(raw.quote_all, defaults.quoteAll),
		decimal: toStr(raw.decimal) || defaults.decimal,
		dateFormat: toStr(raw.date_format) || defaults.dateFormat,
		datetimeFormat: toStr(raw.datetime_format) || defaults.datetimeFormat,
		includeHeader: toBool(raw.include_header, defaults.includeHeader),
		encoding: toStr(raw.encoding) || defaults.encoding,
		lineEnding: toCsvLineEnding(raw.line_ending),
		// An empty NULL text is meaningful (nothing is written), so it is taken
		// over as written rather than falling back to the default.
		nullToken: typeof raw.null_token === 'string' ? raw.null_token : defaults.nullToken,
		boolTrue: toStr(raw.bool_true) || defaults.boolTrue,
		boolFalse: toStr(raw.bool_false) || defaults.boolFalse,
	};
}

/** A CSV line ending as the file names it; anything else means "as the system has it". */
function toCsvLineEnding(value: unknown): string {
	const lineEnding = toStr(value).trim().toLowerCase();
	return (CSV_LINE_ENDINGS as readonly string[]).includes(lineEnding) ? lineEnding : '';
}

/**
 * Reads a value that is a number in the file as the text the form shows. A
 * value that is no number is kept as it stands, so that validation can report
 * it.
 */
function toNumberText(value: unknown): string {
	if (typeof value === 'number' && Number.isFinite(value)) {
		return String(value);
	}
	return typeof value === 'string' ? value.trim() : '';
}

/** Reads the `[output.fixed]` block including its `[[output.fixed.fields]]` layout. */
function toFixed(raw: Record<string, unknown>): FixedOptions {
	const defaults = createDefaultFixedOptions();
	const rawFields = Array.isArray(raw.fields) ? raw.fields : [];
	return {
		includeHeader: toBool(raw.include_header, defaults.includeHeader),
		truncate: toBool(raw.truncate, defaults.truncate),
		lineEnding: toStr(raw.line_ending).toLowerCase() === 'crlf' ? 'crlf' : 'lf',
		dateFormat: toStr(raw.date_format) || defaults.dateFormat,
		datetimeFormat: toStr(raw.datetime_format) || defaults.datetimeFormat,
		decimal: toStr(raw.decimal) || defaults.decimal,
		encoding: toStr(raw.encoding) || defaults.encoding,
		fields: rawFields.map((entry): FixedField => {
			const field = subTable(entry);
			const align = toStr(field.align) as FixedAlignment;
			return {
				column: toStr(field.column),
				width: toInt(field.width, 0),
				align: FIXED_ALIGNMENTS.includes(align) ? align : 'left',
				// A pad character written as an empty string in the file would
				// silently shrink every field — fall back to a space.
				pad: toStr(field.pad).slice(0, 1) || ' ',
			};
		}),
	};
}

/** Reads the `[output.xlsx]` block. */
function toXlsx(raw: Record<string, unknown>): XlsxOptions {
	const defaults = createDefaultXlsxOptions();
	return {
		sheetName: typeof raw.sheet_name === 'string' ? raw.sheet_name : defaults.sheetName,
		startCell: toStr(raw.start_cell) || defaults.startCell,
		includeHeader: toBool(raw.include_header, defaults.includeHeader),
		freezeHeader: toBool(raw.freeze_header, defaults.freezeHeader),
		autoFilter: toBool(raw.auto_filter, defaults.autoFilter),
		autoFitColumns: toBool(raw.auto_fit_columns, defaults.autoFitColumns),
		dateFormat: toStr(raw.date_format) || defaults.dateFormat,
		datetimeFormat: toStr(raw.datetime_format) || defaults.datetimeFormat,
	};
}

/** Reads the `[output.json]` block including its `[[output.json.nodes]]` structure. */
function toJson(raw: Record<string, unknown>): JsonOptions {
	const defaults = createDefaultJsonOptions();
	return {
		// An empty root name is meaningful here (bare top-level array), so it is
		// taken over as written rather than falling back to the default.
		rootName: typeof raw.root_name === 'string' ? raw.root_name : defaults.rootName,
		indent: toInt(raw.indent, defaults.indent),
		jsonLines: toBool(raw.json_lines, defaults.jsonLines),
		asciiOnly: toBool(raw.ascii_only, defaults.asciiOnly),
		dateFormat: toStr(raw.date_format) || defaults.dateFormat,
		datetimeFormat: toStr(raw.datetime_format) || defaults.datetimeFormat,
		encoding: toStr(raw.encoding) || defaults.encoding,
		omitNulls: toBool(raw.omit_nulls, defaults.omitNulls),
		nodes: toStructureNodes(raw.nodes),
	};
}

/** Reads the `[output.xml]` block including its `[[output.xml.nodes]]` structure. */
function toXml(raw: Record<string, unknown>): XmlOptions {
	const defaults = createDefaultXmlOptions();
	return {
		rootElement: toStr(raw.root_element) || defaults.rootElement,
		recordElement: toStr(raw.record_element) || defaults.recordElement,
		indent: toInt(raw.indent, defaults.indent),
		declaration: toBool(raw.declaration, defaults.declaration),
		dateFormat: toStr(raw.date_format) || defaults.dateFormat,
		datetimeFormat: toStr(raw.datetime_format) || defaults.datetimeFormat,
		encoding: toStr(raw.encoding) || defaults.encoding,
		nullHandling: toXmlNullHandling(raw.null_handling),
		nodes: toStructureNodes(raw.nodes),
	};
}

/** How XML writes a missing value, as the file names it; anything else is the default "empty". */
function toXmlNullHandling(value: unknown): string {
	const handling = toStr(value).trim().toLowerCase();
	return (XML_NULL_HANDLINGS as readonly string[]).includes(handling) ? handling : 'empty';
}

/**
 * Rebuilds the structure tree from the flat `[[output.*.nodes]]` list.
 *
 * Nesting is expressed by `depth` (omitted at the root) and the list is in
 * document order, which is also the child order — so the tree is rebuilt with a
 * simple parent stack. Identity is deliberately POSITIONAL rather than by name:
 * several siblings may share one name, which is exactly how a repeating XML
 * element (`<Tag>a</Tag><Tag>b</Tag>`) is built.
 *
 * Files written by the first release of this feature instead carry a `path`
 * array of names; they are still read (their depth follows from the path
 * length) and are rewritten in the current form on the next save.
 */
function toStructureNodes(raw: unknown): StructureNode[] {
	if (!Array.isArray(raw)) {
		return [];
	}
	const roots: StructureNode[] = [];
	/** The currently open parents, indexed by their depth. */
	const parents: StructureNode[] = [];

	for (const entry of raw) {
		const node = subTable(entry);
		const path = Array.isArray(node.path) ? node.path.filter((p): p is string => typeof p === 'string') : [];
		const name = typeof node.name === 'string' ? node.name : (path[path.length - 1] ?? '');
		const depth = node.depth !== undefined ? toInt(node.depth, 0) : Math.max(0, path.length - 1);

		const kind = STRUCTURE_NODE_KINDS.includes(toStr(node.kind) as StructureNodeKind)
			? (toStr(node.kind) as StructureNodeKind)
			: 'value';
		const sourceKind = STRUCTURE_SOURCE_KINDS.includes(toStr(node.source_kind) as StructureSourceKind)
			? (toStr(node.source_kind) as StructureSourceKind)
			: 'column';
		const valueType = STRUCTURE_VALUE_TYPES.includes(toStr(node.value_type) as (typeof STRUCTURE_VALUE_TYPES)[number])
			? toStr(node.value_type)
			: 'auto';

		const built: StructureNode = { name, kind, valueType, sourceKind, source: toStr(node.source), children: [] };
		if (kind === 'children') {
			built.table = toStr(node.table);
			built.via = toStr(node.via);
		}

		// A depth that skips a level (only possible in a hand-edited file) is
		// clamped to the next open one instead of dropping the node.
		const level = Math.min(depth, parents.length);
		if (level === 0) {
			roots.push(built);
		} else {
			parents[level - 1].children.push(built);
		}
		parents.length = level;
		parents.push(built);
	}

	return roots;
}

/** Coerces an unknown TOML value to a boolean, falling back to `fallback`. */
function toBool(value: unknown, fallback: boolean): boolean {
	return typeof value === 'boolean' ? value : fallback;
}

/** Coerces an unknown TOML value to a non-negative integer, falling back to `fallback`. */
function toInt(value: unknown, fallback: number): number {
	if (typeof value === 'number' && Number.isFinite(value)) {
		return Math.max(0, Math.trunc(value));
	}
	if (typeof value === 'bigint') {
		return Math.max(0, Number(value));
	}
	return fallback;
}

/**
 * Writes our table model as TOML text.
 *
 * smol-toml's generic stringify function is deliberately not used; a lean,
 * fixed format is emitted instead: it keeps the file readable and
 * git-diff-friendly and uses a multi-line TOML string for the description where
 * needed.
 */
export function serializeTable(table: Table): string {
	const lines: string[] = [];
	lines.push('# Datenschmiede Tabellendefinition');
	lines.push(`schema = ${tomlString(table.schema)}`);
	lines.push(`name = ${tomlString(table.name)}`);
	lines.push(`description = ${tomlString(table.description)}`);
	if (table.drivingLookup.trim()) {
		// Only written when set — the table then takes its record count from the
		// list instead of the project (see Table.drivingLookup).
		lines.push(`driving_lookup = ${tomlString(table.drivingLookup.trim())}`);
	}

	// The [output] block must precede the [[columns]] tables — after them TOML
	// would read it as another key of the last column.
	lines.push(...serializeOutput(table.output));

	for (const column of table.columns) {
		lines.push('');
		lines.push('[[columns]]');
		lines.push(`name = ${tomlString(column.name)}`);
		lines.push(`type = ${tomlString(column.type || 'string')}`);
		lines.push(`pk = ${column.pk ? 'true' : 'false'}`);
		lines.push(`fk = ${column.fk ? 'true' : 'false'}`);
		if (column.fk) {
			// Only relevant (and only written) when the column really is a
			// foreign key — keeps the file clean otherwise.
			lines.push(`fk_table = ${tomlString(column.fkTable)}`);
			lines.push(`fk_column = ${tomlString(column.fkColumn)}`);
			if (fkDeferredOf(column)) {
				// Only written when set — filled in once the referenced table exists
				// (see Column.fkDeferred in the model).
				lines.push('fk_deferred = true');
			}
		}
		if (column.hidden) {
			// Only written when set — the column is generated but not carried
			// into the output file (see Column.hidden in the model).
			lines.push('hidden = true');
		}
		if (column.unique) {
			// Only written when set — the column's values must be distinct.
			lines.push('unique = true');
		}
		const nullPercent = (column.nullPercent ?? '').trim();
		const percent = parseNullPercent(nullPercent);
		if (nullPercent && percent !== 0) {
			// Only written when set — a number where it is one, otherwise as text
			// for validation to report.
			lines.push(`null_percent = ${percent !== null ? String(percent) : tomlString(nullPercent)}`);
		}
		lines.push(`description = ${tomlString(column.description)}`);
		// The generator part comes from the generator layer itself — and must
		// come last, because [columns.generator_params] opens a sub-table (see
		// generator/configToml.ts).
		lines.push(...encodeGeneratorConfigLines(column.generator, tomlString));
	}

	// The relationships come last: they name the foreign key columns above, and
	// a `[[relations]]` header ends the last column's block whatever it held.
	lines.push(...serializeRelations(relationsOf(table)));

	lines.push('');
	return lines.join('\n');
}

/**
 * Writes the relationships of a table as `[[relations]]` blocks, each followed
 * by one `[[relations.keys]]` block per foreign key it restricts. An entry
 * without conditions says nothing and is not written.
 */
function serializeRelations(relations: Relation[]): string[] {
	const lines: string[] = [];
	for (const relation of relations) {
		lines.push('');
		lines.push('[[relations]]');
		lines.push(`name = ${tomlString(relation.name ?? '')}`);
		const share = (relation.share ?? '').trim();
		if (share !== '') {
			// Only written when set — a bare number where it is one, otherwise
			// as typed, so that the Problems view can still say what is wrong.
			const weight = parseRelationShare(share);
			lines.push(`share = ${weight !== null ? String(weight) : tomlString(share)}`);
		}
		for (const key of relation.keys ?? []) {
			const conditions = Array.isArray(key.conditions) ? key.conditions : [];
			if (conditions.length === 0) {
				continue;
			}
			lines.push('');
			lines.push('[[relations.keys]]');
			lines.push(`column = ${tomlString(key.column ?? '')}`);
			// One condition per line, so that changing one shows as one line of a
			// diff. An inline table has to stay on its line, hence JSON.stringify
			// for the strings (TOML's escapes are JSON's) rather than tomlString,
			// which would spread a value with a line break over several lines.
			lines.push('conditions = [');
			conditions.forEach((condition, index) => {
				// `and` is what a condition is without saying so; the first has
				// nothing before it to be joined with.
				const connector = (condition.connector ?? '').trim();
				const joined = index > 0 && connector !== '' && connector.toLowerCase() !== 'and' ? (fkConditionConnector(condition) === 'or' ? 'or' : connector) : '';
				lines.push(
					`\t{ ${joined ? `connector = ${JSON.stringify(joined)}, ` : ''}column = ${JSON.stringify(condition.column ?? '')}, operator = ${JSON.stringify(condition.operator || '=')}, value = ${JSON.stringify(condition.value ?? '')} },`,
				);
			});
			lines.push(']');
			// A run creates the records that are missing in the referenced table.
			if (relationCreatesMissing(key)) {
				lines.push('create_missing = true');
			}
		}
	}
	return lines;
}

/**
 * Writes the `[output]` block (file name + the file-type settings).
 *
 * `[output.csv]` is always written — it is the default file type and the
 * historical baseline of every existing `.td` file. The blocks of the other
 * file types are only written when they are actually in use or have been
 * changed from their defaults, so a plain CSV table keeps the same lean file it
 * has always had while a table that was configured for Excel/JSON/XML and later
 * switched back does not silently lose that configuration.
 *
 * Shared with the set operations (`.tdset`, see setop/toml.ts), whose file is
 * written the same way.
 */
export function serializeOutput(output: OutputConfig): string[] {
	const lines: string[] = [];
	lines.push('');
	lines.push('[output]');
	lines.push(`file_name = ${tomlString(output.fileName)}`);
	const format = output.format || 'csv';
	lines.push(`format = ${tomlString(format)}`);
	lines.push('');
	lines.push('[output.csv]');
	const csv: CsvOptions = output.csv;
	lines.push(`delimiter = ${tomlString(csv.delimiter)}`);
	lines.push(`quote_all = ${csv.quoteAll ? 'true' : 'false'}`);
	lines.push(`decimal = ${tomlString(csv.decimal)}`);
	lines.push(`date_format = ${tomlString(csv.dateFormat)}`);
	lines.push(`datetime_format = ${tomlString(csv.datetimeFormat)}`);
	lines.push(`include_header = ${csv.includeHeader ? 'true' : 'false'}`);
	lines.push(`encoding = ${tomlString(csv.encoding)}`);
	// The settings below came later and are only written where they differ from
	// the default — a file that never used them keeps its seven lines. (The
	// form may also hand over a block that predates them, hence the fallbacks.)
	const defaults = createDefaultOutput().csv;
	if (csv.lineEnding) {
		lines.push(`line_ending = ${tomlString(csv.lineEnding)}`);
	}
	if ((csv.nullToken ?? defaults.nullToken) !== defaults.nullToken) {
		lines.push(`null_token = ${tomlString(csv.nullToken)}`);
	}
	const boolTrue = csv.boolTrue || defaults.boolTrue;
	const boolFalse = csv.boolFalse || defaults.boolFalse;
	if (boolTrue !== defaults.boolTrue || boolFalse !== defaults.boolFalse) {
		lines.push(`bool_true = ${tomlString(boolTrue)}`);
		lines.push(`bool_false = ${tomlString(boolFalse)}`);
	}

	if (format === 'xlsx' || !isDefaultOptions(output.xlsx, createDefaultXlsxOptions())) {
		lines.push(...serializeXlsx(output.xlsx));
	}
	if (format === 'json' || !isDefaultOptions(output.json, createDefaultJsonOptions())) {
		lines.push(...serializeJson(output.json));
	}
	if (format === 'xml' || !isDefaultOptions(output.xml, createDefaultXmlOptions())) {
		lines.push(...serializeXml(output.xml));
	}
	if (format === 'fixed' || !isDefaultOptions(output.fixed, createDefaultFixedOptions())) {
		lines.push(...serializeFixed(output.fixed));
	}
	// The two below may be missing altogether in what the form hands over (a
	// form that predates them), which counts as their defaults.
	const sql = { ...createDefaultSqlOptions(), ...(output.sql ?? {}) };
	if (format === 'sql' || !isDefaultOptions(sql, createDefaultSqlOptions())) {
		lines.push(...serializeSql(sql));
	}
	const parquet = { ...createDefaultParquetOptions(), ...(output.parquet ?? {}) };
	if (format === 'parquet' || !isDefaultOptions(parquet, createDefaultParquetOptions())) {
		lines.push(...serializeParquet(parquet));
	}
	lines.push(...serializeOutputParams(output.params ?? {}));
	return lines;
}

/**
 * Writes the `[output.params]` block — the values set for the parameters of
 * the table's file generator, in the order they are held; nothing while none
 * holds a value.
 */
function serializeOutputParams(params: Record<string, string>): string[] {
	const entries = Object.entries(params).filter(([key, value]) => key.trim() !== '' && (value ?? '').trim() !== '');
	if (entries.length === 0) {
		return [];
	}
	return ['', '[output.params]', ...entries.map(([key, value]) => `${tomlKey(key)} = ${tomlString(value)}`)];
}

/** A TOML key: bare where its characters allow, quoted otherwise. */
function tomlKey(key: string): string {
	return /^[A-Za-z0-9_-]+$/.test(key) ? key : tomlString(key);
}

/** Writes the `[output.sql]` block. */
function serializeSql(sql: SqlOptions): string[] {
	return [
		'',
		'[output.sql]',
		`dialect = ${tomlString(sql.dialect || 'ansi')}`,
		`table_name = ${tomlString(sql.tableName)}`,
		`create_table = ${tomlString(sql.createTable || 'none')}`,
		`constraints = ${sql.constraints ? 'true' : 'false'}`,
		`batch_size = ${Math.max(0, Math.trunc(sql.batchSize) || 0)}`,
		`transaction = ${sql.transaction ? 'true' : 'false'}`,
		`line_ending = ${tomlString(sql.lineEnding || 'lf')}`,
		`encoding = ${tomlString(sql.encoding)}`,
	];
}

/** Writes the `[output.parquet]` block; the scale of decimals only when one is set. */
function serializeParquet(parquet: ParquetOptions): string[] {
	const scale = (parquet.decimalScale ?? '').trim();
	return [
		'',
		'[output.parquet]',
		`compression = ${tomlString(parquet.compression || 'snappy')}`,
		`timestamp_unit = ${tomlString(parquet.timestampUnit || 'us')}`,
		// A number where it is one, otherwise as text for validation to report.
		...(scale ? [`decimal_scale = ${/^\d+$/.test(scale) ? String(Number(scale)) : tomlString(scale)}`] : []),
	];
}

/** Writes the `[output.fixed]` block plus its layout as `[[output.fixed.fields]]` tables. */
function serializeFixed(fixed: FixedOptions): string[] {
	const lines = [
		'',
		'[output.fixed]',
		`include_header = ${fixed.includeHeader ? 'true' : 'false'}`,
		`truncate = ${fixed.truncate ? 'true' : 'false'}`,
		`line_ending = ${tomlString(fixed.lineEnding || 'lf')}`,
		`date_format = ${tomlString(fixed.dateFormat)}`,
		`datetime_format = ${tomlString(fixed.datetimeFormat)}`,
		`decimal = ${tomlString(fixed.decimal)}`,
		`encoding = ${tomlString(fixed.encoding)}`,
	];
	for (const field of fixed.fields) {
		lines.push('');
		lines.push('[[output.fixed.fields]]');
		lines.push(`column = ${tomlString(field.column)}`);
		lines.push(`width = ${Math.max(0, Math.trunc(field.width))}`);
		lines.push(`align = ${tomlString(field.align || 'left')}`);
		lines.push(`pad = ${tomlString(field.pad || ' ')}`);
	}
	return lines;
}

/** `true` while a file-type configuration still matches its defaults (nothing worth writing). */
function isDefaultOptions(options: unknown, defaults: unknown): boolean {
	return JSON.stringify(options) === JSON.stringify(defaults);
}

/** Writes the `[output.xlsx]` block. */
function serializeXlsx(xlsx: XlsxOptions): string[] {
	return [
		'',
		'[output.xlsx]',
		`sheet_name = ${tomlString(xlsx.sheetName)}`,
		`start_cell = ${tomlString(xlsx.startCell)}`,
		`include_header = ${xlsx.includeHeader ? 'true' : 'false'}`,
		`freeze_header = ${xlsx.freezeHeader ? 'true' : 'false'}`,
		`auto_filter = ${xlsx.autoFilter ? 'true' : 'false'}`,
		`auto_fit_columns = ${xlsx.autoFitColumns ? 'true' : 'false'}`,
		`date_format = ${tomlString(xlsx.dateFormat)}`,
		`datetime_format = ${tomlString(xlsx.datetimeFormat)}`,
	];
}

/** Writes the `[output.json]` block plus its structure as `[[output.json.nodes]]` tables. */
function serializeJson(json: JsonOptions): string[] {
	return [
		'',
		'[output.json]',
		`root_name = ${tomlString(json.rootName)}`,
		`indent = ${Math.max(0, Math.trunc(json.indent))}`,
		`json_lines = ${json.jsonLines ? 'true' : 'false'}`,
		`ascii_only = ${json.asciiOnly ? 'true' : 'false'}`,
		`date_format = ${tomlString(json.dateFormat)}`,
		`datetime_format = ${tomlString(json.datetimeFormat)}`,
		`encoding = ${tomlString(json.encoding)}`,
		// Only written when set, so that files from before this setting stay as they are.
		...(json.omitNulls ? ['omit_nulls = true'] : []),
		...serializeStructureNodes('output.json.nodes', json.nodes),
	];
}

/** Writes the `[output.xml]` block plus its structure as `[[output.xml.nodes]]` tables. */
function serializeXml(xml: XmlOptions): string[] {
	return [
		'',
		'[output.xml]',
		`root_element = ${tomlString(xml.rootElement)}`,
		`record_element = ${tomlString(xml.recordElement)}`,
		`indent = ${Math.max(0, Math.trunc(xml.indent))}`,
		`declaration = ${xml.declaration ? 'true' : 'false'}`,
		`date_format = ${tomlString(xml.dateFormat)}`,
		`datetime_format = ${tomlString(xml.datetimeFormat)}`,
		`encoding = ${tomlString(xml.encoding)}`,
		// Only written when it is not the default, for the same reason.
		...(xml.nullHandling && xml.nullHandling !== 'empty' ? [`null_handling = ${tomlString(xml.nullHandling)}`] : []),
		...serializeStructureNodes('output.xml.nodes', xml.nodes),
	];
}

/**
 * Writes the structure tree as a FLAT list of array-of-tables entries in
 * document order, each carrying its nesting `depth` (omitted at the root). A
 * nested TOML representation would need one table header per level and could
 * not preserve the child order.
 *
 * The depth is written rather than a path of names on purpose: several siblings
 * may share one name — that is how a repeating XML element is built — and a
 * name path could not tell them apart (see toStructureNodes).
 */
function serializeStructureNodes(header: string, nodes: StructureNode[], depth = 0): string[] {
	const lines: string[] = [];
	for (const node of nodes) {
		lines.push('');
		lines.push(`[[${header}]]`);
		lines.push(`name = ${tomlString(node.name)}`);
		lines.push(`kind = ${tomlString(node.kind)}`);
		if (depth > 0) {
			lines.push(`depth = ${depth}`);
		}
		if (node.kind === 'value' || node.kind === 'attribute') {
			// Only leaves carry a value type and a mapping — objects and arrays
			// are pure structure.
			lines.push(`value_type = ${tomlString(node.valueType || 'auto')}`);
			lines.push(`source_kind = ${tomlString(node.sourceKind || 'column')}`);
			lines.push(`source = ${tomlString(node.source)}`);
		}
		if (node.kind === 'children') {
			// Whose records are nested here, and by which foreign key they belong.
			lines.push(`table = ${tomlString(node.table ?? '')}`);
			lines.push(`via = ${tomlString(node.via ?? '')}`);
		}
		lines.push(...serializeStructureNodes(header, node.children, depth + 1));
	}
	return lines;
}

/**
 * 0-based line of the `[output]` table in the raw text (0 when it is missing) —
 * where the diagnostics place problems that concern the output configuration
 * rather than a single column.
 */
export function findOutputLine(text: string): number {
	const lines = text.split('\n');
	const index = lines.findIndex((line) => /^\s*\[output\]/.test(line));
	return index >= 0 ? index : 0;
}

/**
 * 0-based line of one value in the `[output.params]` block — where the
 * diagnostics place a problem with that parameter of the file generator.
 * `null` while the block does not set it (a mandatory parameter without a
 * value, say).
 */
export function findOutputParamLine(text: string, paramName: string): number | null {
	const lines = text.split('\n');
	const start = lines.findIndex((line) => /^\s*\[output\.params\]/.test(line));
	if (start < 0) {
		return null;
	}
	for (let i = start + 1; i < lines.length; i++) {
		if (/^\s*\[/.test(lines[i])) {
			break;
		}
		const key = /^\s*(?:"((?:[^"\\]|\\.)*)"|([A-Za-z0-9_-]+))\s*=/.exec(lines[i]);
		if (key && (key[2] ?? key[1]) === paramName) {
			return i;
		}
	}
	return null;
}

/**
 * 0-based line of the table's own `name` entry — the one before the first TOML
 * section, so a column's `name` inside `[[columns]]` cannot be mistaken for it.
 * Falls back to the first line when there is none.
 */
export function findTableNameLine(lines: string[]): number {
	for (let index = 0; index < lines.length; index++) {
		if (/^\s*\[/.test(lines[index])) {
			break;
		}
		if (/^\s*name\s*=/.test(lines[index])) {
			return index;
		}
	}
	return 0;
}

/**
 * A line that is the header of a TOML table (`[output]`, `[[columns]]`) and
 * nothing else — unlike a line of a multi-line text that merely starts with a
 * bracket, such as a link at the beginning of a description's line.
 */
const TABLE_HEADER = /^\s*\[\[?[^\[\]]+\]\]?\s*(#.*)?$/;

/** Line position of a `[[columns]]` table in the raw text, used for diagnostics. */
export interface ColumnLineInfo {
	/** 0-based line of the `[[columns]]` marker itself. */
	columnsLine: number;
	/** 0-based line of the `name` entry inside that table, if present. */
	nameLine: number | null;
}

/**
 * Determines the line position of every `[[columns]]` table in the raw text (in
 * document order, matching the order of `Table.columns`). smol-toml only
 * reports a position for parse *errors*, never for individual values — hence
 * this simple line-based scan, which the extension host's diagnostics use to
 * place messages at the right spot.
 */
export function findColumnLineInfo(text: string): ColumnLineInfo[] {
	const lines = text.split('\n');
	const result: ColumnLineInfo[] = [];
	let current: ColumnLineInfo | null = null;

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (/^\s*\[\[columns\]\]\s*(#.*)?$/.test(line)) {
			current = { columnsLine: i, nameLine: null };
			result.push(current);
			continue;
		}
		if (TABLE_HEADER.test(line)) {
			// From here on keys (including `name`) belong to another table — the
			// parameter sub-table of the column, or what follows the columns
			// (the relationships) — and no longer to the column itself.
			current = null;
			continue;
		}
		if (current && current.nameLine === null && /^\s*name\s*=/.test(line)) {
			current.nameLine = i;
		}
	}

	return result;
}

/** Line position of a `[[relations]]` table in the raw text, used for diagnostics. */
export interface RelationLineInfo {
	/** 0-based line of the `[[relations]]` marker itself. */
	relationLine: number;
	/** 0-based line of its `share` entry, if present. */
	shareLine: number | null;
	/** 0-based line of every `[[relations.keys]]` marker below it, in document order (as in `Relation.keys` as read). */
	keyLines: number[];
}

/**
 * Determines the line position of every `[[relations]]` table in the raw text,
 * in document order — for a file as the editor writes it that is the order of
 * `Table.relations` (see findColumnLineInfo for why this is a scan of lines).
 */
export function findRelationLineInfo(text: string): RelationLineInfo[] {
	const lines = text.split('\n');
	const result: RelationLineInfo[] = [];
	let current: RelationLineInfo | null = null;
	/** `true` while the lines read belong to the relationship itself rather than to one of its entries. */
	let own = false;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (/^\s*\[\[relations\]\]\s*(#.*)?$/.test(line)) {
			current = { relationLine: i, shareLine: null, keyLines: [] };
			result.push(current);
			own = true;
		} else if (/^\s*\[\[relations\.keys\]\]\s*(#.*)?$/.test(line)) {
			current?.keyLines.push(i);
			own = false;
		} else if (TABLE_HEADER.test(line)) {
			current = null;
			own = false;
		} else if (current && own && current.shareLine === null && /^\s*share\s*=/.test(line)) {
			current.shareLine = i;
		}
	}
	return result;
}
