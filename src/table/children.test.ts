import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generatorsById } from '../generator/base';
import { BUILTIN_GENERATORS } from '../generator/builtins';
import { ownForeignKeysOf } from '../generator/types';
import type { KnownTableRef } from '../generator/types';
import { referenceSites } from '../refs/sites';
import { Column, StructureNode, Table, createEmptyTable, createStructureNode, embeddedTables, logicalTableName } from './model';
import { buildRequiredEdges, buildTableRefEdges, computeRequiredClosure, lateColumnNames, nestedTableLabels } from './references';
import { parseTableText, serializeTable } from './toml';
import { findTableCycle, validateTable } from './validation';

// Child records nested in the file of their parent: the `children` nodes of a target structure.

function column(name: string, overrides: Partial<Column> = {}): Column {
	return { name, type: 'string', pk: false, fk: false, fkTable: '', fkColumn: '', description: '', hidden: false, unique: false, nullPercent: '', generator: { id: 'default', params: {} }, ...overrides };
}

const value = (name: string, source = name): StructureNode => ({ ...createStructureNode('value', name), source });

function children(name: string, table: string, via: string, nodes: StructureNode[] = []): StructureNode {
	return { ...createStructureNode('children', name), table, via, children: nodes };
}

function orders(nodes: StructureNode[], format = 'json'): Table {
	const table: Table = { ...createEmptyTable('orders'), schema: 'shop', columns: [column('order_id', { pk: true }), column('customer')] };
	table.output.format = format;
	table.output.json.nodes = nodes;
	table.output.xml.nodes = nodes;
	return table;
}

const LINES: Table = {
	...createEmptyTable('lines'),
	schema: 'shop',
	columns: [column('line_id', { pk: true }), column('order_id', { fk: true, fkTable: 'shop.orders', fkColumn: 'order_id', generator: { id: 'foreign-key', params: {} } }), column('qty')],
};
const PARCELS: Table = {
	...createEmptyTable('parcels'),
	schema: 'shop',
	columns: [column('parcel_id', { pk: true }), column('line_id', { fk: true, fkTable: 'shop.lines', fkColumn: 'line_id', generator: { id: 'foreign-key', params: {} } })],
};

const known = (...tables: Table[]): KnownTableRef[] =>
	tables.map((table) => ({ label: logicalTableName(table), columns: table.columns.map((item) => item.name), foreignKeys: ownForeignKeysOf(table.columns) }));

const NESTED = [value('id', 'order_id'), children('lines', 'shop.lines', 'order_id', [value('qty'), children('parcels', 'shop.parcels', 'line_id', [value('nr', 'parcel_id')])])];

test('a children node is written with its table and its link, and read back as it was', () => {
	const table = orders(NESTED);
	const text = serializeTable(table);
	assert.match(text, /\[\[output\.json\.nodes\]\]\nname = "lines"\nkind = "children"\ntable = "shop\.lines"\nvia = "order_id"\n/);
	assert.match(text, /name = "parcels"\nkind = "children"\ndepth = 1\ntable = "shop\.parcels"\nvia = "line_id"\n/);
	assert.deepEqual(parseTableText(text).output.json.nodes, NESTED);
	// Written by the serializer, the file is the serializer's own: reading and writing it changes nothing.
	assert.equal(serializeTable(parseTableText(text)), text);
});

test('other nodes carry neither a table nor a link', () => {
	const read = parseTableText(serializeTable(orders([value('id', 'order_id')])));
	assert.deepEqual(Object.keys(read.output.json.nodes[0]).sort(), ['children', 'kind', 'name', 'source', 'sourceKind', 'valueType']);
});

test('the tables a structure nests, at any depth', () => {
	assert.deepEqual(embeddedTables(NESTED), ['shop.lines', 'shop.parcels']);
	assert.deepEqual(embeddedTables([value('id')]), []);
	assert.deepEqual(embeddedTables([children('x', ' ', 'a')]), []);
});

test('only the structure of the file type that is written counts', () => {
	assert.deepEqual(nestedTableLabels(orders(NESTED, 'json')), ['shop.lines', 'shop.parcels']);
	assert.deepEqual(nestedTableLabels(orders(NESTED, 'xml')), ['shop.lines', 'shop.parcels']);
	assert.deepEqual(nestedTableLabels(orders(NESTED, 'csv')), []);
	assert.deepEqual(nestedTableLabels(orders(NESTED, 'custom:envelope')), ['shop.lines', 'shop.parcels']);
});

const entries = (parent: Table) => [
	{ relativePath: 'orders.td', label: 'shop.orders', table: parent },
	{ relativePath: 'lines.td', label: 'shop.lines', table: LINES },
	{ relativePath: 'parcels.td', label: 'shop.parcels', table: PARCELS },
];

