import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTableText, serializeTable } from './toml';
import { Column, Table, createEmptyTable, parseNullPercent, uniqueColumns } from './model';

function column(overrides: Partial<Column>): Column {
	return {
		name: 'col',
		type: 'string',
		pk: false,
		fk: false,
		fkTable: '',
		fkColumn: '',
		description: '',
		hidden: false,
		unique: false,
		nullPercent: '',
		...overrides,
	};
}

function tableWith(columns: Column[]): Table {
	return { ...createEmptyTable('orders'), schema: 'shop', columns };
}

test('the marks of a column are written only when set, in a fixed order', () => {
	const text = serializeTable(tableWith([column({ name: 'id', hidden: true, unique: true, nullPercent: '5' })]));
	assert.match(text, /\nfk = false\nhidden = true\nunique = true\nnull_percent = 5\ndescription = ""\n/);
	const read = parseTableText(text).columns[0];
	assert.deepEqual([read.hidden, read.unique, read.nullPercent], [true, true, '5']);
});

test('what has to be unique follows from the marks and the primary key', () => {
	const names = (columns: Column[]) => {
		const { single, compositeKey } = uniqueColumns(tableWith(columns));
		return [single.map((c) => c.name), compositeKey.map((c) => c.name)];
	};
	// The only key column is unique without a mark.
	assert.deepEqual(names([column({ name: 'id', pk: true }), column({ name: 'mail', unique: true }), column({ name: 'x' })]), [
		['id', 'mail'],
		[],
	]);
	// Of a composite key only the combination is unique.
	assert.deepEqual(names([column({ name: 'a', pk: true }), column({ name: 'b', pk: true }), column({ name: 'c', unique: true })]), [
		['c'],
		['a', 'b'],
	]);
});

/** The text of a table with one column of defaults: what a file looks like that uses nothing optional. */
const PLAIN = serializeTable(tableWith([column({ name: 'id' })]));

test('a table that uses nothing optional is written with the csv block only', () => {
	assert.equal(
		PLAIN,
		[
			'# Datenschmiede Tabellendefinition',
			'schema = "shop"',
			'name = "orders"',
			'description = ""',
			'',
			'[output]',
			'file_name = ""',
			'format = "csv"',
			'',
			'[output.csv]',
			'delimiter = ";"',
			'quote_all = true',
			'decimal = "."',
			'date_format = "%Y-%m-%d"',
			'datetime_format = "%Y-%m-%d %H:%M:%S"',
			'include_header = true',
			'encoding = "utf-8"',
			'',
			'[[columns]]',
			'name = "id"',
			'type = "string"',
			'pk = false',
			'fk = false',
			'description = ""',
			'',
		].join('\n'),
	);
});

const NULL_PERCENTS: [input: string, expected: number | null][] = [
	['10', 10],
	['0', 0],
	['100', 100],
	['2.5', 2.5],
	['2,5', 2.5],
	[' 7 ', 7],
	['100.1', null],
	['-1', null],
	['ten', null],
	['', null],
];

for (const [input, expected] of NULL_PERCENTS) {
	test(`parseNullPercent(${JSON.stringify(input)}) is ${expected}`, () => {
		assert.equal(parseNullPercent(input), expected);
	});
}

const NULL_PERCENT_LINES: [stored: string, line: string | null, readBack: string][] = [
	['10', 'null_percent = 10', '10'],
	['2,5', 'null_percent = 2.5', '2.5'],
	['some', 'null_percent = "some"', 'some'],
	['0', null, ''],
	['', null, ''],
];

for (const [stored, line, readBack] of NULL_PERCENT_LINES) {
	test(`a share of empty values of ${JSON.stringify(stored)} is written as ${JSON.stringify(line)}`, () => {
		const text = serializeTable(tableWith([column({ name: 'id', nullPercent: stored })]));
		assert.equal(text.includes('null_percent'), line !== null);
		if (line !== null) {
			// After `hidden`, before the description.
			assert.match(text, new RegExp(`\\nfk = false\\n${line.replace(/[.]/g, '\\.')}\\ndescription = ""\\n`));
		}
		assert.equal(parseTableText(text).columns[0].nullPercent, readBack);
	});
}

test('the later csv settings are written only where they differ from the default', () => {
	const table = tableWith([column({ name: 'id' })]);
	Object.assign(table.output.csv, { lineEnding: 'crlf', nullToken: 'NULL', boolTrue: '1', boolFalse: '0' });
	const text = serializeTable(table);
	assert.match(text, /encoding = "utf-8"\nline_ending = "crlf"\nnull_token = "NULL"\nbool_true = "1"\nbool_false = "0"\n/);
	assert.deepEqual(parseTableText(text).output.csv, table.output.csv);
});

test('a csv block from a form that predates the later settings is written like a plain one', () => {
	const table = tableWith([column({ name: 'id' })]);
	// The webview hands the block over as plain JSON, here without the new keys.
	const { delimiter, quoteAll, decimal, dateFormat, datetimeFormat, includeHeader, encoding } = table.output.csv;
	table.output.csv = { delimiter, quoteAll, decimal, dateFormat, datetimeFormat, includeHeader, encoding } as Table['output']['csv'];
	assert.equal(serializeTable(table), PLAIN);
});

