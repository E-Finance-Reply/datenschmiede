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

// The conditions of a foreign key: one inline table per line, right after fk_column.

function foreignKey(overrides: Partial<Column> = {}): Column {
	return column({ name: 'customer', fk: true, fkTable: 'shop.customers', fkColumn: 'id', generator: { id: 'foreign-key', params: {} }, ...overrides });
}

test('the conditions of a foreign key are written after its column, one per line, and read back', () => {
	const fkConditions = [
		{ column: 'status', operator: '=', value: 'aktiv' },
		{ column: 'land', operator: 'in', value: 'DE, AT' },
		{ column: 'gekuendigt', operator: '=', value: '' },
	];
	const text = serializeTable(tableWith([foreignKey({ fkConditions })]));
	assert.ok(
		text.includes(
			[
				'fk_column = "id"',
				'fk_conditions = [',
				'\t{ column = "status", operator = "=", value = "aktiv" },',
				'\t{ column = "land", operator = "in", value = "DE, AT" },',
				'\t{ column = "gekuendigt", operator = "=", value = "" },',
				']',
				'',
			].join('\n'),
		),
		text,
	);
	const read = parseTableText(text);
	assert.deepEqual(read.columns[0].fkConditions, fkConditions);
	// Written again it is the same file.
	assert.equal(serializeTable(read), text);
	// The rest of the column follows; its generator still closes the block.
	assert.ok(text.endsWith('\n]\ndescription = ""\ngenerator = "foreign-key"\n'), text);
});

test('a foreign key without conditions is written as before, and a column that is none keeps none', () => {
	const plain = serializeTable(tableWith([foreignKey()]));
	assert.ok(!plain.includes('fk_conditions'));
	assert.equal(serializeTable(tableWith([foreignKey({ fkConditions: [] })])), plain);
	assert.equal(parseTableText(plain).columns[0].fkConditions, undefined);
	// Conditions left on a column whose reference was taken away are not written.
	const former = column({ name: 'customer', fkConditions: [{ column: 'status', operator: '=', value: 'aktiv' }] });
	assert.ok(!serializeTable(tableWith([former])).includes('fk_conditions'));
});

test('a value with quotes, a backslash or a tab survives being written and read', () => {
	const fkConditions = [{ column: 'note', operator: '!=', value: 'say "no"\\now\tor never, {x} = [1]' }];
	const text = serializeTable(tableWith([foreignKey({ fkConditions })]));
	assert.deepEqual(parseTableText(text).columns[0].fkConditions, fkConditions);
});

test('conditions written by hand are read forgivingly', () => {
	const text = serializeTable(tableWith([foreignKey()])).replace(
		'fk_column = "id"\n',
		[
			'fk_column = "id"',
			'fk_conditions = [',
			'\t{ column = "status", value = "aktiv" },',
			'\t{ column = "stufe", operator = ">=", value = 3 },',
			'\t{ column = "aktiv", operator = "=", value = true },',
			'\t"not a condition",',
			']',
			'',
		].join('\n'),
	);
	assert.deepEqual(parseTableText(text).columns[0].fkConditions, [
		// Without an operator a condition is an equality.
		{ column: 'status', operator: '=', value: 'aktiv' },
		// A number or a truth value is taken as the text it reads as.
		{ column: 'stufe', operator: '>=', value: '3' },
		{ column: 'aktiv', operator: '=', value: 'true' },
	]);
});

// The number of records a foreign key adds to the table it points at: one line below its conditions.

test('the number of additional records follows the conditions and is read back', () => {
	const fkConditions = [{ column: 'status', operator: '=', value: 'aktiv' }];
	const text = serializeTable(tableWith([foreignKey({ fkConditions, fkAdditionalRecords: ' 25 ' })]));
	assert.ok(text.includes('\t{ column = "status", operator = "=", value = "aktiv" },\n]\nfk_additional_records = 25\ndescription = ""\n'), text);
	const read = parseTableText(text);
	assert.equal(read.columns[0].fkAdditionalRecords, '25');
	assert.equal(serializeTable(read), text);
});