test('a project that has the parent needs the tables nested in its file', () => {
	const closure = computeRequiredClosure(new Set(['orders.td']), entries(orders(NESTED)), [...BUILTIN_GENERATORS]);
	// (The parent itself is in the set too: its children point back at it.)
	assert.deepEqual([...closure].sort(), ['lines.td', 'orders.td', 'parcels.td']);
	// Without the nesting the parent stands alone.
	assert.deepEqual([...computeRequiredClosure(new Set(['orders.td']), entries(orders([])), [...BUILTIN_GENERATORS])], []);
});

test('a parent that nests its children is no cycle', () => {
	const edges = buildTableRefEdges(entries(orders(NESTED)), [...BUILTIN_GENERATORS]);
	assert.deepEqual(edges.get('shop.orders'), undefined);
	assert.equal(findTableCycle('shop.orders', edges), null);
	assert.equal(findTableCycle('shop.lines', edges), null);
	// The edges that say what a run needs go both ways, and that is fine.
	const required = buildRequiredEdges(entries(orders(NESTED)), [...BUILTIN_GENERATORS]);
	assert.deepEqual(required.get('orders.td')?.sort(), ['lines.td', 'parcels.td']);
	assert.deepEqual(required.get('lines.td'), ['orders.td']);
});

const kinds = (table: Table, tables: KnownTableRef[]) =>
	validateTable(table, tables, [...BUILTIN_GENERATORS]).map((issue) => `${issue.kind}(${issue.nodePath ?? ''}${issue.detail ? `: ${issue.detail}` : ''})`);

test('a nesting that fits has nothing to report', () => {
	assert.deepEqual(kinds(orders(NESTED), known(LINES, PARCELS)), []);
	assert.deepEqual(kinds(orders(NESTED, 'xml'), known(LINES, PARCELS)), []);
});

const INVALID: [name: string, nodes: StructureNode[], expected: string[]][] = [
	['no table', [children('lines', '', '')], ['output-children-table-missing(lines)']],
	['a table that is not there', [children('lines', 'shop.gone', 'order_id')], ['output-children-table-not-found(lines: shop.gone)']],
	['no link', [children('lines', 'shop.lines', '')], ['output-children-via-invalid(lines: shop.lines)']],
	['a link that is no foreign key', [children('lines', 'shop.lines', 'qty')], ['output-children-via-invalid(lines: shop.lines.qty)']],
	['a foreign key to another table', [children('parcels', 'shop.parcels', 'line_id')], ['output-children-via-invalid(parcels: shop.parcels.line_id)']],
	['a leaf mapped to a column the child does not have', [children('lines', 'shop.lines', 'order_id', [value('customer')])], ['output-mapping-column-not-found(lines.customer: customer)']],
	['a leaf of the child without a column', [children('lines', 'shop.lines', 'order_id', [value('qty', '')])], ['output-mapping-missing(lines.qty)']],
	['a node without a name', [children('', 'shop.lines', 'order_id')], ['output-node-unnamed()']],
	[
		'children of children linked to the wrong level',
		[children('lines', 'shop.lines', 'order_id', [children('again', 'shop.lines', 'order_id')])],
		['output-children-via-invalid(lines.again: shop.lines.order_id)'],
	],
];

for (const [name, nodes, expected] of INVALID) {
	test(`a nesting with ${name} is reported`, () => {
		assert.deepEqual(kinds(orders(nodes), known(LINES, PARCELS)), expected);
	});
}

test('a structure that is not written is not checked', () => {
	assert.deepEqual(kinds(orders([children('lines', 'shop.gone', '')], 'csv'), known(LINES)), []);
});

test('where the foreign keys of a table are not known, its link is taken on trust', () => {
	const names: KnownTableRef[] = [{ label: 'shop.lines', columns: ['line_id', 'order_id', 'qty'] }];
	assert.deepEqual(kinds(orders([children('lines', 'shop.lines', 'whatever')]), names), []);
});

