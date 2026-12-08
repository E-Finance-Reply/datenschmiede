import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateTable, selfReferenceDepth } from './validation';
import { parseTableText, serializeTable } from './toml';
import { Column, Table, createEmptyTable } from './model';
import { BUILTIN_GENERATORS } from '../generator/builtins';
import type { KnownLookupRef, KnownTableRef } from '../generator/types';

/** A column with the given overrides; without a generator unless one is passed. */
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
		generator: { id: 'default', params: {} },
		...overrides,
	};
}

function tableWith(columns: Column[]): Table {
	return { ...createEmptyTable('orders'), schema: 'shop', columns };
}

const KNOWN_TABLES: KnownTableRef[] = [
	{ label: 'shop.orders', columns: ['id', 'customer_id'] },
	{ label: 'shop.customers', columns: ['id', 'name'] },
];
const KNOWN_LOOKUPS: KnownLookupRef[] = [{ name: 'countries', columns: ['code', 'currency'] }];

/** The issue kinds the validation reports for one table, in order. */
function kinds(table: Table): string[] {
	return validateTable(table, KNOWN_TABLES, [...BUILTIN_GENERATORS], KNOWN_LOOKUPS).map((issue) => issue.kind);
}

test('a table with default generators has no issues', () => {
	assert.deepEqual(kinds(tableWith([column({ name: 'id', type: 'integer', pk: true })])), []);
});

const FK_CASES: [name: string, overrides: Partial<Column>, expected: string[]][] = [
	['a valid foreign key', { fkTable: 'shop.customers', fkColumn: 'id' }, []],
	['a foreign key without a table', { fkTable: '', fkColumn: '' }, ['fk-missing-table', 'fk-missing-column']],
	['a foreign key to an unknown table', { fkTable: 'shop.gone', fkColumn: 'id' }, ['fk-table-not-found']],
	['a foreign key to an unknown column', { fkTable: 'shop.customers', fkColumn: 'gone' }, ['fk-column-not-found']],
];

for (const [name, overrides, expected] of FK_CASES) {
	test(`${name} reports ${JSON.stringify(expected)}`, () => {
		const fk = column({ name: 'customer_id', fk: true, generator: { id: 'foreign-key', params: {} }, ...overrides });
		assert.deepEqual(kinds(tableWith([fk])), expected);
	});
}

test('a column without a generator is reported, a foreign key column is not', () => {
	const plain = column({ name: 'a', generator: undefined });
	const fk = column({ name: 'b', fk: true, fkTable: 'shop.customers', fkColumn: 'id', generator: undefined });
	assert.deepEqual(kinds(tableWith([plain, fk])), ['gen-missing']);
});

test('an unknown generator is reported', () => {
	assert.deepEqual(kinds(tableWith([column({ generator: { id: 'custom:gone', params: {} } })])), ['gen-not-found']);
});

const GENERATOR_CASES: [name: string, id: string, params: Record<string, string>, expected: string[]][] = [
	['random-int with both bounds', 'random-int', { min: '1', max: '10' }, []],
	['random-int without max', 'random-int', { min: '1' }, ['gen-param-missing']],
	['random-int with text', 'random-int', { min: 'a', max: '10' }, ['gen-param-invalid']],
	['random-int with min above max', 'random-int', { min: '10', max: '1' }, ['gen-param-invalid']],
	['random-int with a column placeholder', 'random-int', { min: '1', max: '{limit}' }, []],
	['random-int with an unknown placeholder', 'random-int', { min: '1', max: '{gone}' }, ['gen-own-column-not-found']],
	['lookup with list and column', 'lookup', { list: 'countries', column: 'code' }, []],
	['lookup with an unknown list', 'lookup', { list: 'gone', column: 'code' }, ['gen-lookup-not-found']],
	['lookup with an unknown column', 'lookup', { list: 'countries', column: 'gone' }, ['gen-lookup-column-not-found']],
];

for (const [name, id, params, expected] of GENERATOR_CASES) {
	test(`${name} reports ${JSON.stringify(expected)}`, () => {
		const table = tableWith([column({ name: 'limit', type: 'integer' }), column({ name: 'value', generator: { id, params } })]);
		assert.deepEqual(kinds(table), expected);
	});
}

const NULL_SHARE_CASES: [name: string, overrides: Partial<Column>, expected: string[]][] = [
	['no share', { nullPercent: '' }, []],
	['a share of ten percent', { nullPercent: '10' }, []],
	['a share with a decimal comma', { nullPercent: '2,5' }, []],
	['a share above one hundred', { nullPercent: '120' }, ['null-invalid']],
	['a share that is no number', { nullPercent: 'some' }, ['null-invalid']],
	['a share on a primary key', { pk: true, nullPercent: '10' }, ['null-on-pk']],
	['a share of zero on a primary key', { pk: true, nullPercent: '0' }, []],
];

