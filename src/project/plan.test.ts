import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyFileGeneratorFile } from '../filegen/model';
import { createEmptyLookup } from '../lookup/model';
import { Column, StructureNode, Table, createEmptyTable, createStructureNode } from '../table/model';
import { WorkspaceItems, toGeneratorList } from '../workspace/items';
import { readWorkspace } from '../workspace/source';
import { Project, createEmptyProject } from './model';
import { Plan, PlanSources, buildPlan, planTableSummary, recordRangeText, scalePlan, toPlanFileGenerators, toPlanLookups, toPlanOutput } from './plan';

// The plan of a run: what python/generate.py is handed, built without VS Code.

function column(name: string, overrides: Partial<Column> = {}): Column {
	return { name, type: 'string', pk: false, fk: false, fkTable: '', fkColumn: '', description: '', hidden: false, unique: false, nullPercent: '', generator: { id: 'default', params: {} }, ...overrides };
}

function table(name: string, columns: Column[]): Table {
	return { ...createEmptyTable(name), schema: 'shop', columns };
}

const CUSTOMERS = table('customers', [column('id', { pk: true, type: 'integer' }), column('name')]);
const ORDERS = table('orders', [
	column('id', { pk: true, type: 'integer' }),
	column('customer', { fk: true, fkTable: 'shop.customers', fkColumn: 'id', generator: { id: 'foreign-key', params: {} } }),
]);

function sources(tables: Record<string, Table>): PlanSources {
	return {
		tables: Object.entries(tables).map(([relativePath, item]) => ({ relativePath, table: item })),
		generators: toGeneratorList([]),
		lookups: [],
		fileGenerators: [],
	};
}

function project(tables: Project['tables'], overrides: Partial<Project> = {}): Project {
	return { ...createEmptyProject('Shop'), tables, ...overrides };
}

function planOf(result: ReturnType<typeof buildPlan>): Plan {
	assert.ok('plan' in result, 'errors' in result ? result.errors.join('; ') : '');
	return result.plan;
}

function errorsOf(result: ReturnType<typeof buildPlan>): string[] {
	assert.ok('errors' in result, 'the plan was built');
	return result.errors;
}

const BOTH = { 'customers.td': CUSTOMERS, 'orders.td': ORDERS };

test('a primary table gets a fixed count, a table with a foreign key a count per referenced record', () => {
	const plan = planOf(
		buildPlan('/work', project([{ path: 'customers.td', records: '100' }, { path: 'orders.td', records: '1..3' }], { seed: '42', referenceDate: '2026-01-31' }), sources(BOTH)),
	);
	assert.equal(plan.project_dir, '/work');
	assert.equal(plan.project_name, 'Shop');
	assert.equal(plan.seed, 42);
	assert.equal(plan.reference_date, '2026-01-31T00:00:00');
	const [customers, orders] = plan.tables;
	assert.equal(customers.label, 'shop.customers');
	assert.equal(customers.records, 100);
	assert.equal(customers.driving_fk, null);
	assert.deepEqual(orders.records, { min: 1, max: 3 });
	assert.deepEqual(orders.driving_fk, { table: 'shop.customers', column: 'id' });
	assert.equal(orders.driving_fk_column, 'customer');
	assert.deepEqual(orders.columns[1].generator?.table_refs, ['shop.customers']);
});

test('without a seed and a reference date the plan names neither: the runner takes its own', () => {
	const plan = planOf(buildPlan('/work', project([{ path: 'customers.td', records: '5' }]), sources(BOTH)));
	assert.equal('seed' in plan, false);
	assert.equal('reference_date' in plan, false);
});

test('a foreign key to a table outside the project stops the run instead of failing in Python', () => {
	const [error, ...rest] = errorsOf(buildPlan('/work', project([{ path: 'orders.td', records: '10' }]), sources(BOTH)));
	assert.match(error, /^Table "shop\.orders" needs table "shop\.customers" /);
	assert.deepEqual(rest, []);
});