test('a rename finds the table, the link and the columns of the nested table', () => {
	const table = orders(NESTED);
	const sites = referenceSites(table, 'shop.orders', generatorsById(BUILTIN_GENERATORS)).filter((site) => site.field === 'structure');
	const lines = sites.map((site) => {
		const symbol = site.symbol;
		return `${site.detail} -> ${symbol.kind === 'table' ? symbol.label : symbol.kind === 'column' ? `${symbol.table}.${symbol.column}` : '?'}`;
	});
	assert.deepEqual(lines, [
		'json.id -> shop.orders.order_id',
		'json.lines -> shop.lines',
		'json.lines -> shop.lines.order_id',
		// Below the nesting a leaf reads the nested table, not the one the file belongs to.
		'json.lines.qty -> shop.lines.qty',
		'json.lines.parcels -> shop.parcels',
		'json.lines.parcels -> shop.parcels.line_id',
		'json.lines.parcels.nr -> shop.parcels.parcel_id',
		'xml.id -> shop.orders.order_id',
		'xml.lines -> shop.lines',
		'xml.lines -> shop.lines.order_id',
		'xml.lines.qty -> shop.lines.qty',
		'xml.lines.parcels -> shop.parcels',
		'xml.lines.parcels -> shop.parcels.line_id',
		'xml.lines.parcels.nr -> shop.parcels.parcel_id',
	]);
	for (const site of sites) {
		if (site.symbol.kind === 'table' && site.symbol.label === 'shop.lines') {
			site.rename('shop.positions');
		}
		if (site.symbol.kind === 'column' && site.symbol.table === 'shop.lines' && site.symbol.column === 'qty') {
			site.rename('quantity');
		}
	}
	const [, nested] = table.output.json.nodes;
	assert.deepEqual([nested.table, nested.via, nested.children[0].source], ['shop.positions', 'order_id', 'quantity']);
});

// Foreign keys that are filled in afterwards (see Column.fkDeferred): what
// they reference does not have to be generated first, so it closes no circle.

function mutual(deferred: boolean, extra: Column[] = []): { relativePath: string; label: string; table: Table }[] {
	const holders: Table = {
		...createEmptyTable('holders'),
		schema: 'shop',
		columns: [
			column('id', { pk: true }),
			column('main_card', { fk: true, fkTable: 'shop.cards', fkColumn: 'no', fkDeferred: deferred, generator: { id: 'foreign-key', params: {} } }),
			...extra,
		],
	};
	const cards: Table = {
		...createEmptyTable('cards'),
		schema: 'shop',
		columns: [column('no', { pk: true }), column('holder', { fk: true, fkTable: 'shop.holders', fkColumn: 'id', generator: { id: 'foreign-key', params: {} } })],
	};
	return [
		{ relativePath: 'holders.td', label: 'shop.holders', table: holders },
		{ relativePath: 'cards.td', label: 'shop.cards', table: cards },
	];
}

test('two tables that reference each other are a circle, until one of the foreign keys waits', () => {
	const circle = buildTableRefEdges(mutual(false), [...BUILTIN_GENERATORS]);
	assert.deepEqual(findTableCycle('shop.holders', circle), ['shop.holders', 'shop.cards', 'shop.holders']);

	const resolved = buildTableRefEdges(mutual(true), [...BUILTIN_GENERATORS]);
	assert.equal(findTableCycle('shop.holders', resolved), null);
	assert.equal(findTableCycle('shop.cards', resolved), null);
	// Only the order of generation leaves the foreign key out...
	assert.deepEqual([...resolved], [['shop.cards', ['shop.holders']]]);
	// ...the table it points at still has to be part of a run.
	assert.deepEqual([...computeRequiredClosure(new Set(['holders.td']), mutual(true), [...BUILTIN_GENERATORS])].sort(), ['cards.td', 'holders.td']);
});

test('a column that reads a foreign key which waits is late with it, and what it references closes no circle either', () => {
	const kind = column('card_kind', { generator: { id: 'related', params: { fk: 'main_card', column: 'kind' } } });
	const entriesWith = mutual(true, [kind, column('note')]);
	const byId = generatorsById([...BUILTIN_GENERATORS]);
	assert.deepEqual([...lateColumnNames(entriesWith[0].table, 'shop.holders', byId)], ['main_card', 'card_kind']);
	assert.deepEqual([...lateColumnNames(entriesWith[1].table, 'shop.cards', byId)], []);
	assert.equal(findTableCycle('shop.holders', buildTableRefEdges(entriesWith, [...BUILTIN_GENERATORS])), null);
	// Without the mark the same column is part of the circle.
	assert.notEqual(findTableCycle('shop.holders', buildTableRefEdges(mutual(false, [kind]), [...BUILTIN_GENERATORS])), null);
});

test('a reference to the table itself never waits', () => {
	const tree: Table = {
		...createEmptyTable('nodes'),
		schema: 'shop',
		columns: [column('id', { pk: true }), column('parent', { fk: true, fkTable: 'shop.nodes', fkColumn: 'id', fkDeferred: true })],
	};
	assert.deepEqual([...lateColumnNames(tree, 'shop.nodes', generatorsById([...BUILTIN_GENERATORS]))], []);
});
