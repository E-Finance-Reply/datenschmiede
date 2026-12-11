import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyFileGeneratorFile } from '../filegen/model';
import { createEmptyLookup } from '../lookup/model';
import { Column, FkCondition, Relation, StructureNode, Table, createEmptyTable, createStructureNode } from '../table/model';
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

const COUNTS = [{ path: 'customers.td', records: '100' }, { path: 'orders.td', records: '1..3' }];

/** The orders with the given relationships. */
function ordersWith(relations: Relation[], columns: Column[] = ORDERS.columns): Table {
	return { ...table('orders', columns), relations };
}

/** The plan of the customers and the given orders. */
function planWith(orders: Table, counts = COUNTS): Plan {
	return planOf(buildPlan('/work', project(counts), sources({ 'customers.td': CUSTOMERS, 'orders.td': orders })));
}

test('the relationships of a table reach the runner trimmed, every condition with how it is joined', () => {
	const orders = ordersWith([
		{
			name: ' Named ',
			records: '',
			keys: [
				{
					column: ' customer ',
					conditions: [
						{ column: ' name ', operator: ' != ', value: ' Ada ', connector: 'or' },
						{ column: 'id', operator: '', value: '' },
						{ column: 'name', operator: 'in', value: 'Ada, Grace', connector: ' OR ' },
					],
				},
			],
		},
		// One that restricts nothing is a relationship all the same; an entry without conditions says nothing.
		{ name: '', records: '', keys: [{ column: 'customer', conditions: [] }] },
	]);
	const plan = planWith(orders);
	const [customers, planned] = plan.tables;
	assert.deepEqual(customers.relations, []);
	assert.deepEqual(planned.relations, [
		{
			name: 'Named',
			records: null,
			keys: [
				{
					column: 'customer',
					conditions: [
						// The first condition is joined with nothing.
						{ column: 'name', operator: '!=', value: 'Ada', connector: 'and' },
						{ column: 'id', operator: '=', value: '', connector: 'and' },
						{ column: 'name', operator: 'in', value: 'Ada, Grace', connector: 'or' },
					],
					additional_records: 0,
				},
			],
		},
		{ name: '', records: null, keys: [] },
	]);
	// The column the count per customer follows is still the foreign key, conditions or not.
	assert.equal(planned.driving_fk_column, 'customer');
	// The columns themselves carry nothing about it any more.
	assert.equal('fk_conditions' in planned.columns[1], false);
});

test('a relationship can have a number of records of its own, read where a foreign key decides the records', () => {
	const relations: Relation[] = [
		{ name: 'few', records: ' 2 ', keys: [] },
		{ name: 'range', records: '0..5', keys: [] },
		{ name: 'project', records: '', keys: [] },
	];
	assert.deepEqual(planWith(ordersWith(relations)).tables[1].relations.map((relation) => relation.records), [{ min: 2, max: 2 }, { min: 0, max: 5 }, null]);

	// Without such a foreign key nothing reads it (the Problems view says so): the table has a count of its own.
	const waiting = ORDERS.columns.map((item) => (item.fk ? { ...item, fkDeferred: true } : item));
	const fixed = planWith(ordersWith(relations, waiting), [COUNTS[0], { path: 'orders.td', records: '50' }]);
	assert.deepEqual(fixed.tables[1].relations.map((relation) => relation.records), [null, null, null]);
	assert.equal(fixed.tables[1].records, 50);
});

