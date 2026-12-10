import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { generatorsById } from '../generator/base';
import { BUILTIN_GENERATORS } from '../generator/builtins';
import { CustomGenerator } from '../generator/custom';
import { parseGeneratorText } from '../generator/toml';
import { parseLookupText } from '../lookup/csv';
import { Chain } from '../chain/model';
import { parseChainText, serializeChain } from '../chain/toml';
import { Project, chainsOf, createEmptyProject } from '../project/model';
import { parseProjectText, serializeProject } from '../project/toml';
import { Column, Table, createEmptyTable, logicalTableName } from '../table/model';
import { parseTableText, serializeTable } from '../table/toml';
import { ExistingNames, RefWorkspace, Rename, checkRename, lineEdits, planRename } from './rename';
import { ReferenceSite, referenceSites } from './sites';
import { findUsages, projectsListing, withTablePath } from './usages';

/** The sample files of the repository as a workspace: real files, written by the editors. */
function sampleWorkspace(): RefWorkspace {
	const files = (readdirSync('samples', { recursive: true }) as string[])
		.map((entry) => join('samples', entry).replace(/\\/g, '/'))
		.filter((file) => !file.startsWith('samples/output/'))
		.sort();
	const read = (extension: string) => files.filter((file) => file.endsWith(extension)).map((path) => ({ path, text: readFileSync(path, 'utf8') }));
	const generators = read('.tdgen');
	return {
		tables: read('.td'),
		lookups: read('.lkp'),
		generators,
		fileGenerators: read('.filegen'),
		generatorList: [...BUILTIN_GENERATORS, ...generators.map((file) => new CustomGenerator(parseGeneratorText(file.text)))],
	};
}

function column(name: string, overrides: Partial<Column> = {}): Column {
	return { name, type: 'string', pk: false, fk: false, fkTable: '', fkColumn: '', description: '', hidden: false, unique: false, nullPercent: '', ...overrides };
}

const BUILTINS = generatorsById(BUILTIN_GENERATORS);

/** A site as one line: `column.field(detail) -> symbol`. */
function line(table: Table, site: ReferenceSite): string {
	const where = site.columnIndex < 0 ? 'table' : table.columns[site.columnIndex].name;
	const symbol = site.symbol;
	const what =
		symbol.kind === 'table'
			? `table ${symbol.label}`
			: symbol.kind === 'column'
				? `column ${symbol.table}.${symbol.column}`
				: symbol.kind === 'lookupColumn'
					? `lookupColumn ${symbol.lookup}.${symbol.column}`
					: `${symbol.kind} ${symbol.name}`;
	return `${where}.${site.field}${site.detail ? `(${site.detail})` : ''} -> ${what}`;
}

function everyKindOfReference(): Table {
	const table: Table = { ...createEmptyTable('orders'), schema: 'shop' };
	table.drivingLookup = 'regions';
	table.columns = [
		column('id', { pk: true }),
		column('customer', {
			fk: true,
			fkTable: 'shop.customers',
			fkColumn: 'customer_id',
			fkConditions: [{ column: 'status', operator: '=', value: 'status' }, { column: '', operator: '=', value: '' }],
			generator: { id: 'foreign-key', params: {} },
		}),
		column('customer_name', { generator: { id: 'related', params: { fk: 'customer', column: 'name' } } }),
		column('country', { generator: { id: 'lookup', params: { list: 'countries', column: 'code' } } }),
		column('label', { generator: { id: 'combine', params: { template: '{id}-{country}-{id}' } } }),
		column('line', { type: 'integer', generator: { id: 'sequence', params: { restart_by: 'customer' } } }),
		column('check', { generator: { id: 'custom:ean13', params: {} } }),
		column('plain', { generator: { id: 'default', params: {} } }),
	];
	table.output.format = 'custom:envelope';
	table.output.fileName = 'orders_{date}_{column:country}';
	table.output.xlsx.sheetName = '{column: id}';
	table.output.json.nodes = [
		{ name: 'order', kind: 'object', valueType: 'auto', sourceKind: 'column', source: '', children: [
			{ name: 'number', kind: 'value', valueType: 'auto', sourceKind: 'column', source: 'id', children: [] },
			{ name: 'fixed', kind: 'value', valueType: 'auto', sourceKind: 'constant', source: 'id', children: [] },
		] },
	];
	table.output.xml.nodes = [{ name: 'nr', kind: 'attribute', valueType: 'auto', sourceKind: 'column', source: 'id', children: [] }];
	table.output.fixed.fields = [
		{ column: 'id', width: 10, align: 'left', pad: ' ' },
		{ column: '', width: 5, align: 'left', pad: ' ' },
	];
	return table;
}