test('what keeps a project from running is listed instead of a plan', () => {
	const broken = table('broken', [column('id', { generator: { id: 'custom:nowhere', params: {} } }), column('gap', { nullPercent: 'viel' })]);
	const errors = errorsOf(
		buildPlan(
			'/work',
			project(
				[{ path: 'customers.td', records: 'many' }, { path: 'orders.td', records: '1-3' }, { path: 'gone.td', records: '1' }, { path: 'broken.td', records: '1' }],
				{ seed: 'abc', referenceDate: 'someday' },
			),
			sources({ ...BOTH, 'broken.td': broken }),
		),
	);
	assert.deepEqual(errors, [
		'Invalid seed "abc" — use a whole number, e.g. "42".',
		'Invalid reference date "someday" — use a date such as "2026-01-31", optionally with a time ("2026-01-31 14:30").',
		'Table "shop.customers": invalid number of records (use e.g. "100").',
		'Table "shop.orders": invalid number of related records (use e.g. "5" or "1..3").',
		'"gone.td" was not found.',
		'Column "shop.broken.id": generator "custom:nowhere" was not found.',
		'Column "gap": invalid share of empty values "viel" — use a number from 0 to 100.',
	]);
});

test('a leading lookup list decides the count, and a missing one stops the run', () => {
	const groups: Table = { ...table('groups', [column('name')]), drivingLookup: 'groups' };
	const withList: PlanSources = { ...sources({ 'groups.td': groups }), lookups: [{ name: 'groups', lookup: createEmptyLookup('groups') }] };
	const plan = planOf(buildPlan('/work', project([{ path: 'groups.td' }]), withList));
	assert.equal(plan.tables[0].driving_lookup, 'groups');
	assert.equal(planTableSummary(plan.tables[0]), 'shop.groups: one record per row of lookup list "groups"');
	assert.deepEqual(errorsOf(buildPlan('/work', project([{ path: 'groups.td' }]), sources({ 'groups.td': groups }))), [
		'Table "shop.groups": leading lookup list "groups" was not found.',
	]);
});

test('the run log names a count per referenced record as the project writes it', () => {
	const plan = planOf(buildPlan('/work', project([{ path: 'customers.td', records: '100' }, { path: 'orders.td', records: '1..3' }]), sources(BOTH)));
	assert.equal(planTableSummary(plan.tables[0]), 'shop.customers: 100 records');
	assert.equal(planTableSummary(plan.tables[1]), 'shop.orders: 1..3 per shop.customers');
	assert.equal(recordRangeText({ min: 1, max: 1 }), '1');
	assert.equal(recordRangeText({ min: 0, max: 2 }), '0..2');
});

test('scaling multiplies fixed counts only, and leaves a table at least one record', () => {
	const plan = planOf(buildPlan('/work', project([{ path: 'customers.td', records: '100' }, { path: 'orders.td', records: '1..3' }]), sources(BOTH)));
	const tenth = scalePlan(plan, 0.1);
	assert.equal(tenth.tables[0].records, 10);
	assert.deepEqual(tenth.tables[1].records, { min: 1, max: 3 });
	assert.equal(scalePlan(plan, 0.001).tables[0].records, 1);
	assert.equal(scalePlan(plan, 2.5).tables[0].records, 250);
	// The plan handed in stays as it was.
	assert.equal(plan.tables[0].records, 100);
});

test('a children node travels with its table and its link, other nodes without', () => {
	const value = (name: string): StructureNode => ({ ...createStructureNode('value', name), source: name });
	const nested: StructureNode = { ...createStructureNode('children', 'orders'), table: ' shop.orders ', via: 'customer', children: [value('id')] };
	const customers: Table = { ...CUSTOMERS, output: { ...CUSTOMERS.output, format: 'json' } };
	customers.output.json = { ...customers.output.json, nodes: [value('name'), nested] };
	const [plain, children] = toPlanOutput(customers).json.nodes;
	assert.equal('table' in plain, false);
	assert.deepEqual(children, {
		name: 'orders',
		kind: 'children',
		value_type: 'auto',
		source_kind: 'column',
		source: '',
		table: 'shop.orders',
		via: 'customer',
		children: [{ name: 'id', kind: 'value', value_type: 'auto', source_kind: 'column', source: 'id', children: [] }],
	});
});

