import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { generatorsById } from '../generator/base';
import { BUILTIN_GENERATORS } from '../generator/builtins';
import { CustomGenerator } from '../generator/custom';
import { parseGeneratorText } from '../generator/toml';
import { parseLookupText } from '../lookup/csv';
import { SetDefinition, createEmptySet } from '../setop/model';
import { parseSetText, serializeSet } from '../setop/toml';
import { Column, Table, createEmptyTable, logicalTableName } from '../table/model';
import { parseTableText, serializeTable } from '../table/toml';
import { ExistingNames, RefWorkspace, Rename, checkRename, lineEdits, planRename } from './rename';
import { ReferenceSite, referenceSites, setReferenceSites } from './sites';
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
		sets: read('.tdset'),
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
			generator: { id: 'foreign-key', params: {} },
		}),
		column('customer_name', { generator: { id: 'related', params: { fk: 'customer', column: 'name' } } }),
		column('country', { generator: { id: 'lookup', params: { list: 'countries', column: 'code' } } }),
		column('label', { generator: { id: 'combine', params: { template: '{id}-{country}-{id}' } } }),
		column('line', { type: 'integer', generator: { id: 'sequence', params: { restart_by: 'customer' } } }),
		column('check', { generator: { id: 'custom:ean13', params: {} } }),
		column('plain', { generator: { id: 'default', params: {} } }),
	];
	table.relations = [
		{ name: 'active', records: '', keys: [{ column: 'customer', conditions: [{ column: 'status', operator: '=', value: 'status' }, { column: '', operator: '=', value: '' }] }] },
		// An entry for a column that is no foreign key names the column, and nothing its conditions could be about.
		{ name: '', records: '', keys: [{ column: 'plain', conditions: [{ column: 'status', operator: '=', value: 'x' }] }, { column: ' ', conditions: [] }] },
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
			// An entry of a relationship names the foreign key column it is about…
			'customer.relation_key(active) -> column shop.orders.customer',
			// …and its conditions name columns of the table that one leads to; one without a column names nothing.
			'customer.fk_condition(active) -> column shop.customers.status',
			// A relationship without a name is told by its position.
			'plain.relation_key(2) -> column shop.orders.plain',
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

test('renaming a foreign key column follows it into the relationships that say something about it', () => {
	const table = everyKindOfReference();
	for (const site of referenceSites(table, 'shop.orders', BUILTINS)) {
		if (site.symbol.kind === 'column' && site.symbol.table === 'shop.orders' && site.symbol.column === 'customer') {
			site.rename('buyer');
		}
	}
	assert.equal(table.relations?.[0].keys[0].column, 'buyer');
	// The column of the customers its condition looks at is another one, whatever it is called.
	assert.equal(table.relations?.[0].keys[0].conditions[0].column, 'status');
	assert.equal(table.columns[2].generator?.params.fk, 'buyer');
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
			column('parent', { fk: true, fkTable: 'parents', fkColumn: 'id', generator: { id: 'foreign-key', params: {} } }),
			// A column of the same name in the table that points there is another column.
			column('status'),
		],
		relations: [
			{ name: 'first', records: '', keys: [] },
			{
				name: 'open',
				records: '',
				keys: [{ column: 'parent', conditions: [{ column: 'status', operator: '=', value: 'status' }, { column: 'region', operator: 'in', value: 'north, south', connector: 'or' }] }],
			},
		],
	};
	workspace.tables = [
		{ path: 'parents.td', text: serializeTable(parent) },
		{ path: 'children.td', text: serializeTable(child) },
	];
	const usages = findUsages(workspace, { kind: 'column', table: 'parents', column: 'status' });
	assert.deepEqual(
		usages.map((usage) => [usage.path, usage.column, usage.field, usage.detail]),
		[['children.td', 'parent', 'fk_condition', 'open']],
	);
	// The line is the one of the entry in its relationship, so jumping there shows the conditions.
	const childLines = workspace.tables[1].text.split('\n');
	assert.equal(childLines[usages[0].line], '[[relations.keys]]');
	assert.equal(childLines[usages[0].line + 1], 'column = "parent"');
	// …and the foreign key column is used where the relationship names it.
	assert.deepEqual(
		findUsages(workspace, { kind: 'column', table: 'children', column: 'parent' }).map((usage) => [usage.field, usage.detail, childLines[usage.line]]),
		[['relation_key', 'open', '[[relations.keys]]']],
	);
	const { plan, after, paths } = apply(workspace, { kind: 'column', table: 'parents', from: 'status', to: 'state' });
	assert.deepEqual(plan.skipped, []);
	assert.deepEqual(paths, ['parents.td:1', 'children.td:1']);
	const children = after.get('children.td');
	// The name changes, the value it is compared with — the same word here — does not.
	assert.deepEqual(children?.relations?.[1].keys[0].conditions, [
		{ column: 'state', operator: '=', value: 'status' },
		{ column: 'region', operator: 'in', value: 'north, south', connector: 'or' },
	]);
	assert.deepEqual(children?.columns.map((item) => item.name), ['parent', 'status']);
});

