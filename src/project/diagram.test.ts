import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildProjectDiagram } from './diagram';
import { createEmptyProject } from './model';
import { Column, Table, createEmptyTable } from '../table/model';

function column(name: string, marks: Partial<Column> = {}): Column {
	return {
		name,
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
		...marks,
	};
}

function table(schema: string, name: string, columns: Column[]): Table {
	return { ...createEmptyTable(name), schema, columns };
}

const customers = table('shop', 'customers', [
	column('customer_id', { pk: true }),
	column('email'),
	column('name'),
	column('', { type: '' }),
]);
const orders = table('shop', 'orders', [
	column('order_id', { pk: true }),
	column('customer', { fk: true, fkTable: 'shop.customers', fkColumn: 'email' }),
	column('note', { hidden: true }),
]);

function diagramOf(...tables: [path: string, table: Table][]) {
	const project = createEmptyProject('demo');
	project.tables = tables.map(([path]) => ({ path }));
	return buildProjectDiagram(
		project,
		tables.map(([relativePath, entry]) => ({ relativePath, table: entry })),
		[],
	);
}

test('a box carries every named column, key or not', () => {
	const diagram = diagramOf(['customers.td', customers], ['orders.td', orders]);
	const box = diagram.tables.find((item) => item.label === 'shop.customers');
	assert.deepEqual(
		box?.columns.map((item) => item.name),
		['customer_id', 'email', 'name'],
	);
});

test('PK and FK columns are key columns', () => {
	const diagram = diagramOf(['customers.td', customers], ['orders.td', orders]);
	const box = diagram.tables.find((item) => item.label === 'shop.orders');
	assert.deepEqual(
		box?.columns.map((item) => [item.name, item.key]),
		[
			['order_id', true],
			['customer', true],
			['note', false],
		],
	);
});

test('the column a foreign key points at is a key column, primary key or not', () => {
	const diagram = diagramOf(['customers.td', customers], ['orders.td', orders]);
	const box = diagram.tables.find((item) => item.label === 'shop.customers');
	assert.deepEqual(
		box?.columns.map((item) => [item.name, item.key]),
		[
			['customer_id', true],
			['email', true],
			['name', false],
		],
	);
	assert.deepEqual(diagram.edges, [
		{ fromTable: 'shop.orders', fromColumn: 'customer', toTable: 'shop.customers', toColumn: 'email' },
	]);
});

test('without the referencing table in the project, its target is no key column', () => {
	const diagram = diagramOf(['customers.td', customers]);
	assert.deepEqual(
		diagram.tables[0].columns.map((item) => [item.name, item.key]),
		[
			['customer_id', true],
			['email', false],
			['name', false],
		],
	);
});

test('a hidden column stays marked as hidden', () => {
	const diagram = diagramOf(['customers.td', customers], ['orders.td', orders]);
	const note = diagram.tables.find((item) => item.label === 'shop.orders')?.columns.find((item) => item.name === 'note');
	assert.equal(note?.hidden, true);
});