test('every kind of place a table definition names something', () => {
	const table = everyKindOfReference();
	assert.deepEqual(
		referenceSites(table, 'shop.orders', BUILTINS).map((site) => line(table, site)),
		[
			'customer.fk_table -> table shop.customers',
			'customer.fk_column -> column shop.customers.customer_id',
			// A condition names a column of the table the foreign key leads to; one without a column names nothing.
			'customer.fk_condition -> column shop.customers.status',
			'customer_name.param(fk) -> column shop.orders.customer',
			// The column of the table the foreign key leads to.
			'customer_name.param(column) -> column shop.customers.name',
			'country.param(list) -> lookup countries',
			'country.param(column) -> lookupColumn countries.code',
			// A placeholder used twice is one place.
			'label.placeholder(template) -> column shop.orders.id',
			'label.placeholder(template) -> column shop.orders.country',
			'line.param(restart_by) -> column shop.orders.customer',
			'check.generator -> generator ean13',
			'table.driving_lookup -> lookup regions',
			'table.format -> fileGenerator envelope',
			'table.file_name -> column shop.orders.country',
			'table.sheet_name -> column shop.orders.id',
			'table.structure(json.order.number) -> column shop.orders.id',
			'table.structure(xml.nr) -> column shop.orders.id',
			'table.fixed_field(1) -> column shop.orders.id',
		],
	);
});

test('renaming a site changes exactly its place', () => {
	const table = everyKindOfReference();
	for (const site of referenceSites(table, 'shop.orders', BUILTINS)) {
		if (site.symbol.kind === 'column' && site.symbol.table === 'shop.orders' && site.symbol.column === 'id') {
			site.rename('order_no');
		}
	}
	assert.equal(table.columns[4].generator?.params.template, '{order_no}-{country}-{order_no}');
	assert.equal(table.output.xlsx.sheetName, '{column:order_no}');
	assert.equal(table.output.json.nodes[0].children[0].source, 'order_no');
	// A constant that happens to read "id" is a text, not a column.
	assert.equal(table.output.json.nodes[0].children[1].source, 'id');
	assert.equal(table.output.xml.nodes[0].source, 'order_no');
	assert.equal(table.output.fixed.fields[0].column, 'order_no');
	assert.equal(table.output.fileName, 'orders_{date}_{column:country}');
	// The column itself is no reference to itself: renaming it is the caller's business.
	assert.equal(table.columns[0].name, 'id');
});

const tableOf = (workspace: RefWorkspace, path: string) => parseTableText(workspace.tables.find((file) => file.path === path)?.text ?? '');

function apply(workspace: RefWorkspace, rename: Rename, includeDefinition = true) {
	const plan = planRename(workspace, rename, includeDefinition);
	const after = new Map(plan.edits.map((edit) => [edit.path, parseTableTextOrNull(edit.newText)] as const));
	return { plan, after, paths: plan.edits.map((edit) => `${edit.path}:${edit.sites}`) };
}

function parseTableTextOrNull(text: string): Table | null {
	try {
		return parseTableText(text);
	} catch {
		return null;
	}
}

test('renaming a table follows it into every table that points at it', () => {
	const workspace = sampleWorkspace();
	const { plan, after, paths } = apply(workspace, { kind: 'table', from: 'shop.core.kunden', schema: 'crm', name: 'customers' });
	assert.deepEqual(plan.skipped, []);
	// The table itself, and the foreign key by which its records point at each other.
	assert.ok(paths.includes('samples/tables/core/kunden.td:2'), paths.join(', '));
	const orders = after.get('samples/tables/sales/bestellungen.td');
	assert.ok(orders);
	assert.deepEqual(orders.columns.filter((item) => item.fk).map((item) => item.fkTable), ['crm.customers']);
	const customers = after.get('samples/tables/core/kunden.td');
	assert.deepEqual([customers?.schema, customers?.name], ['crm', 'customers']);
	// Nothing else of the file changed: back to the old name, it is the old file.
	for (const edit of plan.edits) {
		const back = planRename(
			{ ...workspace, tables: workspace.tables.map((file) => plan.edits.find((item) => item.path === file.path) ? { path: file.path, text: plan.edits.find((item) => item.path === file.path)?.newText ?? '' } : file) },
			{ kind: 'table', from: 'crm.customers', schema: 'shop.core', name: 'kunden' },
			true,
		);
		assert.equal(back.edits.find((item) => item.path === edit.path)?.newText, workspace.tables.find((file) => file.path === edit.path)?.text);
	}
});

