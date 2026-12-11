import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RELATION_ISSUE_INDEX, validateTable, selfReferenceDepth } from './validation';
import { parseTableText, serializeTable } from './toml';
import { Column, FkCondition, RelationKey, Table, createEmptyTable } from './model';
import { formatTableIssueMessage } from '../diagnosticMessages';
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

// The relationships of a table: what each says about its foreign keys (see Runner.fk_condition_mask in python/generate.py).

/** The foreign key `customer_id` of the orders, pointing at the customers. */
function customerKey(overrides: Partial<Column> = {}): Column {
	return column({ name: 'customer_id', fk: true, fkTable: 'shop.customers', fkColumn: 'id', generator: { id: 'foreign-key', params: {} }, ...overrides });
}

/** A table whose one relationship has the given entry for `customer_id`. */
function restricted(conditions: FkCondition[], key: Partial<RelationKey> = {}, columns: Column[] = [customerKey()]): Table {
	return { ...tableWith(columns), relations: [{ name: '', share: '', keys: [{ column: 'customer_id', conditions, ...key }] }] };
}

const CONDITION_CASES: [name: string, conditions: FkCondition[], expected: string[]][] = [
	['no condition', [], []],
	['a comparison with a column of the referenced table', [{ column: 'name', operator: '=', value: 'Ada' }], []],
	['several conditions', [{ column: 'name', operator: '!=', value: 'Ada' }, { column: 'id', operator: '>=', value: '100' }], []],
	['conditions joined by "or"', [{ column: 'name', operator: '=', value: 'Ada' }, { column: 'id', operator: '<', value: '5', connector: 'or' }], []],
	['a connector written in capitals', [{ column: 'name', operator: '=', value: 'Ada' }, { column: 'id', operator: '<', value: '5', connector: ' AND ' }], []],
	['a connector nobody knows', [{ column: 'name', operator: '=', value: 'Ada' }, { column: 'id', operator: '<', value: '5', connector: 'xor' }], ['fk-condition-connector-invalid']],
	['a connector on the first condition, which means nothing there', [{ column: 'name', operator: '=', value: 'Ada', connector: 'xor' }], []],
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

for (const [name, conditions, expected] of CONDITION_CASES) {
	test(`a relationship with ${name} reports ${JSON.stringify(expected)}`, () => {
		assert.deepEqual(kinds(restricted(conditions)), expected);
	});
}

test('what a relationship reports names the relationship and the entry it is about', () => {
	const table: Table = {
		...tableWith([customerKey()]),
		relations: [
			{ name: '', share: '', keys: [] },
			{ name: ' Stammkunden ', share: '', keys: [{ column: 'customer_id', conditions: [{ column: 'gone', operator: '=', value: 'x' }] }] },
		],
	};
	const [issue] = validateTable(table, KNOWN_TABLES, [...BUILTIN_GENERATORS], KNOWN_LOOKUPS);
	assert.deepEqual(
		[issue.kind, issue.columnIndex, issue.relationIndex, issue.relationName, issue.keyIndex, issue.columnName, issue.detail],
		['fk-condition-column-not-found', RELATION_ISSUE_INDEX, 1, 'Stammkunden', 0, 'customer_id', 'gone'],
	);
	assert.equal(
		formatTableIssueMessage(issue),
		'Relationship "Stammkunden", foreign key column "customer_id": a condition looks at column "gone", which was not found in the referenced table. It may have been renamed or removed.',
	);
	// Without a name a relationship is told by its position.
	table.relations = [table.relations![0], { ...table.relations![1], name: '' }];
	assert.equal(validateTable(table, KNOWN_TABLES, [...BUILTIN_GENERATORS], KNOWN_LOOKUPS)[0].relationName, '2');
});

test('the conditions of a foreign key to a table that is gone are not checked against its columns', () => {
	const table = restricted([{ column: 'whatever', operator: '<', value: '' }], {}, [customerKey({ fkTable: 'shop.gone' })]);
	// The missing table is the one thing to fix first; what the condition lacks itself is still said.
	assert.deepEqual(kinds(table), ['fk-table-not-found', 'fk-condition-value-missing']);
});

const KEY_CASES: [name: string, keys: RelationKey[], expected: string[]][] = [
	['an entry without a column', [{ column: ' ', conditions: [{ column: 'name', operator: '=', value: 'x' }] }], ['relation-key-column-missing']],
	['an entry for a column that does not exist', [{ column: 'gone', conditions: [{ column: 'name', operator: '=', value: 'x' }] }], ['relation-key-column-not-found']],
	// What it says is about a table nobody can tell, so its conditions are not looked at.
	['an entry for a column that is no foreign key', [{ column: 'note', conditions: [{ column: 'gone', operator: '~', value: '' }] }], ['relation-key-column-not-found']],
	[
		'two entries for one foreign key',
		[
			{ column: 'customer_id', conditions: [{ column: 'name', operator: '=', value: 'x' }] },
			{ column: 'customer_id', conditions: [{ column: 'gone', operator: '=', value: 'x' }] },
		],
		['relation-key-duplicate'],
	],
];

for (const [name, keys, expected] of KEY_CASES) {
	test(`a relationship with ${name} reports ${JSON.stringify(expected)}`, () => {
		const table: Table = { ...tableWith([customerKey(), column({ name: 'note' })]), relations: [{ name: '', share: '', keys }] };
		assert.deepEqual(kinds(table), expected);
	});
}

test('a hierarchy may be narrowed by the other columns of its table, not by the reference itself', () => {
	const key = column({ name: 'id', type: 'integer', pk: true });
	const kind = column({ name: 'kind' });
	const parent = column({ name: 'parent_id', type: 'integer', fk: true, fkTable: 'shop.orders', fkColumn: 'id', generator: { id: 'foreign-key', params: {} } });
	const narrowed = (conditions: FkCondition[]): Table => ({
		...tableWith([key, kind, parent]),
		relations: [{ name: '', share: '', keys: [{ column: 'parent_id', conditions }] }],
	});
	// A column the workspace list does not know yet counts: the table itself is at hand.
	assert.deepEqual(kinds(narrowed([{ column: 'kind', operator: '=', value: 'group' }])), []);
	assert.deepEqual(kinds(narrowed([{ column: 'parent_id', operator: '=', value: '' }])), ['fk-condition-self-column']);
	assert.deepEqual(kinds(narrowed([{ column: 'gone', operator: '=', value: 'x' }])), ['fk-condition-column-not-found']);
});

// The share of the table's records a relationship gets: a weight next to those of the others (see Runner.relation_shares in python/generate.py).

/** A foreign key that decides nothing: the table has a number of records of its own. */
const waiting = () => customerKey({ fkDeferred: true });

const SHARE_CASES: [name: string, shares: string[], columns: Column[], expected: [kind: string, warning: boolean | undefined, relation: number][]][] = [
	['no shares', ['', ' '], [waiting()], []],
	['a share each', ['70', '30'], [waiting()], []],
	['weights that do not add up to 100', ['2', '1', '1'], [waiting()], []],
	['a decimal point or comma', ['0,5', '1.5'], [waiting()], []],
	['a share of 0 next to another one', ['0', '5'], [waiting()], []],
	['a share that is no number', ['viel', '30'], [waiting()], [['relation-share-invalid', undefined, 0]]],
	['a share below 0', ['70', '-30'], [waiting()], [['relation-share-invalid', undefined, 1]]],
	['a share in per cent as written', ['70 %', '30'], [waiting()], [['relation-share-invalid', undefined, 0]]],
	['a share left out', ['70', '', '10'], [waiting()], [['relation-share-missing', undefined, 1]]],
	// Said once, for the table.
	['nothing but shares of 0', ['0', '0,0'], [waiting()], [['relation-share-zero', undefined, 0]]],
	// With a single relationship there is nothing to share out: its share is not read.
	['a single relationship with a share', ['viel'], [waiting()], []],
	// Nothing reads them: a warning each, the run is not stopped by it.
	['shares although a foreign key decides the records', ['70', '30'], [customerKey()], [['relation-share-unused', true, 0], ['relation-share-unused', true, 1]]],
	['one share although a foreign key decides the records', ['', 'viel'], [customerKey()], [['relation-share-unused', true, 1]]],
];

for (const [name, shares, columns, expected] of SHARE_CASES) {
	test(`relationships with ${name} report ${JSON.stringify(expected)}`, () => {
		const table: Table = { ...tableWith(columns), relations: shares.map((share) => ({ name: '', share, keys: [] })) };
		const issues = validateTable(table, KNOWN_TABLES, [...BUILTIN_GENERATORS], KNOWN_LOOKUPS);
		assert.deepEqual(issues.map((issue) => [issue.kind, issue.warning, issue.relationIndex]), expected);
	});
}

test('a leading lookup list decides the records, so the shares are read whatever the foreign keys', () => {
	const table: Table = { ...tableWith([customerKey()]), drivingLookup: 'countries', relations: ['70', ''].map((share) => ({ name: '', share, keys: [] })) };
	assert.deepEqual(kinds(table), ['relation-share-missing']);
});

test('what is wrong with a share is said with the relationship and the share as typed', () => {
	const table: Table = { ...tableWith([waiting()]), relations: [{ name: 'DE', share: 'viel', keys: [] }, { name: '', share: '', keys: [] }] };
	const messages = validateTable(table, KNOWN_TABLES, [...BUILTIN_GENERATORS], KNOWN_LOOKUPS).map(formatTableIssueMessage);
	assert.deepEqual(messages, [
		'Relationship "DE": the share "viel" is not a number — use a number from 0 on, e.g. "70", or leave the shares of all relationships empty to share the records out evenly.',
		'Relationship "2": the share is missing — once one relationship of the table has a share, all of them need one.',
	]);
});

// Whether an entry has the records it is missing created in the table its foreign key points at (see Runner.fill_missing in python/generate.py).
const MISSING_CASES: [name: string, key: Partial<RelationKey>, fkTable: string, expected: string[]][] = [
	['missing records created', { createMissing: true }, 'shop.customers', []],
	['none created', { createMissing: false }, 'shop.customers', []],
	['missing records but no conditions: nothing is asked for', { createMissing: true, conditions: [] }, 'shop.groups', []],
	['missing records in a table led by a lookup list', { createMissing: true }, 'shop.groups', ['fk-create-missing-lookup-led']],
	['none created in a table led by a lookup list', {}, 'shop.groups', []],
];

for (const [name, key, fkTable, expected] of MISSING_CASES) {
	test(`an entry of a relationship with ${name} reports ${JSON.stringify(expected)}`, () => {
		const table = restricted([{ column: 'name', operator: '=', value: 'Ada' }], key, [customerKey({ fkTable })]);
		const known: KnownTableRef[] = [...KNOWN_TABLES, { label: 'shop.groups', columns: ['id', 'name'], drivingLookup: 'groups' }];
		assert.deepEqual(validateTable(table, known, [...BUILTIN_GENERATORS], KNOWN_LOOKUPS).map((issue) => issue.kind), expected);
	});
}

test('a hierarchy cannot have missing records created: its records are the ones that point', () => {
	const key = column({ name: 'id', type: 'integer', pk: true });
	const kind = column({ name: 'kind' });
	const parent = column({ name: 'parent_id', type: 'integer', fk: true, fkTable: 'shop.orders', fkColumn: 'id', generator: { id: 'foreign-key', params: {} } });
	const table: Table = {
		...tableWith([key, kind, parent]),
		relations: [{ name: '', share: '', keys: [{ column: 'parent_id', conditions: [{ column: 'kind', operator: '=', value: 'group' }], createMissing: true }] }],
	};
	assert.deepEqual(kinds(table), ['fk-create-missing-self']);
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