test('a file that still holds its conditions with the foreign key column shows them there, and is not rewritten by a rename', () => {
	const workspace = tiny();
	const parent = { ...createEmptyTable('parents'), columns: [column('id', { pk: true }), column('status')] };
	const child = { ...createEmptyTable('children'), columns: [column('parent', { fk: true, fkTable: 'parents', fkColumn: 'id', generator: { id: 'foreign-key', params: {} } })] };
	// As a table file from before the relationships was written.
	const legacy = serializeTable(child).replace('fk_column = "id"\n', 'fk_column = "id"\nfk_conditions = [\n\t{ column = "status", operator = "=", value = "open" },\n]\n');
	assert.ok(legacy.includes('fk_conditions'));
	workspace.tables = [
		{ path: 'parents.td', text: serializeTable(parent) },
		{ path: 'children.td', text: legacy },
	];
	const usages = findUsages(workspace, { kind: 'column', table: 'parents', column: 'status' });
	assert.deepEqual(usages.map((usage) => [usage.column, usage.field, usage.detail]), [['parent', 'fk_condition', '1']]);
	assert.equal(legacy.split('\n')[usages[0].line], 'name = "parent"');
	// Written back it would look different, so it counts as hand-written until it is saved once.
	const { plan } = apply(workspace, { kind: 'column', table: 'parents', from: 'status', to: 'state' });
	assert.deepEqual(plan.skipped.map((entry) => entry.path), ['children.td']);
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
	assert.deepEqual(paths, [
		'samples/tables/sales/bestellungen.td:1',
		'samples/tables/sales/lieferungen.td:1',
		// The set operations that combine it with other tables.
		'samples/sets/laender.tdset:1',
		'samples/sets/offene_bestellungen.tdset:1',
	]);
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
		sets: [],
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
		// The set operation that subtracts the deliveries from it names it, too — in none of its columns.
		['shop.sales.lieferungen.bestell_nr:fk_table', 'shop.sales.positionen.bestell_nr:fk_table', 'shop.sales.offene_bestellungen.:set_table'],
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

// --- set operations: they name tables and their columns like a table does ---

/** Customers and suppliers as one list, written by a file generator and named in the file name. */
function partnerSet(): SetDefinition {
	const set: SetDefinition = {
		...createEmptySet('partners'),
		schema: 'shop',
		columns: ['partner_no', 'name'],
		operands: [
			{ operation: '', table: 'shop.customers', columns: ['customer_no', 'name'] },
			{ operation: 'minus', table: 'shop.suppliers', columns: ['supplier_no', 'name'] },
			{ operation: 'union', table: '', columns: ['x', 'y'] },
		],
	};
	set.output.format = 'custom:envelope';
	set.output.fileName = 'partners_{column:partner_no}';
	set.output.fixed.fields = [{ column: 'name', width: 10, align: 'left', pad: ' ' }];
	return set;
}

/** A site of a set operation as one line: `result column.field(detail) -> symbol`. */
function setLine(set: SetDefinition, site: ReferenceSite): string {
	return line({ columns: set.columns.map((name) => column(name)) } as Table, site);
}

test('every kind of place a set operation names something', () => {
	const set = partnerSet();
	assert.deepEqual(
		setReferenceSites(set, 'shop.partners').map((site) => setLine(set, site)),
		[
			'table.set_table(1) -> table shop.customers',
			'partner_no.set_column(1) -> column shop.customers.customer_no',
			'name.set_column(1) -> column shop.customers.name',
			'table.set_table(2) -> table shop.suppliers',
			'partner_no.set_column(2) -> column shop.suppliers.supplier_no',
			'name.set_column(2) -> column shop.suppliers.name',
			// A table that is not chosen yet names nothing, and neither do its columns.
			'table.format -> fileGenerator envelope',
			// Its own result columns, where the output settings name them.
			'table.file_name -> column shop.partners.partner_no',
			'table.fixed_field(1) -> column shop.partners.name',
		],
	);
});

function setWorkspace(): RefWorkspace {
	const customers = { ...createEmptyTable('customers'), schema: 'shop', columns: [column('customer_no', { pk: true }), column('name')] };
	const suppliers = { ...createEmptyTable('suppliers'), schema: 'shop', columns: [column('supplier_no', { pk: true }), column('name')] };
	return {
		tables: [
			{ path: 'customers.td', text: serializeTable(customers) },
			{ path: 'suppliers.td', text: serializeTable(suppliers) },
		],
		sets: [{ path: 'partners.tdset', text: serializeSet(partnerSet()) }],
		lookups: [],
		generators: [],
		fileGenerators: [],
		generatorList: BUILTIN_GENERATORS,
	};
}

const setAfter = (plan: ReturnType<typeof planRename>) => parseSetText(plan.edits.find((edit) => edit.path === 'partners.tdset')?.newText ?? '');

test('renaming a table follows it into the set operations that read it', () => {
	const plan = planRename(setWorkspace(), { kind: 'table', from: 'shop.suppliers', schema: 'crm', name: 'vendors' }, true);
	assert.deepEqual(plan.skipped, []);
	assert.deepEqual(plan.edits.map((edit) => `${edit.path}:${edit.sites}`), ['suppliers.td:1', 'partners.tdset:1']);
	assert.deepEqual(setAfter(plan).operands.map((operand) => operand.table), ['shop.customers', 'crm.vendors', '']);
});

test('renaming a column follows it into the one table of a set operation it belongs to', () => {
	// Both tables have a column "name": only the customers' is renamed.
	const plan = planRename(setWorkspace(), { kind: 'column', table: 'shop.customers', from: 'name', to: 'full_name' }, true);
	assert.deepEqual(plan.edits.map((edit) => `${edit.path}:${edit.sites}`), ['customers.td:1', 'partners.tdset:1']);
	const set = setAfter(plan);
	assert.deepEqual(set.operands.map((operand) => operand.columns), [['customer_no', 'full_name'], ['supplier_no', 'name'], ['x', 'y']]);
	// The result column of the same name is the set operation's own.
	assert.deepEqual(set.columns, ['partner_no', 'name']);
	assert.equal(set.output.fixed.fields[0].column, 'name');
});

test('renaming a file generator follows it into the set operations written with it', () => {
	const workspace = setWorkspace();
	const plan = planRename(workspace, { kind: 'fileGenerator', from: 'envelope', to: 'wrapper' }, false);
	assert.deepEqual(plan.edits.map((edit) => edit.path), ['partners.tdset']);
	assert.equal(setAfter(plan).output.format, 'custom:wrapper');
});

test('a set operation is renamed like a table, and its result columns like columns', () => {
	const workspace = setWorkspace();
	const renamed = planRename(workspace, { kind: 'table', from: 'shop.partners', schema: 'export', name: 'everyone' }, true);
	assert.deepEqual(renamed.edits.map((edit) => `${edit.path}:${edit.sites}`), ['partners.tdset:1']);
	assert.deepEqual([setAfter(renamed).schema, setAfter(renamed).name], ['export', 'everyone']);

	const column = planRename(workspace, { kind: 'column', table: 'shop.partners', from: 'partner_no', to: 'number' }, true);
	// The column itself and the file name that carries its value.
	assert.deepEqual(column.edits.map((edit) => `${edit.path}:${edit.sites}`), ['partners.tdset:2']);
	const set = setAfter(column);
	assert.deepEqual(set.columns, ['number', 'name']);
	assert.equal(set.output.fileName, 'partners_{column:number}');
	// What the tables call their columns is none of its business.
	assert.deepEqual(set.operands[0].columns, ['customer_no', 'name']);
});

test('a set operation with hand-written parts is not rewritten, and says so', () => {
	const workspace = setWorkspace();
	workspace.sets[0].text = workspace.sets[0].text.replace('[[operands]]', '# the customers first\n[[operands]]');
	const plan = planRename(workspace, { kind: 'table', from: 'shop.suppliers', schema: 'crm', name: 'vendors' }, true);
	assert.deepEqual(plan.edits.map((edit) => edit.path), ['suppliers.td']);
	assert.deepEqual(plan.skipped, [{ path: 'partners.tdset', reason: 'hand-written' }]);
});

test('usages of a table and of its columns in a set operation, each on its line', () => {
	const workspace = setWorkspace();
	const lines = workspace.sets[0].text.split('\n');
	const [table] = findUsages(workspace, { kind: 'table', label: 'shop.suppliers' });
	assert.deepEqual({ ...table, line: lines[table.line] }, { path: 'partners.tdset', owner: 'shop.partners', column: '', field: 'set_table', detail: '2', line: 'table = "shop.suppliers"' });

	const [source] = findUsages(workspace, { kind: 'column', table: 'shop.suppliers', column: 'supplier_no' });
	// Named by the result column it supplies.
	assert.deepEqual({ ...source, line: lines[source.line] }, { path: 'partners.tdset', owner: 'shop.partners', column: 'partner_no', field: 'set_column', detail: '2', line: 'columns = ["supplier_no", "name"]' });

	const [generator] = findUsages(workspace, { kind: 'fileGenerator', name: 'envelope' });
	assert.deepEqual({ ...generator, line: lines[generator.line] }, { path: 'partners.tdset', owner: 'shop.partners', column: '', field: 'format', detail: '', line: '[output]' });
});

test('the sample set operations are usages of the tables they combine', () => {
	const usages = findUsages(sampleWorkspace(), { kind: 'table', label: 'shop.sales.lieferungen' }).filter((usage) => usage.path.endsWith('.tdset'));
	assert.deepEqual(
		usages.map((usage) => `${usage.owner}:${usage.field}(${usage.detail})`),
		['shop.core.laender:set_table(3)', 'shop.sales.offene_bestellungen:set_table(2)'],
	);
});

const PROJECT_WITH_SET = `${PROJECT}\n[[sets]]\npath = "sets/all.tdset"\n`;

test('the projects that list the file of a set operation', () => {
	const projects = [
		{ path: 'demo.tdproject', text: PROJECT_WITH_SET },
		{ path: 'other.tdproject', text: PROJECT },
	];
	assert.deepEqual(projectsListing(projects, 'sets/all.tdset'), [{ path: 'demo.tdproject', owner: 'demo', column: '', field: 'project', detail: 'set', line: 13 }]);
	// A table of the same project is still listed as a table.
	assert.equal(projectsListing(projects, 'tables/b.td')[0].detail, '');
});

test('a moved set operation file changes one line of the projects that list it', () => {
	assert.equal(withTablePath(PROJECT_WITH_SET, 'sets/all.tdset', 'sets/export/all.tdset'), PROJECT_WITH_SET.replace('"sets/all.tdset"', '"sets/export/all.tdset"'));
	assert.equal(withTablePath(PROJECT, 'sets/all.tdset', 'x.tdset'), null);
});