test('without the definition only the references are touched', () => {
	const workspace = sampleWorkspace();
	const { paths, after } = apply(workspace, { kind: 'table', from: 'shop.core.kunden', schema: 'crm', name: 'customers' }, false);
	assert.ok(paths.includes('samples/tables/sales/bestellungen.td:1'), paths.join(', '));
	// The table's own file is touched for the reference it has to itself — its name is left as its editor set it.
	assert.ok(paths.includes('samples/tables/core/kunden.td:1'), paths.join(', '));
	const customers = after.get('samples/tables/core/kunden.td');
	assert.deepEqual([customers?.schema, customers?.name], ['shop.core', 'kunden']);
	assert.deepEqual(customers?.columns.filter((item) => item.fk).map((item) => item.fkTable), ['crm.customers']);
});

test('renaming a column follows it through its own table and the foreign keys of others', () => {
	const workspace = sampleWorkspace();
	const before = tableOf(workspace, 'samples/tables/core/kunden.td');
	assert.ok(before.columns.some((item) => item.name === 'vorname'));
	const { plan, after } = apply(workspace, { kind: 'column', table: 'shop.core.kunden', from: 'vorname', to: 'rufname' });
	assert.deepEqual(plan.skipped, []);
	const customers = after.get('samples/tables/core/kunden.td');
	assert.ok(customers);
	assert.ok(customers.columns.some((item) => item.name === 'rufname'));
	assert.ok(!customers.columns.some((item) => item.name === 'vorname'));
	// The e-mail address is combined from the two names.
	const template = customers.columns.map((item) => item.generator?.params.template ?? '').find((value) => value.includes('nachname'));
	assert.equal(template, '{rufname}.{nachname}@example.de');
});

test('renaming a key column follows it into the foreign keys that name it', () => {
	const workspace = sampleWorkspace();
	const { after, paths } = apply(workspace, { kind: 'column', table: 'shop.core.kunden', from: 'kunden_nr', to: 'kd_nr' });
	const orders = after.get('samples/tables/sales/bestellungen.td');
	assert.ok(orders, paths.join(', '));
	assert.deepEqual(orders.columns.filter((item) => item.fkTable === 'shop.core.kunden').map((item) => item.fkColumn), ['kd_nr']);
	// The foreign key column of the orders is also called kunden_nr — it belongs to another table and stays.
	assert.ok(orders.columns.some((item) => item.name === 'kunden_nr'));
});

test('renaming a column follows it into the conditions of the foreign keys that look at it', () => {
	const workspace = tiny();
	const parent = { ...createEmptyTable('parents'), columns: [column('id', { pk: true }), column('status'), column('region')] };
	const child = {
		...createEmptyTable('children'),
		columns: [
			column('parent', {
				fk: true,
				fkTable: 'parents',
				fkColumn: 'id',
				fkConditions: [{ column: 'status', operator: '=', value: 'status' }, { column: 'region', operator: 'in', value: 'north, south' }],
				generator: { id: 'foreign-key', params: {} },
			}),
			// A column of the same name in the table that points there is another column.
			column('status'),
		],
	};
	workspace.tables = [
		{ path: 'parents.td', text: serializeTable(parent) },
		{ path: 'children.td', text: serializeTable(child) },
	];
	assert.deepEqual(
		findUsages(workspace, { kind: 'column', table: 'parents', column: 'status' }).map((usage) => [usage.path, usage.column, usage.field]),
		[['children.td', 'parent', 'fk_condition']],
	);
	const { plan, after, paths } = apply(workspace, { kind: 'column', table: 'parents', from: 'status', to: 'state' });
	assert.deepEqual(plan.skipped, []);
	assert.deepEqual(paths, ['parents.td:1', 'children.td:1']);
	const children = after.get('children.td');
	// The name changes, the value it is compared with — the same word here — does not.
	assert.deepEqual(children?.columns[0].fkConditions, [
		{ column: 'state', operator: '=', value: 'status' },
		{ column: 'region', operator: 'in', value: 'north, south' },
	]);
	assert.deepEqual(children?.columns.map((item) => item.name), ['parent', 'status']);
});

test('a column of the same name in another table is left alone', () => {
	const workspace = sampleWorkspace();
	const { paths } = apply(workspace, { kind: 'column', table: 'shop.sales.bestellungen', from: 'kunden_nr', to: 'kunde' });
	assert.ok(paths.some((path) => path.startsWith('samples/tables/sales/bestellungen.td')));
	assert.ok(!paths.some((path) => path.startsWith('samples/tables/core/kunden.td')), paths.join(', '));
});

test('renaming a lookup list follows it into the columns that draw from it', () => {
	const workspace = sampleWorkspace();
	const { plan, after } = apply(workspace, { kind: 'lookup', from: 'laender', to: 'countries' });
	assert.deepEqual(plan.skipped, []);
	const list = plan.edits.find((edit) => edit.path.endsWith('laender.lkp'));
	assert.equal(parseLookupText(list?.newText ?? '').name, 'countries');
	const customers = after.get('samples/tables/core/kunden.td');
	assert.ok(customers);
	const lists = customers.columns.map((item) => item.generator?.params.list).filter((value) => value !== undefined);
	assert.ok(lists.includes('countries'));
	assert.ok(!lists.includes('laender'));
});

