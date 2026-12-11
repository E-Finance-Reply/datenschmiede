import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findRelationLineInfo, parseTableText, serializeTable } from './toml';
import { Column, FkCondition, Relation, RelationKey, Table, createEmptyTable, fkConditionAlternatives, fkConditionsText, parseNullPercent, uniqueColumns } from './model';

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

// The relationships of a table: `[[relations]]` blocks after the columns, each with one `[[relations.keys]]` per foreign key it restricts.

function foreignKey(overrides: Partial<Column> = {}): Column {
	return column({ name: 'customer', fk: true, fkTable: 'shop.customers', fkColumn: 'id', generator: { id: 'foreign-key', params: {} }, ...overrides });
}

/** A table with the foreign key `customer` and the given relationships. */
function related(relations: Relation[], columns: Column[] = [foreignKey()]): Table {
	return { ...tableWith(columns), relations };
}

/** One relationship that has conditions for `customer`. */
function restricted(conditions: FkCondition[], extra: Partial<RelationKey> = {}, relation: Partial<Relation> = {}): Relation {
	return { name: '', share: '', keys: [{ column: 'customer', conditions, ...extra }], ...relation };
}

test('a relationship is written after the columns, one condition per line, and read back', () => {
	const conditions = [
		{ column: 'status', operator: '=', value: 'aktiv' },
		{ column: 'land', operator: 'in', value: 'DE, AT' },
		{ column: 'gekuendigt', operator: '=', value: '' },
	];
	const text = serializeTable(related([restricted(conditions, {}, { name: 'Aktive' })]));
	assert.ok(
		text.endsWith(
			[
				'generator = "foreign-key"',
				'',
				'[[relations]]',
				'name = "Aktive"',
				'',
				'[[relations.keys]]',
				'column = "customer"',
				'conditions = [',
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
	assert.deepEqual(read.relations, [restricted(conditions, {}, { name: 'Aktive' })]);
	// Written again it is the same file.
	assert.equal(serializeTable(read), text);
});

test('a table without relationships is written as before, and reads as having none', () => {
	const plain = serializeTable(tableWith([foreignKey()]));
	assert.ok(!plain.includes('relations'));
	assert.equal(serializeTable(related([])), plain);
	assert.equal(parseTableText(plain).relations, undefined);
});

test('several relationships keep their order, their names and their entries per foreign key', () => {
	const relations: Relation[] = [
		{
			name: 'DE',
			share: '70',
			keys: [
				{ column: 'customer', conditions: [{ column: 'land', operator: '=', value: 'DE' }] },
				{ column: 'product', conditions: [{ column: 'markt', operator: '=', value: 'DE' }] },
			],
		},
		{ name: 'AT', share: '20', keys: [{ column: 'customer', conditions: [{ column: 'land', operator: '=', value: 'AT' }] }] },
		// One that restricts nothing still is a relationship: it takes its share of the records.
		{ name: '', share: '10', keys: [] },
	];
	const columns = [foreignKey(), foreignKey({ name: 'product', fkTable: 'shop.products' })];
	const text = serializeTable(related(relations, columns));
	assert.equal(text.match(/^\[\[relations\]\]$/gm)?.length, 3);
	assert.equal(text.match(/^\[\[relations\.keys\]\]$/gm)?.length, 3);
	assert.ok(text.includes('[[relations]]\nname = "AT"\nshare = 20\n'), text);
	assert.ok(text.endsWith('\n[[relations]]\nname = ""\nshare = 10\n'), text);
	const read = parseTableText(text);
	assert.deepEqual(read.relations, relations);
	assert.equal(serializeTable(read), text);
});

test('the share of a relationship is a bare number where it is one, and kept as typed otherwise', () => {
	const shared = (typed: string) => serializeTable(related([restricted([{ column: 'status', operator: '=', value: 'x' }], {}, { share: typed })]));
	assert.ok(shared(' 70 ').includes('[[relations]]\nname = ""\nshare = 70\n'));
	assert.ok(shared('0').includes('share = 0\n'));
	// A comma is read as the decimal point it is typed as, and leading zeros are no TOML number.
	assert.ok(shared('2,5').includes('share = 2.5\n'));
	assert.ok(shared('007').includes('share = 7\n'));
	assert.ok(shared('viel').includes('share = "viel"\n'));
	assert.ok(shared('-3').includes('share = "-3"\n'));
	assert.ok(!shared('  ').includes('share'));
	for (const [typed, read] of [['70', '70'], ['2,5', '2.5'], ['viel', 'viel']]) {
		assert.equal(parseTableText(shared(typed)).relations?.[0].share, read);
	}
});

test('a number of records a relationship set for itself is not read any more, and gone with the next save', () => {
	const text = `${serializeTable(tableWith([foreignKey()]))}\n[[relations]]\nname = "DE"\nrecords = "0..3"\n`;
	const read = parseTableText(text);
	assert.deepEqual(read.relations, [{ name: 'DE', share: '', keys: [] }]);
	assert.ok(!serializeTable(read).includes('records'));
});

test('conditions are joined by "and" unless they say "or", which is written and read back', () => {
	const conditions: FkCondition[] = [
		{ column: 'status', operator: '=', value: 'aktiv' },
		{ column: 'land', operator: '=', value: 'DE' },
		{ column: 'vip', operator: '=', value: 'true', connector: 'or' },
	];
	const text = serializeTable(related([restricted(conditions)]));
	assert.ok(
		text.includes(
			[
				'\t{ column = "status", operator = "=", value = "aktiv" },',
				'\t{ column = "land", operator = "=", value = "DE" },',
				'\t{ connector = "or", column = "vip", operator = "=", value = "true" },',
			].join('\n'),
		),
		text,
	);
	const read = parseTableText(text);
	assert.deepEqual(read.relations?.[0].keys[0].conditions, conditions);
	assert.equal(serializeTable(read), text);
	assert.equal(fkConditionsText(conditions), 'status = aktiv and land = DE or vip = true');
	assert.deepEqual(
		fkConditionAlternatives(conditions).map((alternative) => alternative.map((condition) => condition.column)),
		[['status', 'land'], ['vip']],
	);
});

test('a connector is normalized: "and" and the one of the first condition are not written, an unknown one is kept', () => {
	const conditions: FkCondition[] = [
		{ column: 'a', operator: '=', value: '1', connector: 'or' },
		{ column: 'b', operator: '=', value: '2', connector: 'AND' },
		{ column: 'c', operator: '=', value: '3', connector: ' Or ' },
		{ column: 'd', operator: '=', value: '4', connector: 'xor' },
	];
	const read = parseTableText(serializeTable(related([restricted(conditions)])));
	assert.deepEqual(read.relations?.[0].keys[0].conditions, [
		{ column: 'a', operator: '=', value: '1' },
		{ column: 'b', operator: '=', value: '2' },
		{ column: 'c', operator: '=', value: '3', connector: 'or' },
		// Kept, so that the Problems view can say what is wrong with it.
		{ column: 'd', operator: '=', value: '4', connector: 'xor' },
	]);
});

test('a value with quotes, a backslash or a tab survives being written and read', () => {
	const conditions = [{ column: 'note', operator: '!=', value: 'say "no"\\now\tor never, {x} = [1]' }];
	const text = serializeTable(related([restricted(conditions)]));
	assert.deepEqual(parseTableText(text).relations?.[0].keys[0].conditions, conditions);
});

test('relationships written by hand are read forgivingly', () => {
	const text = [
		serializeTable(tableWith([foreignKey()])),
		'[[relations]]',
		'share = "2"',
		'',
		'[[relations.keys]]',
		'column = "customer"',
		'conditions = [',
		'\t{ column = "status", value = "aktiv" },',
		'\t{ column = "stufe", operator = ">=", value = 3 },',
		'\t{ column = "aktiv", operator = "=", value = true },',
		'\t"not a condition",',
		']',
		'create_missing = "yes"',
		'',
	].join('\n');
	assert.deepEqual(parseTableText(text).relations, [
		{
			// Without a name it has none, and a share written as a text is the number it reads as.
			name: '',
			share: '2',
			keys: [
				{
					column: 'customer',
					conditions: [
						// Without an operator a condition is an equality.
						{ column: 'status', operator: '=', value: 'aktiv' },
						// A number or a truth value is taken as the text it reads as.
						{ column: 'stufe', operator: '>=', value: '3' },
						{ column: 'aktiv', operator: '=', value: 'true' },
					],
					// Only `true` asks for missing records.
				},
			],
		},
	]);
});

test('an entry without conditions says nothing and is not written', () => {
	const plain = serializeTable(related([{ name: 'x', share: '', keys: [] }]));
	assert.equal(serializeTable(related([{ name: 'x', share: '', keys: [{ column: 'customer', conditions: [] }] }])), plain);
	// ...and neither is the tick it may still carry: there is nothing for a record to be missing.
	assert.equal(serializeTable(related([{ name: 'x', share: '', keys: [{ column: 'customer', conditions: [], createMissing: true }] }])), plain);
	assert.ok(!plain.includes('relations.keys'));
});

// Whether an entry has the records it is missing created in the table its foreign key points at: one line below its conditions.

test('creating missing records follows the conditions and is read back', () => {
	const conditions = [{ column: 'status', operator: '=', value: 'aktiv' }];
	const text = serializeTable(related([restricted(conditions, { createMissing: true })]));
	assert.ok(text.endsWith('\t{ column = "status", operator = "=", value = "aktiv" },\n]\ncreate_missing = true\n'), text);
	const read = parseTableText(text);
	assert.equal(read.relations?.[0].keys[0].createMissing, true);
	assert.equal(serializeTable(read), text);
});

test('an entry that does not ask for missing records says nothing about them', () => {
	const conditions = [{ column: 'status', operator: '=', value: 'aktiv' }];
	const plain = serializeTable(related([restricted(conditions)]));
	assert.ok(!plain.includes('create_missing'));
	assert.equal(serializeTable(related([restricted(conditions, { createMissing: false })])), plain);
	assert.equal(parseTableText(`${plain}create_missing = false\n`).relations?.[0].keys[0].createMissing, undefined);
});

test('a fixed number of additional records is not read any more, and gone with the next save', () => {
	const conditions = [{ column: 'status', operator: '=', value: 'aktiv' }];
	const text = `${serializeTable(related([restricted(conditions)]))}additional_records = 25\n`;
	const read = parseTableText(text);
	// Nothing is created until the box is ticked by hand.
	assert.deepEqual(read.relations, [restricted(conditions)]);
	assert.ok(!serializeTable(read).includes('additional_records'));
});

// A file from before the relationships: the conditions stood with the foreign key column.

const LEGACY = [
	'schema = "shop"',
	'name = "orders"',
	'',
	'[[columns]]',
	'name = "customer"',
	'type = "integer"',
	'pk = false',
	'fk = true',
	'fk_table = "shop.customers"',
	'fk_column = "id"',
	'fk_conditions = [',
	'\t{ column = "status", operator = "=", value = "aktiv" },',
	'\t{ column = "land", operator = "in", value = "DE, AT" },',
	']',
	'fk_additional_records = 25',
	'description = ""',
	'generator = "foreign-key"',
	'',
	'[[columns]]',
	'name = "product"',
	'type = "integer"',
	'pk = false',
	'fk = true',
	'fk_table = "shop.products"',
	'fk_column = "id"',
	'fk_conditions = [',
	'\t{ column = "markt", operator = "=", value = "DE" },',
	']',
	'description = ""',
	'generator = "foreign-key"',
	'',
	'[[columns]]',
	'name = "former"',
	'type = "integer"',
	'pk = false',
	'fk = false',
	'fk_conditions = [',
	'\t{ column = "x", operator = "=", value = "1" },',
	']',
	'description = ""',
	'',
].join('\n');

test('conditions that stood with the foreign key columns are read as one relationship', () => {
	const read = parseTableText(LEGACY);
	assert.deepEqual(read.relations, [
		{
			name: '',
			share: '',
			keys: [
				{
					column: 'customer',
					// The fixed number of records that came with them (`fk_additional_records`) is not read any more.
					conditions: [
						{ column: 'status', operator: '=', value: 'aktiv' },
						{ column: 'land', operator: 'in', value: 'DE, AT' },
					],
				},
				// What an unticked foreign key had left never counted; `former` is not among them.
				{ column: 'product', conditions: [{ column: 'markt', operator: '=', value: 'DE' }] },
			],
		},
	]);
});

test('such a file is written with a relationship the next time, and reads the same from then on', () => {
	const read = parseTableText(LEGACY);
	const text = serializeTable(read);
	assert.ok(!text.includes('fk_conditions') && !text.includes('additional_records') && !text.includes('create_missing'), text);
	assert.equal(text.match(/^\[\[relations\]\]$/gm)?.length, 1);
	const again = parseTableText(text);
	assert.deepEqual(again.relations, read.relations);
	assert.equal(serializeTable(again), text);
});

test('a relationship of its own follows the one read from the columns', () => {
	const text = `${LEGACY}\n[[relations]]\nname = "second"\n`;
	assert.deepEqual(parseTableText(text).relations?.map((relation) => relation.name), ['', 'second']);
});

// Where the blocks are in the text, for the Problems view.

test('the lines of the relationships are found, also next to a description that looks like a block', () => {
	const table = related([
		restricted([{ column: 'status', operator: '=', value: 'aktiv' }], {}, { name: 'a', share: '2' }),
		{ name: 'b', share: '', keys: [] },
	]);
	table.columns[0].description = 'see\n[the docs](docs.md)\n[[relations]] is how it is written';
	const text = serializeTable(table);
	const lines = text.split('\n');
	const found = findRelationLineInfo(text);
	assert.equal(found.length, 2);
	assert.equal(lines[found[0].relationLine], '[[relations]]');
	assert.equal(lines[found[0].shareLine ?? -1], 'share = 2');
	assert.deepEqual(found[0].keyLines.map((line) => lines[line]), ['[[relations.keys]]']);
	assert.equal(lines[found[1].relationLine], '[[relations]]');
	assert.equal(found[1].shareLine, null);
	assert.deepEqual(found[1].keyLines, []);
	assert.ok(found[0].relationLine < found[1].relationLine);
});

// A foreign key that is filled in afterwards (two tables that reference each other): one line below fk_column.

test('a foreign key that is filled in afterwards says so right after its column, and is read back', () => {
	const text = serializeTable(tableWith([foreignKey({ fkDeferred: true })]));
	assert.ok(text.includes('fk_table = "shop.customers"\nfk_column = "id"\nfk_deferred = true\ndescription = ""\n'), text);
	const read = parseTableText(text);
	assert.equal(read.columns[0].fkDeferred, true);
	assert.equal(serializeTable(read), text);
});

test('a foreign key that is filled in afterwards can be restricted by a relationship like any other', () => {
	const conditions = [{ column: 'status', operator: '=', value: 'aktiv' }];
	const text = serializeTable(related([restricted(conditions, { createMissing: true })], [foreignKey({ fkDeferred: true })]));
	assert.ok(text.includes('fk_column = "id"\nfk_deferred = true\ndescription = ""\n'), text);
	const read = parseTableText(text);
	assert.equal(read.columns[0].fkDeferred, true);
	assert.deepEqual(read.relations, [restricted(conditions, { createMissing: true })]);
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