for (const [name, overrides, expected] of NULL_SHARE_CASES) {
	test(`${name} reports ${JSON.stringify(expected)}`, () => {
		assert.deepEqual(kinds(tableWith([column({ name: 'value', ...overrides })])), expected);
	});
}

test('only the foreign key that decides the rows cannot have empty values', () => {
	const fk = (name: string) =>
		column({ name, fk: true, fkTable: 'shop.customers', fkColumn: 'id', nullPercent: '20', generator: { id: 'foreign-key', params: {} } });
	const table = tableWith([fk('customer_id'), fk('referrer_id')]);
	assert.deepEqual(
		validateTable(table, KNOWN_TABLES, [...BUILTIN_GENERATORS], KNOWN_LOOKUPS).map((issue) => [issue.columnName, issue.kind]),
		[['customer_id', 'null-on-driving-fk']],
	);

	// Led by a lookup list, the list decides the rows — no foreign key does.
	table.drivingLookup = 'countries';
	assert.deepEqual(kinds(table), []);
});

test('the scale of parquet decimals has to be a small whole number', () => {
	const table = tableWith([column({ name: 'id' })]);
	table.output.format = 'parquet';
	for (const [scale, expected] of [
		['', []],
		['4', []],
		['38', []],
		['39', ['output-parquet-scale']],
		['two', ['output-parquet-scale']],
	] as [string, string[]][]) {
		table.output.parquet.decimalScale = scale;
		assert.deepEqual(kinds(table), expected, `scale ${JSON.stringify(scale)}`);
	}
	// Only checked while the table is written as Parquet.
	table.output.format = 'sql';
	assert.deepEqual(kinds(table), []);
});

test('an unknown file type is reported', () => {
	const table = tableWith([column({ name: 'id' })]);
	table.output.format = 'parquett';
	assert.deepEqual(kinds(table), ['output-format-unknown']);
	table.output.format = 'custom:anything';
	assert.deepEqual(kinds(table), []);
});

test('a JSON structure leaf mapped to a missing column is reported', () => {
	const table = tableWith([column({ name: 'id' })]);
	table.output.format = 'json';
	table.output.json.nodes = [
		{ name: 'Id', kind: 'value', valueType: 'auto', sourceKind: 'column', source: 'id', children: [] },
		{ name: 'Gone', kind: 'value', valueType: 'auto', sourceKind: 'column', source: 'gone', children: [] },
		{ name: '', kind: 'value', valueType: 'auto', sourceKind: 'constant', source: 'EUR', children: [] },
	];
	assert.deepEqual(kinds(table), ['output-mapping-column-not-found', 'output-node-unnamed']);
});

test('a fixed-length field needs a width and an existing column', () => {
	const table = tableWith([column({ name: 'id' })]);
	table.output.format = 'fixed';
	table.output.fixed.fields = [
		{ column: 'id', width: 10, align: 'left', pad: ' ' },
		{ column: 'gone', width: 0, align: 'left', pad: ' ' },
	];
	assert.deepEqual(kinds(table), ['output-field-width', 'output-field-column-not-found']);
});

// A foreign key to the table itself is a hierarchy (see Runner.self_reference in python/generate.py).
const HIERARCHY_CASES: [name: string, overrides: Partial<Column>, expected: string[]][] = [
	['a reference to the key of the own table', { fkColumn: 'id' }, []],
	['a column of the own table the workspace list does not know yet', { fkColumn: 'code' }, []],
	['a column that references itself', { fkColumn: 'parent_id' }, ['fk-self-column']],
	['a column the own table does not have', { fkColumn: 'gone' }, ['fk-column-not-found']],
	['a maximum depth', { generator: { id: 'foreign-key', params: { max_depth: '4' } } }, []],
	['a maximum depth of nothing', { generator: { id: 'foreign-key', params: { max_depth: '0' } } }, ['fk-max-depth-invalid']],
	['a maximum depth that is no number', { generator: { id: 'foreign-key', params: { max_depth: 'deep' } } }, ['fk-max-depth-invalid']],
	['an empty share: the records at the top', { nullPercent: '15' }, []],
];

for (const [name, overrides, expected] of HIERARCHY_CASES) {
	test(`a hierarchy: ${name} reports ${JSON.stringify(expected)}`, () => {
		const key = column({ name: 'id', type: 'integer', pk: true, generator: { id: 'default', params: {} } });
		const code = column({ name: 'code', generator: { id: 'default', params: {} } });
		const parent = column({ name: 'parent_id', type: 'integer', fk: true, fkTable: 'shop.orders', fkColumn: 'id', generator: { id: 'foreign-key', params: {} }, ...overrides });
		assert.deepEqual(kinds(tableWith([key, code, parent])), expected);
	});
}