test('json and xml name how they treat a missing value only when it is not the default', () => {
	const table = tableWith([column({ name: 'id' })]);
	table.output.format = 'json';
	assert.doesNotMatch(serializeTable(table), /omit_nulls/);
	table.output.json.omitNulls = true;
	assert.match(serializeTable(table), /encoding = "utf-8"\nomit_nulls = true\n/);
	assert.equal(parseTableText(serializeTable(table)).output.json.omitNulls, true);

	table.output.format = 'xml';
	assert.doesNotMatch(serializeTable(table), /null_handling/);
	table.output.xml.nullHandling = 'nil';
	assert.match(serializeTable(table), /encoding = "utf-8"\nnull_handling = "nil"\n/);
	assert.equal(parseTableText(serializeTable(table)).output.xml.nullHandling, 'nil');
});

test('the sql block is written once the file type is chosen, and read back', () => {
	const table = tableWith([column({ name: 'id' })]);
	assert.doesNotMatch(serializeTable(table), /output\.sql|output\.parquet/);

	table.output.format = 'sql';
	assert.match(
		serializeTable(table),
		/\n\[output\.sql\]\ndialect = "ansi"\ntable_name = ""\ncreate_table = "none"\nconstraints = true\nbatch_size = 0\ntransaction = false\nline_ending = "lf"\nencoding = "utf-8"\n/,
	);

	Object.assign(table.output.sql, { dialect: 'bigquery', tableName: 'staging.{table}', createTable: 'drop_create', batchSize: 250, transaction: true });
	assert.deepEqual(parseTableText(serializeTable(table)).output.sql, table.output.sql);

	// Switched back to CSV, the block stays: its settings are not the defaults.
	table.output.format = 'csv';
	assert.match(serializeTable(table), /\[output\.sql\]\ndialect = "bigquery"/);
});

test('the parquet block names the scale of decimals only when one is set', () => {
	const table = tableWith([column({ name: 'id' })]);
	table.output.format = 'parquet';
	assert.match(serializeTable(table), /\n\[output\.parquet\]\ncompression = "snappy"\ntimestamp_unit = "us"\n\n\[\[columns\]\]/);

	table.output.parquet = { compression: 'zstd', timestampUnit: 'ms', decimalScale: '4' };
	const text = serializeTable(table);
	assert.match(text, /compression = "zstd"\ntimestamp_unit = "ms"\ndecimal_scale = 4\n/);
	assert.deepEqual(parseTableText(text).output.parquet, table.output.parquet);

	// A scale that is no number is kept as text for validation.
	table.output.parquet.decimalScale = 'two';
	assert.equal(parseTableText(serializeTable(table)).output.parquet.decimalScale, 'two');
});

test('a table from a form that predates sql and parquet is written like a plain one', () => {
	const table = tableWith([column({ name: 'id' })]);
	const { fileName, format, csv, xlsx, json, xml, fixed } = table.output;
	table.output = { fileName, format, csv, xlsx, json, xml, fixed } as Table['output'];
	assert.equal(serializeTable(table), PLAIN);
});

test('unknown names of a dialect or a compression fall back to the defaults', () => {
	const text = PLAIN.replace('\n[[columns]]', '\n[output.sql]\ndialect = "Oracle"\ncreate_table = "always"\n\n[output.parquet]\ncompression = "lz4"\n\n[[columns]]');
	const output = parseTableText(text).output;
	assert.deepEqual([output.sql.dialect, output.sql.createTable, output.parquet.compression], ['ansi', 'none', 'snappy']);
});

test('unknown values of the new settings fall back to their defaults', () => {
	const text = PLAIN.replace('encoding = "utf-8"\n', 'encoding = "utf-8"\nline_ending = "cr"\n');
	assert.equal(parseTableText(text).output.csv.lineEnding, '');
});

test('the structure of a json file keeps its nesting and the order of its nodes', () => {
	const table = tableWith([column({ name: 'id' }), column({ name: 'name' })]);
	table.output.format = 'json';
	table.output.json.nodes = [
		{
			name: 'Person',
			kind: 'object',
			valueType: 'auto',
			sourceKind: 'column',
			source: '',
			children: [
				{ name: 'Tag', kind: 'value', valueType: 'string', sourceKind: 'column', source: 'id', children: [] },
				// Two siblings of one name: identity is by position.
				{ name: 'Tag', kind: 'value', valueType: 'auto', sourceKind: 'constant', source: 'fixed', children: [] },
			],
		},
		{ name: 'Name', kind: 'value', valueType: 'auto', sourceKind: 'column', source: 'name', children: [] },
	];
	assert.deepEqual(parseTableText(serializeTable(table)).output.json.nodes, table.output.json.nodes);
});

test('a structure written with name paths by the first release is still read', () => {
	const text = PLAIN.replace(
		'\n[[columns]]',
		[
			'',
			'[output.json]',
			'',
			'[[output.json.nodes]]',
			'path = ["Person"]',
			'kind = "object"',
			'',
			'[[output.json.nodes]]',
			'path = ["Person", "Name"]',
			'kind = "value"',
			'source = "id"',
			'',
			'[[columns]]',
		].join('\n'),
	);
	const nodes = parseTableText(text).output.json.nodes;
	assert.equal(nodes.length, 1);
	assert.deepEqual(
		nodes[0].children.map((node) => [node.name, node.source]),
		[['Name', 'id']],
	);
});