test('renaming a column of a lookup list follows it into the generators that read it', () => {
	const workspace = sampleWorkspace();
	const list = parseLookupText(workspace.lookups.find((file) => file.path.endsWith('laender.lkp'))?.text ?? '');
	const [first] = list.columns;
	const { plan, after } = apply(workspace, { kind: 'lookupColumn', lookup: 'laender', from: first, to: 'iso' });
	assert.equal(parseLookupText(plan.edits.find((edit) => edit.path.endsWith('laender.lkp'))?.newText ?? '').columns[0], 'iso');
	const users = [...after.values()].flatMap((table) => (table?.columns ?? []).filter((item) => item.generator?.params.list === 'laender').map((item) => item.generator?.params.column));
	assert.ok(users.length > 0);
	assert.ok(!users.includes(first));
});

test('renaming a custom generator follows it into the columns that use it', () => {
	const workspace = sampleWorkspace();
	const { plan, after } = apply(workspace, { kind: 'generator', from: 'laufende_nummer', to: 'counter' });
	assert.deepEqual(plan.skipped, []);
	assert.equal(parseGeneratorText(plan.edits.find((edit) => edit.path.endsWith('.tdgen'))?.newText ?? '').name, 'counter');
	const ids = [...after.values()].flatMap((table) => (table?.columns ?? []).map((item) => item.generator?.id));
	assert.ok(ids.includes('custom:counter'));
	assert.ok(!ids.includes('custom:laufende_nummer'));
});

test('renaming a file generator follows it into the tables written with it', () => {
	const workspace = sampleWorkspace();
	const { plan, after } = apply(workspace, { kind: 'fileGenerator', from: 'json_umschlag', to: 'envelope' });
	assert.deepEqual(plan.skipped, []);
	assert.ok(plan.edits.some((edit) => edit.path.endsWith('json_umschlag.filegen')));
	assert.ok([...after.values()].some((table) => table?.output.format === 'custom:envelope'));
});

test('a rename nobody refers to changes the definition only', () => {
	const workspace = sampleWorkspace();
	const { paths } = apply(workspace, { kind: 'table', from: 'shop.export.messwerte', schema: 'shop.export', name: 'messungen' });
	assert.deepEqual(paths, ['samples/tables/export/messwerte.td:1']);
});

test('renaming a table follows it into the file that nests its records', () => {
	const workspace = sampleWorkspace();
	const { paths, after } = apply(workspace, { kind: 'table', from: 'shop.sales.lieferungen', schema: 'shop.sales', name: 'sendungen' });
	assert.deepEqual(paths, ['samples/tables/sales/bestellungen.td:1', 'samples/tables/sales/lieferungen.td:1']);
	const nested = after.get('samples/tables/sales/bestellungen.td')?.output.json.nodes.filter((node) => node.kind === 'children');
	assert.deepEqual(nested?.map((node) => node.table), ['shop.sales.positionen', 'shop.sales.sendungen']);
});

test('renaming a column follows it into the structure of the file that nests it', () => {
	const workspace = sampleWorkspace();
	const { after } = apply(workspace, { kind: 'column', table: 'shop.sales.positionen', from: 'menge', to: 'anzahl' });
	const orders = after.get('samples/tables/sales/bestellungen.td');
	const positions = orders?.output.json.nodes.find((node) => node.kind === 'children' && node.table === 'shop.sales.positionen');
	assert.deepEqual(positions?.children.map((node) => node.source), ['pos', 'artikel_nr', 'bezeichnung', 'anzahl', 'einzelpreis']);
	// The foreign key column that links them is one of the nested table too.
	const linked = apply(workspace, { kind: 'column', table: 'shop.sales.positionen', from: 'bestell_nr', to: 'auftrag' });
	const relinked = linked.after.get('samples/tables/sales/bestellungen.td')?.output.json.nodes.find((node) => node.table === 'shop.sales.positionen');
	assert.equal(relinked?.via, 'auftrag');
});

function tiny(): RefWorkspace {
	const parent = { ...createEmptyTable('parents'), columns: [column('id', { pk: true })] };
	const child = { ...createEmptyTable('children'), columns: [column('parent', { fk: true, fkTable: 'parents', fkColumn: 'id', generator: { id: 'foreign-key', params: {} } })] };
	return {
		tables: [
			{ path: 'parents.td', text: serializeTable(parent) },
			{ path: 'children.td', text: serializeTable(child) },
		],
		lookups: [],
		generators: [],
		fileGenerators: [],
		generatorList: BUILTIN_GENERATORS,
	};
}