test('the depth of a hierarchy survives being written and read', () => {
	const parent = column({ name: 'parent_id', fk: true, fkTable: 'shop.orders', fkColumn: 'id', generator: { id: 'foreign-key', params: { max_depth: '3' } } });
	const table = tableWith([column({ name: 'id', pk: true, generator: { id: 'default', params: {} } }), parent]);
	const read = parseTableText(serializeTable(table));
	assert.deepEqual(read.columns[1].generator, { id: 'foreign-key', params: { max_depth: '3' } });
	assert.equal(selfReferenceDepth(read.columns[1]), '3');
	assert.equal(selfReferenceDepth(read.columns[0]), '');
});

// The conditions of a foreign key (see Runner.fk_condition_mask in python/generate.py).
const CONDITION_CASES: [name: string, conditions: { column: string; operator: string; value: string }[], expected: string[]][] = [
	['no condition', [], []],
	['a comparison with a column of the referenced table', [{ column: 'name', operator: '=', value: 'Ada' }], []],
	['several conditions', [{ column: 'name', operator: '!=', value: 'Ada' }, { column: 'id', operator: '>=', value: '100' }], []],
	['an equality with nothing: the records without a value', [{ column: 'name', operator: '=', value: '' }], []],
	['an inequality with nothing: the records with a value', [{ column: 'name', operator: '!=', value: '  ' }], []],
	['a list of values', [{ column: 'name', operator: 'in', value: 'Ada, Grace' }], []],
	['a condition without a column', [{ column: ' ', operator: '=', value: 'x' }], ['fk-condition-column-missing']],
	['a column the referenced table does not have', [{ column: 'gone', operator: '=', value: 'x' }], ['fk-condition-column-not-found']],
	['a comparison that does not exist', [{ column: 'name', operator: '~', value: 'x' }], ['fk-condition-operator-invalid']],
	['an order without a value', [{ column: 'id', operator: '<', value: '' }], ['fk-condition-value-missing']],
	['a list without a value', [{ column: 'name', operator: 'in', value: ' , ' }], ['fk-condition-value-missing']],
	[
		'every condition is checked on its own',
		[{ column: '', operator: '=', value: '' }, { column: 'gone', operator: '>', value: '' }],
		['fk-condition-column-missing', 'fk-condition-column-not-found', 'fk-condition-value-missing'],
	],
];

for (const [name, fkConditions, expected] of CONDITION_CASES) {
	test(`a foreign key with ${name} reports ${JSON.stringify(expected)}`, () => {
		const fk = column({ name: 'customer_id', fk: true, fkTable: 'shop.customers', fkColumn: 'id', fkConditions, generator: { id: 'foreign-key', params: {} } });
		assert.deepEqual(kinds(tableWith([fk])), expected);
	});
}

test('the conditions of a foreign key to a table that is gone are not checked against its columns', () => {
	const fk = column({ name: 'customer_id', fk: true, fkTable: 'shop.gone', fkColumn: 'id', fkConditions: [{ column: 'whatever', operator: '<', value: '' }], generator: { id: 'foreign-key', params: {} } });
	// The missing table is the one thing to fix first; what the condition lacks itself is still said.
	assert.deepEqual(kinds(tableWith([fk])), ['fk-table-not-found', 'fk-condition-value-missing']);
});

test('conditions are checked on foreign keys only', () => {
	const former = column({ name: 'customer_id', fkTable: 'shop.customers', fkColumn: 'id', fkConditions: [{ column: 'gone', operator: '~', value: '' }] });
	assert.deepEqual(kinds(tableWith([former])), []);
});

test('a hierarchy may be narrowed by the other columns of its table, not by the reference itself', () => {
	const key = column({ name: 'id', type: 'integer', pk: true });
	const kind = column({ name: 'kind' });
	const parent = (fkConditions: { column: string; operator: string; value: string }[]) =>
		column({ name: 'parent_id', type: 'integer', fk: true, fkTable: 'shop.orders', fkColumn: 'id', fkConditions, generator: { id: 'foreign-key', params: {} } });
	// A column the workspace list does not know yet counts: the table itself is at hand.
	assert.deepEqual(kinds(tableWith([key, kind, parent([{ column: 'kind', operator: '=', value: 'group' }])])), []);
	assert.deepEqual(kinds(tableWith([key, kind, parent([{ column: 'parent_id', operator: '=', value: '' }])])), ['fk-condition-self-column']);
	assert.deepEqual(kinds(tableWith([key, kind, parent([{ column: 'gone', operator: '=', value: 'x' }])])), ['fk-condition-column-not-found']);
});

