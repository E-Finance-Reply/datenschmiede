import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildProjectDiagram } from './diagram';
import { createEmptyProject } from './model';
import { Column, Relation, Table, createEmptyTable } from '../table/model';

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

/** The orders with the given relationships. */
function related(relations: Relation[]): Table {
	return { ...orders, relations };
}

test('an edge names the conditions a relationship has for its foreign key, and none where there are none', () => {
	const narrowed = related([
		{
			name: '',
			share: '',
			keys: [
				{
					column: 'customer',
					conditions: [
						{ column: 'name', operator: '!=', value: '' },
						{ column: 'email', operator: 'in', value: 'a@x.de, b@x.de' },
						{ column: 'name', operator: '=', value: 'Ada', connector: 'or' },
					],
				},
			],
		},
	]);
	const [edge] = diagramOf(['customers.td', customers], ['orders.td', narrowed]).edges;
	assert.deepEqual(edge.conditions, ['name != ∅ and email in a@x.de, b@x.de or name = Ada']);
	// The words between the conditions are the reader's, where the caller knows them.
	const project = createEmptyProject('demo');
	project.tables = [{ path: 'customers.td' }, { path: 'orders.td' }];
	const entries = [
		{ relativePath: 'customers.td', table: customers },
		{ relativePath: 'orders.td', table: narrowed },
	];
	const translated = buildProjectDiagram(project, entries, [], null, { and: 'und', or: 'oder' });
	assert.deepEqual(translated.edges[0].conditions, ['name != ∅ und email in a@x.de, b@x.de oder name = Ada']);
	const [plain] = diagramOf(['customers.td', customers], ['orders.td', orders]).edges;
	assert.equal(plain.conditions, undefined);
	// A relationship that says nothing about the foreign key leaves the edge as it is.
	const [silent] = diagramOf(['customers.td', customers], ['orders.td', related([{ name: 'x', share: '2', keys: [] }])]).edges;
	assert.equal(silent.conditions, undefined);
});

test('an edge tells several relationships apart by their names', () => {
	const several = related([
		{ name: 'named', share: '70', keys: [{ column: 'customer', conditions: [{ column: 'name', operator: '=', value: 'Ada' }] }] },
		{ name: '', share: '', keys: [] },
		{ name: '', share: '', keys: [{ column: 'customer', conditions: [{ column: 'name', operator: '=', value: 'Grace' }] }] },
	]);
	const [edge] = diagramOf(['customers.td', customers], ['orders.td', several]).edges;
	// The one without a name is told by its position.
	assert.deepEqual(edge.conditions, ['named: name = Ada', '3: name = Grace']);
	// A single relationship is only named where it has a name.
	const single = related([{ name: 'named', share: '', keys: [{ column: 'customer', conditions: [{ column: 'name', operator: '=', value: 'Ada' }] }] }]);
	assert.deepEqual(diagramOf(['customers.td', customers], ['orders.td', single]).edges[0].conditions, ['named: name = Ada']);
});

test('an edge says where a relationship has the records it is missing created in the table it points at', () => {
	const asking = (...createMissing: boolean[]) =>
		related(createMissing.map((tick) => ({ name: '', share: '', keys: [{ column: 'customer', conditions: [{ column: 'name', operator: '!=', value: '' }], createMissing: tick }] })));
	const creates = (orderTable: Table) => diagramOf(['customers.td', customers], ['orders.td', orderTable]).edges[0].createsMissing;
	assert.equal(creates(asking(true)), true);
	assert.equal(creates(asking(false)), undefined);
	assert.equal(creates(orders), undefined);
	// One of several is enough.
	assert.equal(creates(asking(false, true, false)), true);
	// A tick without conditions asks for nothing.
	assert.equal(creates(related([{ name: '', share: '', keys: [{ column: 'customer', conditions: [], createMissing: true }] }])), undefined);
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

test('a table that refers to itself gets an edge to itself, and stays a table of its own count', () => {
	const staff = table('hr', 'staff', [
		column('nr', { pk: true }),
		column('boss', { fk: true, fkTable: 'hr.staff', fkColumn: 'nr' }),
		column('team', { fk: true, fkTable: 'hr.teams', fkColumn: 'id' }),
	]);
	const teams = table('hr', 'teams', [column('id', { pk: true })]);
	const project = createEmptyProject('demo');
	project.tables = [{ path: 'staff.td' }, { path: 'teams.td' }];
	const diagram = buildProjectDiagram(
		project,
		[
			{ relativePath: 'staff.td', table: staff },
			{ relativePath: 'teams.td', table: teams },
		],
		[{ path: 'staff.td', records: '1..5', secondary: true, referencedTable: 'hr.teams' }],
	);
	assert.deepEqual(diagram.edges, [
		{ fromTable: 'hr.staff', fromColumn: 'boss', toTable: 'hr.staff', toColumn: 'nr' },
		// The first reference to ANOTHER table decides the row count — the loop before it does not.
		{ fromTable: 'hr.staff', fromColumn: 'team', toTable: 'hr.teams', toColumn: 'id', cardinality: '1..5' },
	]);
});

test('a foreign key that is filled in afterwards is marked on its edge and never carries the cardinality', () => {
	const kunden = table('bank', 'kunden', [
		column('id', { pk: true }),
		column('hauptkonto', { fk: true, fkTable: 'bank.konten', fkColumn: 'id', fkDeferred: true }),
		column('berater', { fk: true, fkTable: 'bank.berater', fkColumn: 'id' }),
	]);
	const konten = table('bank', 'konten', [column('id', { pk: true }), column('inhaber', { fk: true, fkTable: 'bank.kunden', fkColumn: 'id' })]);
	const berater = table('bank', 'berater', [column('id', { pk: true })]);
	const project = createEmptyProject('demo');
	project.tables = [{ path: 'kunden.td' }, { path: 'konten.td' }, { path: 'berater.td' }];
	const diagram = buildProjectDiagram(
		project,
		[
			{ relativePath: 'kunden.td', table: kunden },
			{ relativePath: 'konten.td', table: konten },
			{ relativePath: 'berater.td', table: berater },
		],
		[
			{ path: 'kunden.td', records: '3', secondary: true, referencedTable: 'bank.berater' },
			{ path: 'konten.td', records: '1..2', secondary: true, referencedTable: 'bank.kunden' },
			{ path: 'berater.td', records: '5', secondary: false },
		],
	);
	assert.deepEqual(
		diagram.edges.map((edge) => [edge.fromColumn, edge.toTable, edge.deferred ?? false, edge.cardinality ?? '']),
		[
			// The deferred one comes first in the table, yet the second one decides the record count.
			['hauptkonto', 'bank.konten', true, ''],
			['berater', 'bank.berater', false, '3'],
			['inhaber', 'bank.kunden', false, '1..2'],
		],
	);
});