test('a file with hand-written parts is not rewritten, and says so', () => {
	const workspace = tiny();
	workspace.tables[1].text = workspace.tables[1].text.replace('[[columns]]', '# why this points there\n[[columns]]');
	const plan = planRename(workspace, { kind: 'table', from: 'parents', schema: '', name: 'eltern' }, true);
	assert.deepEqual(plan.edits.map((edit) => edit.path), ['parents.td']);
	assert.deepEqual(plan.skipped, [{ path: 'children.td', reason: 'hand-written' }]);
});

test('a file that does not parse is reported only if the name occurs in it', () => {
	const workspace = tiny();
	workspace.tables.push({ path: 'broken.td', text: 'fk_table = "parents\n[[columns' }, { path: 'other.td', text: 'name = "x\n[[' });
	const plan = planRename(workspace, { kind: 'table', from: 'parents', schema: '', name: 'eltern' }, true);
	assert.deepEqual(plan.skipped, [{ path: 'broken.td', reason: 'unreadable' }]);
});

test('a file keeps its line endings', () => {
	const workspace = tiny();
	workspace.tables[1].text = workspace.tables[1].text.replace(/\n/g, '\r\n');
	const plan = planRename(workspace, { kind: 'table', from: 'parents', schema: '', name: 'eltern' }, true);
	const child = plan.edits.find((edit) => edit.path === 'children.td');
	assert.ok(child);
	assert.ok(!/[^\r]\n/.test(child.newText));
	assert.equal(logicalTableName(parseTableText(child.newText)), 'children');
	assert.equal(parseTableText(child.newText).columns[0].fkTable, 'eltern');
});

const NAMES: ExistingNames = {
	tables: ['shop.orders', 'shop.customers'],
	columns: { 'shop.orders': ['id', 'customer'] },
	lookups: ['countries'],
	lookupColumns: { countries: ['code', 'name'] },
	generators: ['ean13'],
	fileGenerators: ['envelope'],
	chains: ['Money loop'],
};

const CHECKS: [name: string, rename: Rename, expected: ReturnType<typeof checkRename>][] = [
	['a free table name', { kind: 'table', from: 'shop.orders', schema: 'shop', name: 'bestellungen' }, null],
	['another schema is another name', { kind: 'table', from: 'shop.orders', schema: 'crm', name: 'orders' }, null],
	['a table name that is taken', { kind: 'table', from: 'shop.orders', schema: 'shop', name: 'customers' }, 'taken'],
	['the same table name', { kind: 'table', from: 'shop.orders', schema: 'shop', name: 'orders' }, 'unchanged'],
	['a table without a name', { kind: 'table', from: 'shop.orders', schema: 'shop', name: ' ' }, 'empty'],
	['a dot in a table name', { kind: 'table', from: 'shop.orders', schema: 'shop', name: 'a.b' }, 'invalid'],
	['a free column name', { kind: 'column', table: 'shop.orders', from: 'id', to: 'order_id' }, null],
	['a column name that is taken', { kind: 'column', table: 'shop.orders', from: 'id', to: 'customer' }, 'taken'],
	['braces in a column name', { kind: 'column', table: 'shop.orders', from: 'id', to: '{id}' }, 'invalid'],
	['an empty column name', { kind: 'column', table: 'shop.orders', from: 'id', to: '' }, 'empty'],
	['a list name that is taken', { kind: 'lookup', from: 'x', to: 'countries' }, 'taken'],
	['a list column called weight', { kind: 'lookupColumn', lookup: 'countries', from: 'code', to: 'Weight' }, 'reserved'],
	['a list column that is taken', { kind: 'lookupColumn', lookup: 'countries', from: 'code', to: 'name' }, 'taken'],
	['a generator name that is taken', { kind: 'generator', from: 'x', to: 'ean13' }, 'taken'],
	['a free file generator name', { kind: 'fileGenerator', from: 'envelope', to: 'wrapper' }, null],
	['a free chain name', { kind: 'chain', from: 'Money loop', to: 'Geldkreislauf' }, null],
	['a chain name that is taken', { kind: 'chain', from: 'x', to: 'Money loop' }, 'taken'],
	['a chain without a name', { kind: 'chain', from: 'Money loop', to: ' ' }, 'empty'],
];

for (const [name, rename, expected] of CHECKS) {
	test(`checkRename: ${name}`, () => {
		assert.equal(checkRename(rename, NAMES), expected);
	});
}

