import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyFileGeneratorFile } from '../filegen/model';
import { createEmptyLookup } from '../lookup/model';
import { Column, StructureNode, Table, createEmptyTable, createStructureNode } from '../table/model';
import { WorkspaceItems, toGeneratorList } from '../workspace/items';
import { readWorkspace } from '../workspace/source';
import { Project, createEmptyProject } from './model';
import { ChainSource } from './chains';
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

function sources(tables: Record<string, Table>, chains: ChainSource[] = []): PlanSources {
	return {
		tables: Object.entries(tables).map(([relativePath, item]) => ({ relativePath, table: item })),
		generators: toGeneratorList([]),
		lookups: [],
		fileGenerators: [],
		chains,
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

test('the conditions of a foreign key reach the runner trimmed, every column names its own', () => {
	const narrowed = table('orders', [
		column('id', { pk: true, type: 'integer' }),
		column('customer', {
			fk: true,
			fkTable: 'shop.customers',
			fkColumn: 'id',
			fkConditions: [
				{ column: ' name ', operator: ' != ', value: ' Ada ' },
				{ column: 'id', operator: '', value: '' },
				{ column: 'name', operator: 'in', value: 'Ada, Grace' },
			],
			generator: { id: 'foreign-key', params: {} },
		}),
		// Conditions left on a column that is no foreign key any more are none.
		column('note', { fkConditions: [{ column: 'name', operator: '=', value: 'x' }] }),
	]);
	const plan = planOf(
		buildPlan('/work', project([{ path: 'customers.td', records: '100' }, { path: 'orders.td', records: '1..3' }]), sources({ 'customers.td': CUSTOMERS, 'orders.td': narrowed })),
	);
	const [customers, orders] = plan.tables;
	assert.deepEqual(customers.columns.map((item) => item.fk_conditions), [[], []]);
	assert.deepEqual(orders.columns.map((item) => item.fk_conditions), [
		[],
		[
			{ column: 'name', operator: '!=', value: 'Ada' },
			{ column: 'id', operator: '=', value: '' },
			{ column: 'name', operator: 'in', value: 'Ada, Grace' },
		],
		[],
	]);
	// The column the count per customer follows is still the foreign key, conditions or not.
	assert.equal(orders.driving_fk_column, 'customer');
});

/** Orders whose customer has to have a name, with `additional` more such customers asked for. */
function ordersAdding(additional: string, overrides: Partial<Column> = {}): Table {
	return table('orders', [
		column('id', { pk: true, type: 'integer' }),
		column('customer', {
			fk: true,
			fkTable: 'shop.customers',
			fkColumn: 'id',
			fkConditions: [{ column: 'name', operator: '!=', value: '' }],
			fkAdditionalRecords: additional,
			generator: { id: 'foreign-key', params: {} },
			...overrides,
		}),
	]);
}

const BOTH_COUNTS = [{ path: 'customers.td', records: '100' }, { path: 'orders.td', records: '1..3' }];

test('the records a foreign key adds are handed to the table it points at', () => {
	const invoices = table('invoices', [
		column('payer', { fk: true, fkTable: 'shop.customers', fkColumn: 'id', fkConditions: [{ column: 'id', operator: '>', value: '5' }], fkAdditionalRecords: '7', generator: { id: 'foreign-key', params: {} } }),
	]);
	const plan = planOf(
		buildPlan(
			'/work',
			project([...BOTH_COUNTS, { path: 'invoices.td', records: '1' }]),
			sources({ 'customers.td': CUSTOMERS, 'orders.td': ordersAdding(' 25 '), 'invoices.td': invoices }),
		),
	);
	const [customers, orders, bills] = plan.tables;
	assert.deepEqual(customers.additional_records, [
		{ count: 25, conditions: [{ column: 'name', operator: '!=', value: '' }], table: 'shop.orders', column: 'customer' },
		{ count: 7, conditions: [{ column: 'id', operator: '>', value: '5' }], table: 'shop.invoices', column: 'payer' },
	]);
	assert.deepEqual([orders.additional_records, bills.additional_records], [[], []]);
	assert.deepEqual(orders.columns.map((item) => item.fk_additional_records), [0, 25]);
	assert.equal(planTableSummary(customers), 'shop.customers: 100 records, plus 25 for shop.orders.customer, plus 7 for shop.invoices.payer');
	// A fixed number, like the table's own: it scales with it.
	const tenth = scalePlan(plan, 0.1);
	assert.deepEqual(tenth.tables[0].additional_records.map((group) => group.count), [3, 1]);
	assert.deepEqual(tenth.tables[1].columns.map((item) => item.fk_additional_records), [0, 3]);
	assert.equal(tenth.tables[0].records, 10);
	// The plan it was scaled from is left as it was.
	assert.deepEqual(plan.tables[0].additional_records.map((group) => group.count), [25, 7]);
});

test('a number of additional records without conditions, or on a column that is no foreign key, asks for nothing', () => {
	const none = planOf(buildPlan('/work', project(BOTH_COUNTS), sources({ 'customers.td': CUSTOMERS, 'orders.td': ordersAdding('25', { fkConditions: [] }) })));
	assert.deepEqual(none.tables[0].additional_records, []);
	// (Without its foreign key the table of the orders has a count of its own.)
	const counts = [BOTH_COUNTS[0], { path: 'orders.td', records: '5' }];
	const former = planOf(buildPlan('/work', project(counts), sources({ 'customers.td': CUSTOMERS, 'orders.td': ordersAdding('25', { fk: false }) })));
	assert.deepEqual(former.tables[0].additional_records, []);
});

test('additional records that cannot be created stop the plan with the words of the Problems view', () => {
	const errors = errorsOf(buildPlan('/work', project(BOTH_COUNTS), sources({ 'customers.td': CUSTOMERS, 'orders.td': ordersAdding('viele') })));
	assert.equal(errors.length, 1);
	assert.match(errors[0], /"viele" is not a number of additional records/);

	// A table led by a lookup list has one record per list row, and no more.
	const led: Table = { ...CUSTOMERS, drivingLookup: 'groups' };
	const withList = { ...sources({ 'customers.td': led, 'orders.td': ordersAdding('5') }), lookups: [{ name: 'groups', lookup: { ...createEmptyLookup('groups'), columns: ['id'], rows: [] } }] };
	const refused = errorsOf(buildPlan('/work', project(BOTH_COUNTS), withList));
	assert.deepEqual(refused, [
		'Column "shop.orders.customer": table "shop.customers" gets exactly one record per row of lookup list "groups", so no additional records can be created in it.',
	]);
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
			chains: items.chains,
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

// Foreign keys that are filled in afterwards, and chains of linked records.

const CARD_HOLDERS = table('holders', [
	column('id', { pk: true, type: 'integer' }),
	column('segment'),
	column('main_card', { fk: true, fkTable: 'shop.cards', fkColumn: 'no', fkDeferred: true, generator: { id: 'foreign-key', params: {} } }),
]);
const CARDS = table('cards', [
	column('no', { pk: true, type: 'integer' }),
	column('holder', { fk: true, fkTable: 'shop.holders', fkColumn: 'id', generator: { id: 'foreign-key', params: {} } }),
	column('kind'),
]);
const MUTUAL = { 'holders.td': CARD_HOLDERS, 'cards.td': CARDS };
const MUTUAL_COUNTS = [{ path: 'holders.td', records: '50' }, { path: 'cards.td', records: '1..2' }];

test('a foreign key that is filled in afterwards does not decide the records of its table', () => {
	const plan = planOf(buildPlan('/work', project(MUTUAL_COUNTS), sources(MUTUAL)));
	const [holders, cards] = plan.tables;
	// The holders are a table of their own count although they point at the cards...
	assert.equal(holders.records, 50);
	assert.equal(holders.driving_fk, null);
	assert.deepEqual(holders.columns.map((c) => c.fk_deferred), [false, false, true]);
	// ...and the cards hang on the holders.
	assert.deepEqual(cards.records, { min: 1, max: 2 });
	assert.equal(cards.driving_fk_column, 'holder');
	assert.deepEqual(cards.columns.map((c) => c.fk_deferred), [false, false, false]);
});

test('the mark of a column that is no foreign key does not count', () => {
	const former = table('holders', [column('id', { pk: true, type: 'integer' }), column('main_card', { fkTable: 'shop.cards', fkColumn: 'no', fkDeferred: true })]);
	const plan = planOf(buildPlan('/work', project([{ path: 'holders.td', records: '5' }]), sources({ 'holders.td': former })));
	assert.deepEqual(plan.tables[0].columns.map((c) => c.fk_deferred), [false, false]);
});

/** The chain as its file defines it, and the entry of a project that has it created four times. */
const BACK_AND_FORTH_FILE: ChainSource = {
	relativePath: 'chains/back-and-forth.tdchain',
	name: 'Back and forth',
	chain: {
		name: 'Back and forth',
		description: '',
		steps: [
			{ table: 'shop.holders', conditions: [{ column: 'segment', operator: '=', value: ' vip ' }] },
			{ table: 'shop.cards', link: { table: 'shop.holders', column: 'main_card' }, conditions: [{ column: 'kind', operator: '=', value: 'gold' }] },
			{ table: 'shop.holders', link: { table: 'shop.cards', column: 'holder' }, conditions: [] },
		],
	},
};
const BACK_AND_FORTH = { name: 'Back and forth', records: '4' };

test('every step of a chain reaches the table it belongs to, with what joins it to the steps next to it', () => {
	const plan = planOf(buildPlan('/work', project(MUTUAL_COUNTS, { chains: [BACK_AND_FORTH] }), sources(MUTUAL, [BACK_AND_FORTH_FILE])));
	const [holders, cards] = plan.tables;
	assert.deepEqual(holders.additional_records, [
		{
			count: 4,
			conditions: [{ column: 'segment', operator: '=', value: 'vip' }],
			table: '',
			column: '',
			id: 'chain:0:0',
			chain: 'Back and forth',
			step: 1,
			links: [{ column: 'main_card', table: 'shop.cards', group: 'chain:0:1' }],
			keep: [],
			claim: null,
		},
		{ count: 4, conditions: [], table: '', column: '', id: 'chain:0:2', chain: 'Back and forth', step: 3, links: [], keep: ['id'], claim: null },
	]);
	assert.deepEqual(cards.additional_records, [
		{
			count: 4,
			conditions: [{ column: 'kind', operator: '=', value: 'gold' }],
			table: '',
			column: '',
			id: 'chain:0:1',
			chain: 'Back and forth',
			step: 2,
			links: [{ column: 'holder', table: 'shop.holders', group: 'chain:0:2' }],
			keep: ['no'],
			// Joined through the foreign key that decides the cards: one of the cards its holder gets anyway.
			claim: 'holder',
		},
	]);
	assert.equal(planTableSummary(holders), 'shop.holders: 50 records, plus 4 for chain "Back and forth", plus 4 for chain "Back and forth"');
	assert.equal(planTableSummary(cards), 'shop.cards: 1..2 per shop.holders');
});

test('a chain scales with the plan like a fixed count, every step alike', () => {
	const plan = planOf(buildPlan('/work', project(MUTUAL_COUNTS, { chains: [BACK_AND_FORTH] }), sources(MUTUAL, [BACK_AND_FORTH_FILE])));
	const counts = (scaled: Plan) => scaled.tables.flatMap((t) => t.additional_records.map((group) => group.count));
	assert.deepEqual(counts(scalePlan(plan, 10)), [40, 40, 40]);
	assert.deepEqual(counts(scalePlan(plan, 0.1)), [1, 1, 1]);
});

test('a chain that cannot be created stops the plan — with what is wrong with its definition, not a pointer to its file', () => {
	const broken: ChainSource = {
		relativePath: 'chains/broken.tdchain',
		name: 'Broken',
		chain: { name: 'Broken', description: '', steps: [{ table: 'shop.holders', conditions: [] }, { table: 'shop.nowhere', conditions: [] }] },
	};
	const selected = project(MUTUAL_COUNTS, { chains: [{ name: 'Broken', records: 'many' }, { name: 'Gone', records: '1' }] });
	assert.deepEqual(errorsOf(buildPlan('/work', selected, sources(MUTUAL, [broken]))), [
		'Chain "Broken": "many" is not a number of chains — use a whole number from 1 on.',
		'Chain "Broken", step 2: table "shop.nowhere" was not found. It may have been deleted, renamed, or moved.',
		'Chain "Gone" was not found. It may have been deleted or renamed.',
	]);
});

test('a chain that is still written into the project stops the plan until it has moved into a file', () => {
	const inline = { name: 'Old', records: '2', steps: BACK_AND_FORTH_FILE.chain?.steps };
	assert.deepEqual(errorsOf(buildPlan('/work', project(MUTUAL_COUNTS, { chains: [inline] }), sources(MUTUAL))), [
		'Chain "Old" is still written into the project. Chains are files of their own now — open the project in its editor to move it into one.',
	]);
});

test('a project without chains hands the runner none', () => {
	const plan = planOf(buildPlan('/work', project(MUTUAL_COUNTS), sources(MUTUAL)));
	assert.deepEqual(plan.tables.map((t) => t.additional_records), [[], []]);
});