test('a relationship the runner could not act on stops the plan with the words of the Problems view', () => {
	const failing = (relations: Relation[], columns?: Column[]) =>
		errorsOf(buildPlan('/work', project(COUNTS), sources({ 'customers.td': CUSTOMERS, 'orders.td': ordersWith(relations, columns) })));
	const named = [{ column: 'name', operator: '=', value: 'Ada' }];

	assert.deepEqual(failing([{ name: 'a', records: 'viele', keys: [] }]), [
		'Table "shop.orders": Relationship "a": invalid number of records "viele" — use e.g. "2" or "0..3", or leave it empty to use the number set in the project.',
	]);
	assert.match(failing([{ name: '', records: '', keys: [{ column: 'note', conditions: named }] }])[0], /^Table "shop\.orders": Relationship "1": "note" is no foreign key column of this table/);
	assert.match(failing([{ name: '', records: '', keys: [{ column: ' ', conditions: named }] }])[0], /an entry names no foreign key column/);
	assert.match(
		failing([{ name: '', records: '', keys: [{ column: 'customer', conditions: named }, { column: 'customer', conditions: named }] }])[0],
		/foreign key column "customer" has more than one entry/,
	);
	// Two records of one customer would carry the same key value.
	const unique = ORDERS.columns.map((item) => (item.fk ? { ...item, unique: true } : item));
	assert.match(failing([{ name: '', records: '2', keys: [] }], unique)[0], /must be unique/);
	assert.deepEqual(planWith(ordersWith([{ name: '', records: '0..1', keys: [] }], unique), [COUNTS[0], { path: 'orders.td', records: '1' }]).tables[1].relations[0].records, { min: 0, max: 1 });
});

/** Orders whose customer has to have a name, with `additional` more such customers asked for. */
function ordersAdding(additional: string, conditions: FkCondition[] = [{ column: 'name', operator: '!=', value: '' }], columns?: Column[]): Table {
	return ordersWith([{ name: '', records: '', keys: [{ column: 'customer', conditions, additionalRecords: additional }] }], columns);
}

const BOTH_COUNTS = COUNTS;

test('the records a relationship adds are handed to the table its foreign key points at', () => {
	const invoices: Table = {
		...table('invoices', [column('payer', { fk: true, fkTable: 'shop.customers', fkColumn: 'id', generator: { id: 'foreign-key', params: {} } })]),
		relations: [{ name: '', records: '', keys: [{ column: 'payer', conditions: [{ column: 'id', operator: '>', value: '5' }], additionalRecords: '7' }] }],
	};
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
	assert.deepEqual(orders.relations[0].keys.map((key) => key.additional_records), [25]);
	assert.equal(planTableSummary(customers), 'shop.customers: 100 records, plus 25 for shop.orders.customer, plus 7 for shop.invoices.payer');
	// A fixed number, like the table's own: it scales with it.
	const tenth = scalePlan(plan, 0.1);
	assert.deepEqual(tenth.tables[0].additional_records.map((group) => group.count), [3, 1]);
	assert.deepEqual(tenth.tables[1].relations[0].keys.map((key) => key.additional_records), [3]);
	assert.equal(tenth.tables[0].records, 10);
	// The plan it was scaled from is left as it was.
	assert.deepEqual(plan.tables[0].additional_records.map((group) => group.count), [25, 7]);
	assert.deepEqual(plan.tables[1].relations[0].keys.map((key) => key.additional_records), [25]);
});

test('additional records for conditions joined by "or" are shared out among the alternatives', () => {
	const conditions: FkCondition[] = [
		{ column: 'name', operator: '=', value: 'Ada' },
		{ column: 'id', operator: '>', value: '5' },
		{ column: 'name', operator: '=', value: 'Grace', connector: 'or' },
		{ column: 'id', operator: '=', value: '1', connector: 'or' },
	];
	const groups = (additional: string) => planWith(ordersAdding(additional, conditions)).tables[0].additional_records;
	// Each group meets ONE alternative, and all of its conditions; the first ones take what is left over.
	assert.deepEqual(groups('8'), [
		{ count: 3, conditions: [{ column: 'name', operator: '=', value: 'Ada' }, { column: 'id', operator: '>', value: '5' }], table: 'shop.orders', column: 'customer' },
		{ count: 3, conditions: [{ column: 'name', operator: '=', value: 'Grace' }], table: 'shop.orders', column: 'customer' },
		{ count: 2, conditions: [{ column: 'id', operator: '=', value: '1' }], table: 'shop.orders', column: 'customer' },
	]);
	// Fewer records than alternatives: the last ones go without.
	assert.deepEqual(groups('2').map((group) => [group.count, group.conditions[0].value]), [[1, 'Ada'], [1, 'Grace']]);
});