const EDITS: [name: string, before: string, after: string, expected: ReturnType<typeof lineEdits>][] = [
	['nothing changed', 'a\nb\n', 'a\nb\n', []],
	['one line', 'a\nb\nc\n', 'a\nX\nc\n', [{ start: 1, end: 2, text: 'X\n' }]],
	['two lines apart', 'a\nb\nc\nd\n', 'A\nb\nc\nD\n', [{ start: 0, end: 1, text: 'A\n' }, { start: 3, end: 4, text: 'D\n' }]],
	['two lines next to each other', 'a\nb\nc\n', 'a\nX\nY\n', [{ start: 1, end: 3, text: 'X\nY\n' }]],
	['a last line without a line break', 'a\nb', 'a\nX', [{ start: 1, end: 2, text: 'X' }]],
	['Windows line endings stay', 'a\r\nb\r\n', 'a\r\nX\r\n', [{ start: 1, end: 2, text: 'X\r\n' }]],
	['a line added', 'a\nc\n', 'a\nb\nc\n', [{ start: 1, end: 1, text: 'b\n' }]],
	['a line removed', 'a\nb\nc\n', 'a\nc\n', [{ start: 1, end: 2, text: '' }]],
	['lines replaced by more', 'a\nb\nz\n', 'a\nx\ny\nz\n', [{ start: 1, end: 2, text: 'x\ny\n' }]],
];

for (const [name, before, after, expected] of EDITS) {
	test(`lineEdits: ${name}`, () => {
		assert.deepEqual(lineEdits(before, after), expected);
	});
}

test('usages of a table: the foreign keys that point at it, and its name in generator code', () => {
	const workspace = sampleWorkspace();
	const usages = findUsages(workspace, { kind: 'table', label: 'shop.sales.bestellungen' });
	const references = usages.filter((usage) => usage.field !== 'mention');
	assert.deepEqual(
		references.map((usage) => `${usage.owner}.${usage.column}:${usage.field}`),
		['shop.sales.lieferungen.bestell_nr:fk_table', 'shop.sales.positionen.bestell_nr:fk_table'],
	);
	// The line is the one of the column's name, so jumping there shows the column.
	const lines = workspace.tables.find((file) => file.path === references[0].path)?.text.split('\n') ?? [];
	assert.match(lines[references[0].line], /^name = "bestell_nr"/);
});

test('usages of a lookup list: built-in and custom generators that draw from it, and its name in code', () => {
	const usages = findUsages(sampleWorkspace(), { kind: 'lookup', name: 'banken' });
	assert.deepEqual(
		usages.map((usage) => `${usage.path.replace('samples/', '')} ${usage.column} ${usage.field}(${usage.detail})`),
		[
			'tables/core/kunden.td bank_name param(list)',
			'tables/core/kunden.td bic param(list)',
			// A parameter of type "lookup list" that a custom generator declares.
			'tables/core/kunden.td iban param(bankliste)',
			'tables/export/bestellnachricht.td iban param(bankliste)',
			'tables/export/zahlungsavis.td iban param(bankliste)',
			'tables/export/zahlungsavis.td bic param(list)',
			// The test cell of the generator names the list in its code.
			'generators/iban_de.tdgen  mention()',
		],
	);
});

test('usages of something nobody uses are none', () => {
	assert.deepEqual(findUsages(sampleWorkspace(), { kind: 'table', label: 'shop.nirgends' }), []);
});

test('a name quoted in generator code is a mention', () => {
	const workspace = tiny();
	workspace.generators.push({ path: 'g.tdgen', text: 'x = 1\nvalues = ctx.table("parents", "id")\nother = ctx.table(\'parentship\')\n' });
	const mentions = findUsages(workspace, { kind: 'table', label: 'parents' }).filter((usage) => usage.field === 'mention');
	assert.deepEqual(mentions, [{ path: 'g.tdgen', owner: 'g.tdgen', column: '', field: 'mention', detail: '', line: 1 }]);
});

const PROJECT = '# Datenschmiede Testdatenprojekt\nname = "demo"\ndescription = ""\n\n[[tables]]\npath = "tables/a.td"\nrecords = 100\n\n[[tables]]\npath = "tables/b.td"\nrecords = "1..3"\n';

test('the projects that list a table file', () => {
	const projects = [
		{ path: 'demo.tdproject', text: PROJECT },
		{ path: 'other.tdproject', text: PROJECT.replace('tables/b.td', 'tables/c.td') },
		{ path: 'broken.tdproject', text: 'name = "x\n[[' },
	];
	assert.deepEqual(projectsListing(projects, 'tables/b.td'), [{ path: 'demo.tdproject', owner: 'demo', column: '', field: 'project', detail: '', line: 9 }]);
	assert.deepEqual(projectsListing(projects, 'tables/zzz.td'), []);
});

