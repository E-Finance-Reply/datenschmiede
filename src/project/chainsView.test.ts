import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildChainProblems, buildChainTableOptions } from './chainsView';
import { Chain, createEmptyProject } from './model';
import { Column, Table, createEmptyTable } from '../table/model';
import type { ChainTableSource } from './chains';

// What the chains tab of the project editor is handed: the tables a step can name, and the problems of the chains.

function column(name: string, marks: Partial<Column> = {}): Column {
	return { name, type: 'string', pk: false, fk: false, fkTable: '', fkColumn: '', description: '', hidden: false, unique: false, nullPercent: '', ...marks };
}

function source(relativePath: string, name: string, columns: Column[], marks: Partial<Table> = {}): ChainTableSource {
	const table: Table = { ...createEmptyTable(name), schema: 'shop', columns, ...marks };
	return { relativePath, table, label: `shop.${name}` };
}

const CUSTOMERS = source('customers.td', 'customers', [column('id', { pk: true }), column('status')]);
const ORDERS = source('orders.td', 'orders', [
	column('id', { pk: true }),
	column('customer', { fk: true, fkTable: 'shop.customers', fkColumn: 'id' }),
	column('parent', { fk: true, fkTable: 'shop.orders', fkColumn: 'id' }),
	column('unfinished', { fk: true, fkTable: '', fkColumn: '' }),
	column('  '),
]);
const REGIONS = source('regions.td', 'regions', [column('code')], { drivingLookup: ' regions ' });

function project(paths: string[], chains: Chain[] = []) {
	return { ...createEmptyProject('Shop'), tables: paths.map((path) => ({ path, records: '10' })), chains };
}

test('a step can name the tables the project lists, each with its columns and foreign keys', () => {
	const options = buildChainTableOptions(project(['orders.td', 'customers.td', 'regions.td']), [ORDERS, CUSTOMERS, REGIONS]);
	assert.deepEqual(options, [
		{ label: 'shop.customers', columns: ['id', 'status'], foreignKeys: [] },
		{
			label: 'shop.orders',
			columns: ['id', 'customer', 'parent', 'unfinished'],
			// A foreign key without a table joins nothing; one to the table itself is listed, and never offered between two steps.
			foreignKeys: [
				{ column: 'customer', table: 'shop.customers', targetColumn: 'id' },
				{ column: 'parent', table: 'shop.orders', targetColumn: 'id' },
			],
		},
		{ label: 'shop.regions', columns: ['code'], foreignKeys: [], drivingLookup: 'regions' },
	]);
});

test('a table the project does not list is not offered, nor a file that cannot be read', () => {
	const unreadable: ChainTableSource = { relativePath: 'broken.td', label: 'broken.td', table: null };
	const options = buildChainTableOptions(project(['customers.td', 'broken.td']), [ORDERS, CUSTOMERS, unreadable]);
	assert.deepEqual(options.map((option) => option.label), ['shop.customers']);
});

test('of two files with the same logical name the first counts — offered only if that one is listed', () => {
	const second = { ...CUSTOMERS, relativePath: 'copy/customers.td' };
	assert.deepEqual(buildChainTableOptions(project(['copy/customers.td']), [CUSTOMERS, second]), []);
	assert.deepEqual(buildChainTableOptions(project(['customers.td']), [CUSTOMERS, second]).map((option) => option.label), ['shop.customers']);
});

test('the problems of the chains arrive placed and worded like in the Problems view', () => {
	const chains: Chain[] = [
		{ name: '', records: '5', steps: [{ table: 'shop.customers', conditions: [] }] },
		{
			name: 'Orders of the active',
			records: 'many',
			steps: [
				{ table: 'shop.customers', conditions: [{ column: 'state', operator: '=', value: 'active' }, { column: 'status', operator: '<', value: '' }] },
				{ table: 'shop.orders', conditions: [] },
				{ table: '', conditions: [] },
			],
		},
	];
	const problems = buildChainProblems(project(['customers.td', 'orders.td'], chains), [CUSTOMERS, ORDERS]);
	assert.deepEqual(
		problems.map(({ message: _message, ...place }) => place),
		[
			{ chain: 1, kind: 'chain-records-invalid' },
			{ chain: 1, step: 0, condition: 0, kind: 'chain-condition-column-not-found' },
			{ chain: 1, step: 0, condition: 1, kind: 'chain-condition-value-missing' },
			{ chain: 1, step: 1, kind: 'chain-link-missing' },
			{ chain: 1, step: 2, kind: 'chain-table-missing' },
		],
	);
	assert.equal(problems[0].message, 'Chain "Orders of the active": "many" is not a number of chains — use a whole number from 1 on.');
	assert.equal(problems[3].message, 'Chain "Orders of the active", step 2: choose the foreign key that joins this step to the one before.');
	// The first chain is sound: nothing is said about it.
	assert.ok(problems.every((problem) => problem.chain === 1));
});

test('a chain without a name is called by its number', () => {
	const chains: Chain[] = [{ name: ' ', records: '', steps: [{ table: 'shop.customers', conditions: [] }] }];
	const problems = buildChainProblems(project(['customers.td'], chains), [CUSTOMERS]);
	assert.deepEqual(problems, [{ chain: 0, kind: 'chain-records-missing', message: 'Chain "#1" has no number of chains to create.' }]);
});

test('a project without chains has no problems with them', () => {
	assert.deepEqual(buildChainProblems(project(['customers.td']), [CUSTOMERS]), []);
	assert.deepEqual(buildChainProblems(createEmptyProject('Shop'), []), []);
});
