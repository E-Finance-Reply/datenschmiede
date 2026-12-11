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

/** One relationship that has the given conditions for a foreign key column — and, with `createMissing`, the records it is missing created. */
function relation(column: string, conditions: FkCondition[], createMissing = false, share = ''): Relation {
	return { name: '', share, keys: [{ column, conditions, ...(createMissing ? { createMissing } : {}) }] };
}

const CUSTOMERS = item('customers.td', 'customers', [column('id', { pk: true }), column('status')]);

const ORDER_COLUMNS = [column('id', { pk: true }), column('customer', { fk: true, fkTable: 'shop.customers', fkColumn: 'id' })];
const ACTIVE: FkCondition[] = [{ column: 'status', operator: '=', value: 'active' }];

function orders(conditions?: FkCondition[], createMissing = false): TableItem {
	return item('orders.td', 'orders', ORDER_COLUMNS, conditions ? [relation('customer', conditions, createMissing)] : undefined);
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

// Records a relationship has created in the table a foreign key points at (see RelationKey.createMissing).

test('a missing record may come on top of the table it is created in, and of everything that hangs on it', () => {
	const narrowed = orders(ACTIVE, true);
	// 100 customers, or one more — who is then active and certain to have orders; the others may.
	assert.deepEqual(estimates(narrowed), [[100, 101], [2, 505]]);
	const positions = item('positions.td', 'positions', [column('order', { fk: true, fkTable: 'shop.orders', fkColumn: 'id' })]);
	assert.deepEqual(estimates(narrowed, positions), [[100, 101], [2, 505], [2, 1515]]);
});

test('a foreign key that does not decide the rows may have its record created all the same', () => {
	const invoices = item(
		'positions.td',
		'invoices',
		[column('order', { fk: true, fkTable: 'shop.orders', fkColumn: 'id' }), column('payer', { fk: true, fkTable: 'shop.customers', fkColumn: 'id' })],
		[relation('payer', ACTIVE, true)],
	);
	// 100 or 101 customers, 2..5 orders for each of them, 1..3 invoices for each order.
	assert.deepEqual(estimates(orders(), invoices), [[100, 101], [200, 505], [200, 1515]]);
});

test('a unique foreign key of a table with a count of its own may need a record for each of its records', () => {
	const holder = column('holder', { fk: true, fkTable: 'shop.customers', fkColumn: 'id', unique: true, fkDeferred: true });
	const estimated = (relations: Relation[], records = '30') => {
		const project = createEmptyProject('Shop');
		project.tables = [{ path: 'customers.td', records: '100' }, { path: 'vouchers.td', records }];
		return buildOutputFiles(project, [CUSTOMERS, item('vouchers.td', 'vouchers', [holder], relations)]).map((row) => [row.estimatedMin, row.estimatedMax]);
	};
	// Thirty vouchers, each for a customer of its own who has to be active: up to thirty more customers.
	assert.deepEqual(estimated([relation('holder', ACTIVE, true)]), [[100, 130], [30, 30]]);
	// Of two relationships only the second asks: a third of the vouchers are its own.
	assert.deepEqual(estimated([relation('holder', ACTIVE, false, '2'), relation('holder', ACTIVE, true, '1')]), [[100, 110], [30, 30]]);
	// Shares that cannot be read, or a count that cannot: one record is what is certain to be asked for at most.
	assert.deepEqual(estimated([relation('holder', ACTIVE, false, 'viel'), relation('holder', ACTIVE, true, '1')]), [[100, 101], [30, 30]]);
	assert.deepEqual(estimated([relation('holder', ACTIVE, true)], 'viele'), [[100, 101], [undefined, undefined]]);
});

test('a tick nobody can act on adds nothing to the estimate', () => {
	// Without conditions there is nothing for a record to be missing: every customer has orders.
	assert.deepEqual(estimates(orders([], true)), [[100, 100], [200, 500]]);
	// A table led by a lookup list gets one record per list row, and no more.
	const project = createEmptyProject('Shop');
	project.tables = [{ path: 'customers.td' }, { path: 'orders.td', records: '2..5' }];
	const led = { ...CUSTOMERS, table: { ...CUSTOMERS.table, drivingLookup: 'people' } } as TableItem;
	const lookups = [{ name: 'people', lookup: { rows: new Array(7).fill({ values: [], weight: '1' }) } }] as unknown as Parameters<typeof buildOutputFiles>[2];
	assert.deepEqual(buildOutputFiles(project, [led, orders(ACTIVE, true)], lookups).map((row) => [row.estimatedMin, row.estimatedMax]), [[7, 7], [0, 35]]);
});

// Several relationships: each creates records of its own for the records the foreign key can point at in it.

test('every relationship adds what it creates to the estimate', () => {
	const blocked: FkCondition[] = [{ column: 'status', operator: '=', value: 'blocked' }];
	// Two narrowed ones: from none to twice what all customers would get.
	assert.deepEqual(estimates(ordersWith([relation('customer', ACTIVE), relation('customer', blocked)])), [[100, 100], [0, 1000]]);
	// One of them is open to every customer: those records are certain.
	assert.deepEqual(estimates(ordersWith([relation('customer', ACTIVE), { name: 'all', share: '', keys: [] }])), [[100, 100], [200, 1000]]);
	// The record each may have created to point at is certain to get records, in its own relationship.
	assert.deepEqual(estimates(ordersWith([relation('customer', ACTIVE, true), relation('customer', blocked, true)])), [[100, 102], [4, 1020]]);
	// A share says nothing where the foreign key decides the records.
	assert.deepEqual(estimates(ordersWith([relation('customer', ACTIVE, false, '90'), relation('customer', blocked, false, '10')])), [[100, 100], [0, 1000]]);
});