test('of two lists or file generators with one name the first by path counts', () => {
	const first = { ...createEmptyLookup('status'), columns: ['a'], rows: [{ values: ['1'], weight: '1' }] };
	const second = { ...createEmptyLookup('status'), columns: ['b'], rows: [] };
	assert.deepEqual(toPlanLookups([{ name: 'status', lookup: first }, { name: 'status', lookup: second }, { name: 'broken', lookup: null }]), [
		{ name: 'status', columns: ['a'], rows: [{ values: ['1'], weight: '1' }] },
	]);

	const envelope = { ...createEmptyFileGeneratorFile('envelope'), extension: '.json ', structure: 'json' as const };
	const other = { ...createEmptyFileGeneratorFile('envelope'), extension: 'txt' };
	const generators = toPlanFileGenerators([{ file: envelope }, { file: other }, { file: null }, { file: createEmptyFileGeneratorFile('') }]);
	assert.equal(generators.length, 1);
	assert.equal(generators[0].extension, 'json');
	assert.equal(generators[0].structure, 'json');
});

// --- the sample projects, read from disk as the command line reads them ---------------------------

let samples: Promise<WorkspaceItems> | undefined;
const sampleItems = (): Promise<WorkspaceItems> => (samples ??= readWorkspace('samples'));

async function samplePlan(file: string): Promise<Plan> {
	const items = await sampleItems();
	const entry = items.projects.find((item) => item.relativePath === file);
	assert.ok(entry?.project, `${file} was not read`);
	return planOf(
		buildPlan('samples', entry.project, {
			tables: items.tables,
			generators: toGeneratorList(items.generators),
			lookups: items.lookups,
			fileGenerators: items.fileGenerators,
		}),
	);
}

test('the webshop sample builds a plan with its seed, its lists and the generators it uses', async () => {
	const plan = await samplePlan('webshop.tdproject');
	assert.equal(plan.seed, 20260815);
	assert.equal(plan.reference_date, '2026-08-15T00:00:00');
	assert.equal(plan.output_path, 'output/webshop_{date}');
	assert.deepEqual(
		plan.tables.map((item) => item.label),
		['shop.core.kunden', 'shop.core.warengruppen', 'shop.core.produkte', 'shop.core.adressen', 'shop.sales.bestellungen', 'shop.sales.positionen', 'shop.sales.lieferungen'],
	);
	assert.equal(plan.tables[1].driving_lookup, 'warengruppen');
	assert.deepEqual(plan.tables[4].driving_fk, { table: 'shop.core.kunden', column: 'kunden_nr' });
	assert.ok(plan.lookups.some((list) => list.name === 'banken'));
	assert.ok(plan.custom_generators.some((generator) => generator.name === 'iban_de'));
});

test('the orders of the webshop sample nest their positions and deliveries', async () => {
	const plan = await samplePlan('webshop.tdproject');
	const orders = plan.tables.find((item) => item.label === 'shop.sales.bestellungen');
	assert.equal(orders?.output.format, 'json');
	const nested = orders?.output.json.nodes.filter((node) => node.kind === 'children').map((node) => [node.name, node.table, node.via]);
	assert.deepEqual(nested, [
		['positionen', 'shop.sales.positionen', 'bestell_nr'],
		['lieferungen', 'shop.sales.lieferungen', 'bestell_nr'],
	]);
});

test('the export sample builds a plan that names its file generator', async () => {
	const plan = await samplePlan('exporte.tdproject');
	assert.ok(plan.tables.length > 0);
	assert.ok(plan.file_generators.length > 0);
	assert.ok(plan.tables.some((item) => item.output.format.startsWith('custom:')));
});