test('a moved table file changes one line of the projects that list it', () => {
	const moved = withTablePath(PROJECT, 'tables/b.td', 'tables/sales/b.td');
	assert.equal(moved, PROJECT.replace('"tables/b.td"', '"tables/sales/b.td"'));
	assert.equal(withTablePath(PROJECT, 'tables/zzz.td', 'x.td'), null);
	assert.equal(withTablePath('name = "x\n[[', 'tables/b.td', 'x.td'), null);
	// A comment a user wrote into the file survives.
	const commented = PROJECT.replace('[[tables]]\npath = "tables/b.td"', '# the children\n[[tables]]\npath = "tables/b.td"');
	assert.match(withTablePath(commented, 'tables/b.td', 'b2.td') ?? '', /# the children\n\[\[tables\]\]\npath = "b2\.td"/);
});

/** A workspace of two tables that reference each other, a chain over them, and a project that selects it. */
function chained(): RefWorkspace {
	const customers = {
		...createEmptyTable('kunden'),
		schema: 'bank',
		columns: [
			column('id', { pk: true }),
			column('segment'),
			column('hauptkonto', { fk: true, fkTable: 'bank.konten', fkColumn: 'id', fkDeferred: true, generator: { id: 'foreign-key', params: {} } }),
		],
	};
	const accounts = {
		...createEmptyTable('konten'),
		schema: 'bank',
		columns: [
			column('id', { pk: true }),
			// A column of the same name as one of the customers.
			column('segment'),
			column('inhaber', { fk: true, fkTable: 'bank.kunden', fkColumn: 'id', generator: { id: 'foreign-key', params: {} } }),
		],
	};
	const chain: Chain = {
		name: 'Kette',
		description: '',
		steps: [
			{ table: 'bank.kunden', conditions: [{ column: 'segment', operator: '=', value: 'segment' }] },
			{ table: 'bank.konten', link: { table: 'bank.konten', column: 'inhaber' }, conditions: [{ column: 'segment', operator: '=', value: 'DEPOT' }] },
			{ table: 'bank.kunden', link: { table: 'bank.kunden', column: 'hauptkonto' }, conditions: [] },
		],
	};
	const project: Project = {
		...createEmptyProject('bank'),
		tables: [
			{ path: 'kunden.td', records: '10' },
			{ path: 'konten.td', records: '1..2' },
		],
		chains: [
			{ name: 'Kette', records: '3' },
			{ name: 'Andere', records: '1' },
		],
	};
	return {
		...tiny(),
		tables: [
			{ path: 'kunden.td', text: serializeTable(customers) },
			{ path: 'konten.td', text: serializeTable(accounts) },
		],
		chains: [{ path: 'kette.tdchain', text: serializeChain(chain) }],
		projects: [{ path: 'bank.tdproject', text: serializeProject(project) }],
	};
}

const chainAfter = (plan: { edits: { path: string; newText: string }[] }) => {
	const edit = plan.edits.find((item) => item.path === 'kette.tdchain');
	return edit ? parseChainText(edit.newText) : undefined;
};

test('usages of a table and of a column list the places in the chains', () => {
	const workspace = chained();
	const text = workspace.chains?.[0].text.split('\n') ?? [];
	const inChains = (usages: ReturnType<typeof findUsages>) => usages.filter((usage) => usage.path === 'kette.tdchain');

	const table = inChains(findUsages(workspace, { kind: 'table', label: 'bank.kunden' }));
	assert.deepEqual(
		table.map((usage) => `${usage.owner} ${usage.field} ${usage.detail}`),
		['Kette chain_table 1', 'Kette chain_table 3', 'Kette chain_link 3'],
	);
	// The line is the one the step starts at.
	assert.deepEqual(table.map((usage) => text[usage.line]), ['[[steps]]', '[[steps]]', '[[steps]]']);
	assert.ok(table[0].line < table[1].line);

	const condition = inChains(findUsages(workspace, { kind: 'column', table: 'bank.kunden', column: 'segment' }));
	assert.deepEqual(condition.map((usage) => `${usage.field} ${usage.detail}`), ['chain_condition 1']);
	const link = inChains(findUsages(workspace, { kind: 'column', table: 'bank.konten', column: 'inhaber' }));
	assert.deepEqual(link.map((usage) => `${usage.field} ${usage.detail}`), ['chain_link 2']);
});

test('renaming a table follows it into the chains', () => {
	const { plan, paths } = apply(chained(), { kind: 'table', from: 'bank.kunden', schema: 'crm', name: 'customers' });
	assert.deepEqual(plan.skipped, []);
	// The table itself, the foreign key of the accounts, and three places in the chain — the project names its tables by path.
	assert.deepEqual(paths, ['kunden.td:1', 'konten.td:1', 'kette.tdchain:3']);
	const chain = chainAfter(plan);
	assert.deepEqual(chain?.steps.map((step) => step.table), ['crm.customers', 'bank.konten', 'crm.customers']);
	assert.deepEqual(chain?.steps.map((step) => step.link), [undefined, { table: 'bank.konten', column: 'inhaber' }, { table: 'crm.customers', column: 'hauptkonto' }]);
});

test('renaming a column follows it into the links and conditions of the chains', () => {
	const condition = apply(chained(), { kind: 'column', table: 'bank.kunden', from: 'segment', to: 'gruppe' });
	assert.deepEqual(condition.paths, ['kunden.td:1', 'kette.tdchain:1']);
	// The condition of the customers changes; its value — the same word — and the column of that name of the accounts stay.
	assert.deepEqual(chainAfter(condition.plan)?.steps.map((step) => step.conditions), [
		[{ column: 'gruppe', operator: '=', value: 'segment' }],
		[{ column: 'segment', operator: '=', value: 'DEPOT' }],
		[],
	]);

	const link = apply(chained(), { kind: 'column', table: 'bank.kunden', from: 'hauptkonto', to: 'konto' });
	assert.deepEqual(link.paths, ['kunden.td:1', 'kette.tdchain:1']);
	assert.deepEqual(chainAfter(link.plan)?.steps[2].link, { table: 'bank.kunden', column: 'konto' });
});

test('a chain with hand-written parts is not rewritten, and a project is not touched by the rename of a table', () => {
	const workspace = chained();
	const written = workspace.chains?.[0].text ?? '';
	workspace.chains = [{ path: 'kette.tdchain', text: written.replace('[[steps]]', '# the showcase\n[[steps]]') }];
	const plan = planRename(workspace, { kind: 'table', from: 'bank.kunden', schema: 'crm', name: 'customers' }, true);
	assert.deepEqual(plan.edits.map((edit) => edit.path), ['kunden.td', 'konten.td']);
	assert.deepEqual(plan.skipped, [{ path: 'kette.tdchain', reason: 'hand-written' }]);
});

// A chain is something with a name, too: the projects that select it refer to it by that name.

test('usages of a chain list the projects that select it, at the line of their entry', () => {
	const workspace = chained();
	const usages = findUsages(workspace, { kind: 'chain', name: 'Kette' });
	assert.deepEqual(usages.map((usage) => `${usage.path} ${usage.owner} ${usage.field}`), ['bank.tdproject bank project_chain']);
	const text = workspace.projects?.[0].text.split('\n') ?? [];
	assert.deepEqual([text[usages[0].line], text[usages[0].line + 1]], ['[[chains]]', 'name = "Kette"']);
	assert.deepEqual(findUsages(workspace, { kind: 'chain', name: 'Niemand' }), []);
});

test('renaming a chain follows it into the projects that select it, and into its own file', () => {
	const { plan, paths } = apply(chained(), { kind: 'chain', from: 'Kette', to: 'Kundenkette' });
	assert.deepEqual(plan.skipped, []);
	assert.deepEqual(paths, ['bank.tdproject:1', 'kette.tdchain:1']);
	const project = plan.edits.find((edit) => edit.path === 'bank.tdproject');
	// The other entry of the project stays what it was.
	assert.deepEqual(chainsOf(parseProjectText(project?.newText ?? '')), [
		{ name: 'Kundenkette', records: '3' },
		{ name: 'Andere', records: '1' },
	]);
	assert.equal(chainAfter(plan)?.name, 'Kundenkette');
	// Renamed in its editor already: only the references follow.
	assert.deepEqual(apply(chained(), { kind: 'chain', from: 'Kette', to: 'Kundenkette' }, false).paths, ['bank.tdproject:1']);
});

test('a chain that goes by its file name gets its name written into the file', () => {
	const workspace = chained();
	workspace.chains = [{ path: 'Kette.tdchain', text: (workspace.chains?.[0].text ?? '').replace('name = "Kette"', 'name = ""') }];
	const plan = planRename(workspace, { kind: 'chain', from: 'Kette', to: 'Kundenkette' }, true);
	assert.deepEqual(plan.edits.map((edit) => edit.path), ['bank.tdproject', 'Kette.tdchain']);
	assert.equal(parseChainText(plan.edits[1].newText).name, 'Kundenkette');
});

test('a chain that is still written into a project is no reference to a chain file', () => {
	const workspace = chained();
	const project = parseProjectText(workspace.projects?.[0].text ?? '');
	project.chains = [{ name: 'Kette', records: '2', steps: [{ table: 'bank.kunden', conditions: [] }] }];
	workspace.projects = [{ path: 'bank.tdproject', text: serializeProject(project) }];
	assert.deepEqual(findUsages(workspace, { kind: 'chain', name: 'Kette' }), []);
	assert.deepEqual(planRename(workspace, { kind: 'chain', from: 'Kette', to: 'Neu' }, false).edits, []);
});
