import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LookupList } from '../lookup/model';
import { Column, Table, createEmptyTable } from '../table/model';
import { detectChainRenames, detectLookupRenames, detectTableRenames } from './detect';

function table(schema: string, name: string, columns: string[]): Table {
	return {
		...createEmptyTable(name),
		schema,
		columns: columns.map(
			(column): Column => ({ name: column, type: 'string', pk: false, fk: false, fkTable: '', fkColumn: '', description: '', hidden: false, unique: false, nullPercent: '' }),
		),
	};
}

const BASE = table('shop', 'orders', ['id', 'customer', 'total']);

const TABLE_CASES: [name: string, after: Table, expected: ReturnType<typeof detectTableRenames>][] = [
	['nothing', table('shop', 'orders', ['id', 'customer', 'total']), []],
	['the name', table('shop', 'bestellungen', ['id', 'customer', 'total']), [{ kind: 'table', from: 'shop.orders', schema: 'shop', name: 'bestellungen' }]],
	['the schema', table('crm', 'orders', ['id', 'customer', 'total']), [{ kind: 'table', from: 'shop.orders', schema: 'crm', name: 'orders' }]],
	['the schema removed', table('', 'orders', ['id', 'customer', 'total']), [{ kind: 'table', from: 'shop.orders', schema: '', name: 'orders' }]],
	['the name emptied', table('shop', '', ['id', 'customer', 'total']), []],
	['a column', table('shop', 'orders', ['id', 'kunde', 'total']), [{ kind: 'column', table: 'shop.orders', from: 'customer', to: 'kunde' }]],
	[
		'the table and a column at once: the column belongs to the new name',
		table('shop', 'bestellungen', ['id', 'kunde', 'total']),
		[
			{ kind: 'table', from: 'shop.orders', schema: 'shop', name: 'bestellungen' },
			{ kind: 'column', table: 'shop.bestellungen', from: 'customer', to: 'kunde' },
		],
	],
	['a column added', table('shop', 'orders', ['id', 'customer', 'total', 'note']), []],
	['a column removed', table('shop', 'orders', ['id', 'total']), []],
	['columns moved', table('shop', 'orders', ['customer', 'id', 'total']), []],
	['two columns renamed', table('shop', 'orders', ['nr', 'kunde', 'total']), []],
	['a column given the name of another', table('shop', 'orders', ['id', 'total', 'total']), []],
	['a column emptied', table('shop', 'orders', ['id', '', 'total']), []],
	['whitespace around a name is no rename', table('shop', 'orders', ['id', ' customer ', 'total']), []],
];

for (const [name, after, expected] of TABLE_CASES) {
	test(`a table: ${name}`, () => {
		assert.deepEqual(detectTableRenames(BASE, after), expected);
	});
}

test('a new column that gets its first name is no rename', () => {
	assert.deepEqual(detectTableRenames(table('shop', 'orders', ['id', '']), table('shop', 'orders', ['id', 'note'])), []);
});

test('a table that gets its first name is no rename', () => {
	assert.deepEqual(detectTableRenames(table('', '', ['id']), table('', 'orders', ['id'])), []);
});

const list = (name: string, columns: string[]): LookupList => ({ name, description: '', columns, rows: [] });

test('a lookup list: its name', () => {
	assert.deepEqual(detectLookupRenames('laender', list('laender', ['code']), 'countries', list('countries', ['code'])), [{ kind: 'lookup', from: 'laender', to: 'countries' }]);
});

test('a lookup list without a name of its own goes by its file name', () => {
	assert.deepEqual(detectLookupRenames('laender', list('', ['code']), 'countries', list('countries', ['code'])), [{ kind: 'lookup', from: 'laender', to: 'countries' }]);
	// Giving it the name it already went by changes nothing for anyone.
	assert.deepEqual(detectLookupRenames('laender', list('', ['code']), 'laender', list('laender', ['code'])), []);
});

test('a lookup list: a column', () => {
	assert.deepEqual(detectLookupRenames('laender', list('laender', ['code', 'name']), 'laender', list('laender', ['iso', 'name'])), [
		{ kind: 'lookupColumn', lookup: 'laender', from: 'code', to: 'iso' },
	]);
	assert.deepEqual(detectLookupRenames('laender', list('laender', ['code', 'name']), 'laender', list('laender', ['code', 'name', 'x'])), []);
	assert.deepEqual(detectLookupRenames('laender', list('laender', ['code', 'name']), 'laender', list('laender', ['name', 'code'])), []);
});

test('a chain: its name, or the name of its file where it has none', () => {
	assert.deepEqual(detectChainRenames('Money loop', 'Geldkreislauf'), [{ kind: 'chain', from: 'Money loop', to: 'Geldkreislauf' }]);
	// Giving it the name it already went by changes nothing for anyone.
	assert.deepEqual(detectChainRenames('loop', 'loop'), []);
	assert.deepEqual(detectChainRenames('', 'loop'), []);
});
