import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChainSource } from './chains';
import { buildOutputFiles } from './outputFiles';
import { createEmptyProject } from './model';
import { Column, FkCondition, Table, createEmptyTable } from '../table/model';
import type { TableItem } from '../workspace/items';

// The list of files a run will write, with the number of records it estimates for each.

function column(name: string, marks: Partial<Column> = {}): Column {
	return { name, type: 'string', pk: false, fk: false, fkTable: '', fkColumn: '', description: '', hidden: false, unique: false, nullPercent: '', ...marks };
}

function item(relativePath: string, name: string, columns: Column[]): TableItem {
	const table: Table = { ...createEmptyTable(name), schema: 'shop', columns };
	return { relativePath, table, label: `shop.${name}` } as TableItem;
}

const CUSTOMERS = item('customers.td', 'customers', [column('id', { pk: true }), column('status')]);

function orders(fkConditions?: FkCondition[]): TableItem {
	return item('orders.td', 'orders', [column('id', { pk: true }), column('customer', { fk: true, fkTable: 'shop.customers', fkColumn: 'id', fkConditions })]);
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
	const narrowed = orders([{ column: 'status', operator: '=', value: 'active' }]);
	assert.deepEqual(estimates(narrowed), [[100, 100], [0, 500]]);
	// …and so for everything that hangs on such a table.
	const positions = item('positions.td', 'positions', [column('order', { fk: true, fkTable: 'shop.orders', fkColumn: 'id' })]);
	assert.deepEqual(estimates(narrowed, positions), [[100, 100], [0, 500], [0, 1500]]);
});

// Records a foreign key adds to the table it points at (see Column.fkAdditionalRecords).

test('additional records come on top of the table they are created in, and of everything that hangs on it', () => {
	const narrowed = item('orders.td', 'orders', [
		column('id', { pk: true }),
		column('customer', { fk: true, fkTable: 'shop.customers', fkColumn: 'id', fkConditions: [{ column: 'status', operator: '=', value: 'active' }], fkAdditionalRecords: '10' }),
	]);
	// 110 customers; the 10 that were created to be active are certain to have orders, the others may.
	assert.deepEqual(estimates(narrowed), [[110, 110], [20, 550]]);
	const positions = item('positions.td', 'positions', [column('order', { fk: true, fkTable: 'shop.orders', fkColumn: 'id' })]);
	assert.deepEqual(estimates(narrowed, positions), [[110, 110], [20, 550], [20, 1650]]);
});

test('a foreign key that does not decide the rows adds its records all the same', () => {
	const invoices = item('positions.td', 'invoices', [
		column('order', { fk: true, fkTable: 'shop.orders', fkColumn: 'id' }),
		column('payer', { fk: true, fkTable: 'shop.customers', fkColumn: 'id', fkConditions: [{ column: 'status', operator: '=', value: 'active' }], fkAdditionalRecords: '4' }),
	]);
	// 104 customers, 2..5 orders for each of them, 1..3 invoices for each order.
	assert.deepEqual(estimates(orders(), invoices), [[104, 104], [208, 520], [208, 1560]]);
});

test('a number that is none, or records nobody can create, add nothing to the estimate', () => {
	const asking = (fkAdditionalRecords: string, fkConditions = [{ column: 'status', operator: '=', value: 'active' }]) =>
		item('orders.td', 'orders', [column('id', { pk: true }), column('customer', { fk: true, fkTable: 'shop.customers', fkColumn: 'id', fkConditions, fkAdditionalRecords })]);
	assert.deepEqual(estimates(asking('viele')), [[100, 100], [0, 500]]);
	assert.deepEqual(estimates(asking('0')), [[100, 100], [0, 500]]);
	// Without conditions the number does not count: every customer has orders.
	assert.deepEqual(estimates(asking('10', [])), [[100, 100], [200, 500]]);
});

// Chains of linked records (see Chain in chain/model.ts) add one record per
// step, as often as the project asks for the chain.

test('a chain adds its records to the tables of its steps, and none where a step takes a record its parent gets anyway', () => {
	const project = createEmptyProject('Shop');
	project.tables = [{ path: 'customers.td', records: '100' }, { path: 'orders.td', records: '0..2' }];
	const chain = (name: string, steps: { table: string; link?: { table: string; column: string } }[]): ChainSource => ({
		relativePath: `${name}.tdchain`,
		name,
		chain: { name, description: '', steps: steps.map((step) => ({ ...step, conditions: [] })) },
	});
	const alone = chain('alone', [{ table: 'shop.customers' }]);
	const pair = chain('pair', [{ table: 'shop.customers' }, { table: 'shop.orders', link: { table: 'shop.orders', column: 'customer' } }]);
	const estimatesWith = (selected: { name: string; records: string }[], orderItem = orders()) =>
		buildOutputFiles({ ...project, chains: selected }, [CUSTOMERS, orderItem], [], null, [], [alone, pair]).map((row) => [row.estimatedMin, row.estimatedMax]);

	// A chain nobody selects adds nothing.
	assert.deepEqual(estimatesWith([]), [[100, 100], [0, 200]]);
	// Customers only: seven more of them, each with the orders any customer gets.
	assert.deepEqual(estimatesWith([{ name: 'alone', records: '7' }]), [[107, 107], [0, 214]]);
	// Customer and order: the order is one of that customer's — there for certain, but not on top.
	assert.deepEqual(estimatesWith([{ name: 'pair', records: '7' }]), [[107, 107], [7, 214]]);
	// With conditions on that foreign key only the customers of the chain are certain to have orders.
	assert.deepEqual(estimatesWith([{ name: 'pair', records: '7' }], orders([{ column: 'status', operator: '=', value: 'active' }])), [[107, 107], [7, 214]]);
	// A chain with a problem, and one that is not there, create nothing.
	assert.deepEqual(estimatesWith([{ name: 'pair', records: 'x' }]), [[100, 100], [0, 200]]);
	assert.deepEqual(estimatesWith([{ name: 'gone', records: '7' }]), [[100, 100], [0, 200]]);
});