test('a number of additional records that is none is kept as typed, so that it can be reported', () => {
	const fkConditions = [{ column: 'status', operator: '=', value: 'aktiv' }];
	for (const typed of ['viele', '2.5', '-3', '1e3']) {
		const text = serializeTable(tableWith([foreignKey({ fkConditions, fkAdditionalRecords: typed })]));
		assert.ok(text.includes(`fk_additional_records = ${JSON.stringify(typed)}\n`), text);
		assert.equal(parseTableText(text).columns[0].fkAdditionalRecords, typed);
	}
	// Leading zeros are no TOML number: the same number is written without them.
	assert.ok(serializeTable(tableWith([foreignKey({ fkConditions, fkAdditionalRecords: '007' })])).includes('fk_additional_records = 7\n'));
});

test('without conditions there is nothing for additional records to meet: the number is not written', () => {
	const plain = serializeTable(tableWith([foreignKey()]));
	assert.equal(serializeTable(tableWith([foreignKey({ fkAdditionalRecords: '25' })])), plain);
	assert.equal(serializeTable(tableWith([foreignKey({ fkConditions: [], fkAdditionalRecords: '25' })])), plain);
	assert.equal(serializeTable(tableWith([foreignKey({ fkConditions: [{ column: 'status', operator: '=', value: 'x' }], fkAdditionalRecords: '  ' })])).includes('fk_additional_records'), false);
	assert.equal(parseTableText(plain).columns[0].fkAdditionalRecords, undefined);
	// Left on a column whose reference was taken away, it is not written either.
	const former = column({ name: 'customer', fkConditions: [{ column: 'status', operator: '=', value: 'x' }], fkAdditionalRecords: '25' });
	assert.ok(!serializeTable(tableWith([former])).includes('fk_additional_records'));
});

// A foreign key that is filled in afterwards (two tables that reference each other): one line below fk_column.

test('a foreign key that is filled in afterwards says so right after its column, and is read back', () => {
	const text = serializeTable(tableWith([foreignKey({ fkDeferred: true })]));
	assert.ok(text.includes('fk_table = "shop.customers"\nfk_column = "id"\nfk_deferred = true\ndescription = ""\n'), text);
	const read = parseTableText(text);
	assert.equal(read.columns[0].fkDeferred, true);
	assert.equal(serializeTable(read), text);
});

test('the line about filling in afterwards comes before the conditions and what follows them', () => {
	const fkConditions = [{ column: 'status', operator: '=', value: 'aktiv' }];
	const text = serializeTable(tableWith([foreignKey({ fkDeferred: true, fkConditions, fkAdditionalRecords: '25' })]));
	assert.ok(
		text.includes(
			'fk_column = "id"\nfk_deferred = true\nfk_conditions = [\n\t{ column = "status", operator = "=", value = "aktiv" },\n]\nfk_additional_records = 25\n',
		),
		text,
	);
	const read = parseTableText(text);
	assert.equal(read.columns[0].fkDeferred, true);
	assert.deepEqual(read.columns[0].fkConditions, fkConditions);
	assert.equal(serializeTable(read), text);
});

test('a foreign key that is not filled in afterwards is written as before', () => {
	const plain = serializeTable(tableWith([foreignKey()]));
	assert.ok(!plain.includes('fk_deferred'));
	assert.equal(serializeTable(tableWith([foreignKey({ fkDeferred: false })])), plain);
	assert.equal(parseTableText(plain).columns[0].fkDeferred, undefined);
	// Only `true` switches it on: anything else written by hand does not.
	for (const written of ['false', '"true"', '1']) {
		const edited = plain.replace('fk_column = "id"\n', `fk_column = "id"\nfk_deferred = ${written}\n`);
		assert.ok(edited.includes(`fk_deferred = ${written}\n`), written);
		assert.equal(parseTableText(edited).columns[0].fkDeferred, undefined, written);
		assert.equal(serializeTable(parseTableText(edited)), plain, written);
	}
});

test('left on a column that is no foreign key, the mark is not written', () => {
	const former = column({ name: 'customer', fkDeferred: true });
	assert.ok(!serializeTable(tableWith([former])).includes('fk_deferred'));
	assert.equal(serializeTable(tableWith([former])), serializeTable(tableWith([column({ name: 'customer' })])));
});
