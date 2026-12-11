import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildOutputFiles } from './outputFiles';
import { createEmptyProject } from './model';
import { Column, FkCondition, Relation, Table, createEmptyTable } from '../table/model';
import type { TableItem } from '../workspace/items';

// The list of files a run will write, with the number of records it estimates for each.

function column(name: string, marks: Partial<Column> = {}): Column {
	return { name, type: 'string', pk: false, fk: false, fkTable: '', fkColumn: '', description: '', hidden: false, unique: false, nullPercent: '', ...marks };
}

function item(relativePath: string, name: string, columns: Column[], relations?: Relation[]): TableItem {
	const table: Table = { ...createEmptyTable(name), schema: 'shop', columns, ...(relations ? { relations } : {}) };
	return { relativePath, table, label: `shop.${name}` } as TableItem;
}

/** One relationship that has the given conditions for a foreign key column, and asks for `additional` more such records. */
function relation(column: string, conditions: FkCondition[], additional?: string, records = ''): Relation {
	return { name: '', records, keys: [{ column, conditions, ...(additional !== undefined ? { additionalRecords: additional } : {}) }] };
}

const CUSTOMERS = item('customers.td', 'customers', [column('id', { pk: true }), column('status')]);

const ORDER_COLUMNS = [column('id', { pk: true }), column('customer', { fk: true, fkTable: 'shop.customers', fkColumn: 'id' })];
const ACTIVE: FkCondition[] = [{ column: 'status', operator: '=', value: 'active' }];

function orders(conditions?: FkCondition[], additional?: string): TableItem {
	return item('orders.td', 'orders', ORDER_COLUMNS, conditions ? [relation('customer', conditions, additional)] : undefined);
}

/** The orders with relationships of their own choosing. */
function ordersWith(relations: Relation[]): TableItem {
	return item('orders.td', 'orders', ORDER_COLUMNS, relations);
}

/** The estimate of every table of a project of customers, their orders and the positions of those. */
function estimates(orderItem: TableItem, positions?: TableItem): (number | undefined)[][] {
	const project = createEmptyProject('Shop');
	project.tables = [{ path: 'customers.td', records: '100' }, { path: 'orders.td', records: '2..5' }];
	const entries = [CUSTOMERS, orderItem];
	if (positions) {
		project.tables.push({ path: 'positions.td', records: '1..3' });
		entries.push(positions);
	}
	return buildOutputFiles(project, entries).map((row) => [row.estimatedMin, row.estimatedMax]);
}

test('a table at a foreign key is estimated from the count of the table it points at', () => {
	assert.deepEqual(estimates(orders()), [[100, 100], [200, 500]]);
	assert.deepEqual(estimates(orders([])), [[100, 100], [200, 500]]);
});

test('conditions on that foreign key leave open how many records are pointed at: from none to all', () => {
	const narrowed = orders(ACTIVE);
	assert.deepEqual(estimates(narrowed), [[100, 100], [0, 500]]);
	// …and so for everything that hangs on such a table.
	const positions = item('positions.td', 'positions', [column('order', { fk: true, fkTable: 'shop.orders', fkColumn: 'id' })]);
	assert.deepEqual(estimates(narrowed, positions), [[100, 100], [0, 500], [0, 1500]]);
});

// Records a relationship adds to the table a foreign key points at (see RelationKey.additionalRecords).

test('additional records come on top of the table they are created in, and of everything that hangs on it', () => {
	const narrowed = orders(ACTIVE, '10');
	// 110 customers; the 10 that were created to be active are certain to have orders, the others may.
	assert.deepEqual(estimates(narrowed), [[110, 110], [20, 550]]);
	const positions = item('positions.td', 'positions', [column('order', { fk: true, fkTable: 'shop.orders', fkColumn: 'id' })]);
	assert.deepEqual(estimates(narrowed, positions), [[110, 110], [20, 550], [20, 1650]]);
});

test('a foreign key that does not decide the rows adds its records all the same', () => {
	const invoices = item(
		'positions.td',
		'invoices',
		[column('order', { fk: true, fkTable: 'shop.orders', fkColumn: 'id' }), column('payer', { fk: true, fkTable: 'shop.customers', fkColumn: 'id' })],
		[relation('payer', ACTIVE, '4')],
	);
	// 104 customers, 2..5 orders for each of them, 1..3 invoices for each order.
	assert.deepEqual(estimates(orders(), invoices), [[104, 104], [208, 520], [208, 1560]]);
});

test('a number that is none, or records nobody can create, add nothing to the estimate', () => {
	const asking = (additional: string, conditions = ACTIVE) => orders(conditions, additional);
	assert.deepEqual(estimates(asking('viele')), [[100, 100], [0, 500]]);
	assert.deepEqual(estimates(asking('0')), [[100, 100], [0, 500]]);
	// Without conditions the number does not count: every customer has orders.
	assert.deepEqual(estimates(asking('10', [])), [[100, 100], [200, 500]]);
});

// Several relationships: each creates records of its own for the records the foreign key can point at in it.

test('every relationship adds what it creates to the estimate', () => {
	const blocked: FkCondition[] = [{ column: 'status', operator: '=', value: 'blocked' }];
	// Two narrowed ones: from none to twice what all customers would get.
	assert.deepEqual(estimates(ordersWith([relation('customer', ACTIVE), relation('customer', blocked)])), [[100, 100], [0, 1000]]);
	// One of them is open to every customer: those records are certain.
	assert.deepEqual(estimates(ordersWith([relation('customer', ACTIVE), { name: 'all', records: '', keys: [] }])), [[100, 100], [200, 1000]]);
	// What each has created to point at is certain to get records, in its own relationship.
	assert.deepEqual(estimates(ordersWith([relation('customer', ACTIVE, '10'), relation('customer', blocked, '5')])), [[115, 115], [30, 1150]]);
});

test('a relationship with a number of records of its own is estimated with that number', () => {
	const single = ordersWith([relation('customer', ACTIVE, '10', '1'), { name: 'all', records: '0..2', keys: [] }]);
	// 110 customers: 10 certain ones with one record, and none to two for every one of them.
	assert.deepEqual(estimates(single), [[110, 110], [10, 330]]);
	// A number that is none leaves the estimate open, as one of the project does.
	assert.deepEqual(estimates(ordersWith([{ name: '', records: 'viele', keys: [] }])), [[100, 100], [undefined, undefined]]);
});