// The number of records a foreign key adds to the table it points at (see Runner.plan_additional in python/generate.py).
const ADDITIONAL_CASES: [name: string, overrides: Partial<Column>, expected: string[]][] = [
	['a number of additional records', { fkAdditionalRecords: '25' }, []],
	['no number', { fkAdditionalRecords: ' ' }, []],
	['a number that is none', { fkAdditionalRecords: 'viele' }, ['fk-additional-invalid']],
	['none at all', { fkAdditionalRecords: '0' }, ['fk-additional-invalid']],
	['a fraction', { fkAdditionalRecords: '2.5' }, ['fk-additional-invalid']],
	['a number too large to be exact', { fkAdditionalRecords: '99999999999999999999' }, ['fk-additional-invalid']],
	['a number but no conditions: nothing is asked for', { fkAdditionalRecords: 'viele', fkConditions: [] }, []],
	['a table led by a lookup list', { fkTable: 'shop.groups', fkAdditionalRecords: '5' }, ['fk-additional-lookup-led']],
];

for (const [name, overrides, expected] of ADDITIONAL_CASES) {
	test(`a foreign key with ${name} reports ${JSON.stringify(expected)}`, () => {
		const fk = column({
			name: 'customer_id',
			fk: true,
			fkTable: 'shop.customers',
			fkColumn: 'id',
			fkConditions: [{ column: 'name', operator: '=', value: 'Ada' }],
			generator: { id: 'foreign-key', params: {} },
			...overrides,
		});
		const known: KnownTableRef[] = [...KNOWN_TABLES, { label: 'shop.groups', columns: ['id', 'name'], drivingLookup: 'groups' }];
		assert.deepEqual(validateTable(tableWith([fk]), known, [...BUILTIN_GENERATORS], KNOWN_LOOKUPS).map((issue) => issue.kind), expected);
	});
}

test('a hierarchy cannot ask for additional records: its records are the ones that point', () => {
	const key = column({ name: 'id', type: 'integer', pk: true });
	const kind = column({ name: 'kind' });
	const parent = column({
		name: 'parent_id',
		type: 'integer',
		fk: true,
		fkTable: 'shop.orders',
		fkColumn: 'id',
		fkConditions: [{ column: 'kind', operator: '=', value: 'group' }],
		fkAdditionalRecords: '3',
		generator: { id: 'foreign-key', params: {} },
	});
	assert.deepEqual(kinds(tableWith([key, kind, parent])), ['fk-additional-self']);
});

// Foreign keys that are filled in afterwards (see Column.fkDeferred).

test('a foreign key that is filled in afterwards is fine for another table, and has no use for the table itself', () => {
	const key = column({ name: 'id', type: 'integer', pk: true });
	const toAnother = column({ name: 'customer_id', fk: true, fkTable: 'shop.customers', fkColumn: 'id', fkDeferred: true, generator: { id: 'foreign-key', params: {} } });
	assert.deepEqual(kinds(tableWith([key, toAnother])), []);

	const toItself = column({ name: 'parent_id', type: 'integer', fk: true, fkTable: 'shop.orders', fkColumn: 'id', fkDeferred: true, generator: { id: 'foreign-key', params: {} } });
	const issues = validateTable(tableWith([key, toItself]), KNOWN_TABLES, [...BUILTIN_GENERATORS], KNOWN_LOOKUPS);
	assert.deepEqual(issues.map((issue) => [issue.kind, issue.warning]), [['fk-deferred-self', true]]);
});

test('a foreign key that is filled in afterwards may have empty values: it does not decide the records', () => {
	const key = column({ name: 'id', type: 'integer', pk: true });
	const deciding = column({ name: 'customer_id', fk: true, fkTable: 'shop.customers', fkColumn: 'id', nullPercent: '10', generator: { id: 'foreign-key', params: {} } });
	assert.deepEqual(kinds(tableWith([key, deciding])), ['null-on-driving-fk']);
	assert.deepEqual(kinds(tableWith([key, { ...deciding, fkDeferred: true }])), []);
	// The next foreign key to another table decides them then.
	const second = column({ name: 'payer_id', fk: true, fkTable: 'shop.customers', fkColumn: 'id', nullPercent: '10', generator: { id: 'foreign-key', params: {} } });
	assert.deepEqual(kinds(tableWith([key, { ...deciding, fkDeferred: true }, second])), ['null-on-driving-fk']);
});