test('every relationship asks for its own additional records', () => {
	const orders = ordersWith([
		{ name: 'a', records: '', keys: [{ column: 'customer', conditions: [{ column: 'name', operator: '=', value: 'Ada' }], additionalRecords: '4' }] },
		{ name: 'b', records: '', keys: [{ column: 'customer', conditions: [{ column: 'name', operator: '=', value: 'Grace' }], additionalRecords: '6' }] },
		{ name: 'c', records: '', keys: [{ column: 'customer', conditions: [{ column: 'name', operator: '=', value: 'Edsger' }] }] },
	]);
	assert.deepEqual(planWith(orders).tables[0].additional_records.map((group) => [group.count, group.conditions[0].value]), [[4, 'Ada'], [6, 'Grace']]);
});

test('a number of additional records without conditions asks for nothing', () => {
	const none = planWith(ordersAdding('25', []));
	assert.deepEqual(none.tables[0].additional_records, []);
	assert.deepEqual(none.tables[1].relations, [{ name: '', records: null, keys: [] }]);
});

test('additional records that cannot be created stop the plan with the words of the Problems view', () => {
	const errors = errorsOf(buildPlan('/work', project(BOTH_COUNTS), sources({ 'customers.td': CUSTOMERS, 'orders.td': ordersAdding('viele') })));
	assert.equal(errors.length, 1);
	assert.match(errors[0], /^Table "shop\.orders": Relationship "1", foreign key column "customer": "viele" is not a number of additional records/);

	// A hierarchy cannot ask for any: its records are the ones that point.
	const tree: Table = {
		...table('orders', [column('id', { pk: true, type: 'integer' }), column('parent', { fk: true, fkTable: 'shop.orders', fkColumn: 'id', generator: { id: 'foreign-key', params: {} } })]),
		relations: [{ name: '', records: '', keys: [{ column: 'parent', conditions: [{ column: 'id', operator: '>', value: '1' }], additionalRecords: '3' }] }],
	};
	const self = errorsOf(buildPlan('/work', project([{ path: 'orders.td', records: '10' }]), sources({ 'orders.td': tree })));
	assert.match(self[0], /a reference to the table itself cannot create additional records/);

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

test('the run log names the counts relationships set themselves, one per relationship', () => {
	const summary = (relations: Relation[]) => {
		const orders: Table = { ...ORDERS, relations };
		const plan = planOf(buildPlan('/work', project([{ path: 'customers.td', records: '100' }, { path: 'orders.td', records: '1..3' }]), sources({ 'customers.td': CUSTOMERS, 'orders.td': orders })));
		return planTableSummary(plan.tables[1]);
	};
	const key = (value: string) => [{ column: 'customer', conditions: [{ column: 'name', operator: '=', value }] }];
	// None of its own: what the project says, as without relationships.
	assert.equal(summary([{ name: 'ada', records: '', keys: key('Ada') }, { name: 'grace', records: '', keys: key('Grace') }]), 'shop.orders: 1..3 per shop.customers');
	// Its own, or the project's where it has none; without a name it goes by its position.
	assert.equal(summary([{ name: 'ada', records: '2', keys: key('Ada') }, { name: '', records: '', keys: key('Grace') }]), 'shop.orders: 2 (ada), 1..3 (2) per shop.customers');
	// A single one needs no name to be told apart.
	assert.equal(summary([{ name: '', records: '0..5', keys: key('Ada') }]), 'shop.orders: 0..5 per shop.customers');
	assert.equal(summary([{ name: 'ada', records: '0..5', keys: key('Ada') }]), 'shop.orders: 0..5 (ada) per shop.customers');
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
			sets: items.sets,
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

test('the webshop sample hands its set operations to the run, after its tables', async () => {
	const plan = await samplePlan('webshop.tdproject');
	assert.deepEqual(
		(plan.sets ?? []).map((set) => [set.label, set.output.format, set.operands.map((operand) => `${operand.operation} ${operand.table}`.trim())]),
		[
			['shop.core.laender', 'json', ['shop.core.kunden', 'union shop.core.adressen', 'union shop.sales.lieferungen']],
			['shop.sales.offene_bestellungen', 'csv', ['shop.sales.bestellungen', 'minus shop.sales.lieferungen']],
		],
	);
	// The result column of the three tables' countries is named once, whatever the tables call theirs.
	assert.deepEqual(plan.sets?.[0].operands.map((operand) => operand.columns), [['land'], ['land'], ['empfaenger_land']]);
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

// Foreign keys that are filled in afterwards.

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
