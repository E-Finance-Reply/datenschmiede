import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SetDefinition, createEmptySet } from '../setop/model';
import { Column, Table, createEmptyTable } from '../table/model';
import { SetItem, TableItem, toGeneratorList } from '../workspace/items';
import { Project, createEmptyProject } from './model';
import { buildOutputFiles } from './outputFiles';
import { ProjectPickerNode, ProjectPickerTableNode, buildPickerTree } from './pickerTree';
import { PlanSources, buildPlan, planSetSummary, scalePlan } from './plan';
import { findTableLineInfo, parseProjectText, serializeProject } from './toml';
import { validateProjectSets } from './validation';

// Set operations in a project: selected next to the tables they combine,
// checked with them, and handed to the run after them.

function column(name: string, overrides: Partial<Column> = {}): Column {
	return { name, type: 'string', pk: false, fk: false, fkTable: '', fkColumn: '', description: '', hidden: false, unique: false, nullPercent: '', generator: { id: 'default', params: {} }, ...overrides };
}

function tableItem(relativePath: string, name: string, columns: Column[]): TableItem {
	const table: Table = { ...createEmptyTable(name), schema: 'shop', columns };
	return { relativePath, text: '', error: null, table, label: `shop.${name}` };
}

function setItem(relativePath: string, set: SetDefinition | null): SetItem {
	const label = set && set.name ? (set.schema ? `${set.schema}.${set.name}` : set.name) : relativePath;
	return { relativePath, text: '', error: null, set, label };
}

const CUSTOMERS = tableItem('tables/customers.td', 'customers', [column('customer_no', { pk: true, type: 'integer' }), column('name')]);
const SUPPLIERS = tableItem('tables/suppliers.td', 'suppliers', [column('supplier_no', { pk: true, type: 'integer' }), column('company')]);
const PRODUCTS = tableItem('tables/products.td', 'products', [column('id', { pk: true, type: 'integer' })]);
const TABLES = [CUSTOMERS, PRODUCTS, SUPPLIERS];

function partners(overrides: Partial<SetDefinition> = {}): SetDefinition {
	return {
		...createEmptySet('partners'),
		schema: 'shop.export',
		columns: ['partner_no', 'name'],
		operands: [
			{ operation: '', table: 'shop.customers', columns: ['customer_no', 'name'] },
			{ operation: 'union', table: 'shop.suppliers', columns: ['supplier_no', 'company'] },
		],
		...overrides,
	};
}

const PARTNERS = setItem('sets/partners.tdset', partners());
const generators = toGeneratorList([]);

function project(tables: string[], sets: string[]): Project {
	return { ...createEmptyProject('Shop'), tables: tables.map((path) => ({ path, records: '10' })), sets: sets.map((path) => ({ path })) };
}

const BOTH_TABLES = ['tables/customers.td', 'tables/suppliers.td'];

// --- the project file ---

test('a project lists its set operations by path, after its tables', () => {
	const text = serializeProject(project(['tables/customers.td'], ['sets/partners.tdset', 'sets/other.tdset']));
	assert.ok(text.endsWith('[[tables]]\npath = "tables/customers.td"\nrecords = 10\n\n[[sets]]\npath = "sets/partners.tdset"\n\n[[sets]]\npath = "sets/other.tdset"\n'));
	assert.deepEqual(parseProjectText(text).sets, [{ path: 'sets/partners.tdset' }, { path: 'sets/other.tdset' }]);
	assert.equal(serializeProject(parseProjectText(text)), text);
});

test('a project without set operations says nothing about them', () => {
	const text = serializeProject(project(['tables/customers.td'], []));
	assert.ok(!text.includes('sets'));
	assert.deepEqual(parseProjectText(text).sets, []);
});

test('a set operation listed twice or without a path counts once or not at all', () => {
	const parsed = parseProjectText('name = "p"\n\n[[sets]]\npath = "a.tdset"\n\n[[sets]]\n\n[[sets]]\npath = "a.tdset"\n');
	assert.deepEqual(parsed.sets, [{ path: 'a.tdset' }]);
});

test('the lines of the set operations are found apart from those of the tables', () => {
	const text = serializeProject(project(['tables/customers.td'], ['sets/partners.tdset']));
	const lines = text.split('\n');
	const tables = findTableLineInfo(text);
	const sets = findTableLineInfo(text, 'sets');
	assert.deepEqual([...tables.keys()], ['tables/customers.td']);
	assert.deepEqual([...sets.keys()], ['sets/partners.tdset']);
	assert.equal(lines[sets.get('sets/partners.tdset')?.pathLine as number], 'path = "sets/partners.tdset"');
	assert.equal(lines[sets.get('sets/partners.tdset')?.tablesLine as number], '[[sets]]');
});

// --- the checks ---

const issuesOf = (selected: Project, sets: SetItem[] = [PARTNERS]) =>
	validateProjectSets(selected, sets, TABLES, generators).map((issue) => `${issue.kind}(${issue.label}${issue.detail ? ` -> ${issue.detail}` : ''})${issue.warning ? '?' : ''}`);

test('a set operation whose tables the project lists has nothing to report', () => {
	assert.deepEqual(issuesOf(project(BOTH_TABLES, ['sets/partners.tdset'])), []);
	assert.deepEqual(issuesOf(project([], [])), []);
});

test('a table a set operation reads has to be part of the project', () => {
	assert.deepEqual(issuesOf(project(['tables/customers.td'], ['sets/partners.tdset'])), ['set-table-missing(shop.export.partners -> shop.suppliers)']);
});

test('a set operation whose file is gone or does not parse is a warning', () => {
	assert.deepEqual(issuesOf(project(BOTH_TABLES, ['sets/gone.tdset'])), ['set-missing(sets/gone.tdset)?']);
	assert.deepEqual(issuesOf(project(BOTH_TABLES, ['sets/partners.tdset']), [setItem('sets/partners.tdset', null)]), ['set-missing(sets/partners.tdset)?']);
});

// --- the plan ---

function sources(sets: SetItem[] = [PARTNERS]): PlanSources {
	return { tables: TABLES, generators, lookups: [], fileGenerators: [], sets };
}

function errorsOf(result: ReturnType<typeof buildPlan>): string[] {
	assert.ok('errors' in result, 'the plan was built');
	return result.errors;
}

test('the plan hands a set operation to the run with its tables, its columns and its output', () => {
	const result = buildPlan('/work', project(BOTH_TABLES, ['sets/partners.tdset']), sources());
	assert.ok('plan' in result, 'errors' in result ? result.errors.join('; ') : '');
	const [set] = result.plan.sets ?? [];
	assert.equal(set.label, 'shop.export.partners');
	assert.equal(set.path, 'sets/partners.tdset');
	// The data types are the ones the first table supplies.
	assert.deepEqual(set.columns.map((item) => `${item.name}:${item.type}`), ['partner_no:integer', 'name:string']);
	assert.deepEqual(set.operands, [
		{ table: 'shop.customers', operation: '', columns: ['customer_no', 'name'] },
		{ table: 'shop.suppliers', operation: 'union', columns: ['supplier_no', 'company'] },
	]);
	assert.equal(set.output.format, 'csv');
	assert.equal(planSetSummary(set), 'shop.export.partners: shop.customers union shop.suppliers');
	// Scaling changes the tables; what is combined from them follows by itself.
	assert.deepEqual(scalePlan(result.plan, 10).sets, result.plan.sets);
	assert.equal(scalePlan(result.plan, 10).tables[0].records, 100);
});

test('a plan without set operations does not name any', () => {
	const result = buildPlan('/work', project(BOTH_TABLES, []), sources());
	assert.ok('plan' in result);
	assert.ok(!('sets' in result.plan));
});

test('the run log spells an operation of two words out', () => {
	const result = buildPlan(
		'/work',
		project(BOTH_TABLES, ['sets/partners.tdset']),
		sources([setItem('sets/partners.tdset', partners({ operands: [partners().operands[0], { ...partners().operands[1], operation: 'UNION ALL' }] }))]),
	);
	assert.ok('plan' in result);
	assert.equal(planSetSummary((result.plan.sets ?? [])[0]), 'shop.export.partners: shop.customers union all shop.suppliers');
});

test('what keeps a set operation from being computed stops the run, in the words of the Problems view', () => {
	// A table it reads is not part of the project.
	assert.deepEqual(errorsOf(buildPlan('/work', project(['tables/customers.td'], ['sets/partners.tdset']), sources())), [
		'Set operation "shop.export.partners" reads table "shop.suppliers", but "shop.suppliers" is not part of this project, so a run would not generate it. Select it on the Tables tab.',
	]);
	// Its file is gone.
	assert.deepEqual(errorsOf(buildPlan('/work', project(BOTH_TABLES, ['sets/gone.tdset']), sources())), ['"sets/gone.tdset" was not found.']);
	// A column it names does not exist.
	const broken = setItem('sets/partners.tdset', partners({ operands: [partners().operands[0], { operation: 'minus', table: 'shop.suppliers', columns: ['supplier_no', 'gone'] }] }));
	assert.deepEqual(errorsOf(buildPlan('/work', project(BOTH_TABLES, ['sets/partners.tdset']), sources([broken]))), [
		'Set operation "shop.export.partners": Result column "name": column "gone" was not found in table "shop.suppliers". It may have been renamed or removed.',
	]);
	// It has nothing to write yet.
	const empty = setItem('sets/partners.tdset', { ...createEmptySet('partners'), schema: 'shop.export' });
	assert.deepEqual(errorsOf(buildPlan('/work', project(BOTH_TABLES, ['sets/partners.tdset']), sources([empty]))), [
		'Set operation "shop.export.partners" has no tables or no result columns yet — there is nothing to write.',
	]);
});

test('a set operation called like a table of the project, or like another one, stops the run', () => {
	const likeATable = setItem('sets/partners.tdset', partners({ schema: 'shop', name: 'customers' }));
	assert.deepEqual(errorsOf(buildPlan('/work', project(BOTH_TABLES, ['sets/partners.tdset']), sources([likeATable]))), [
		'Set operation "shop.customers" is called like a table or another set operation of this project.',
	]);
	const twin = setItem('sets/twin.tdset', partners());
	assert.deepEqual(errorsOf(buildPlan('/work', project(BOTH_TABLES, ['sets/partners.tdset', 'sets/twin.tdset']), sources([PARTNERS, twin]))), [
		'Set operation "shop.export.partners" is called like a table or another set operation of this project.',
	]);
});

test('a warning about a set operation does not stop the run', () => {
	// A single table: nothing to combine, but something to write.
	const single = setItem('sets/partners.tdset', partners({ operands: [partners().operands[0]] }));
	const result = buildPlan('/work', project(BOTH_TABLES, ['sets/partners.tdset']), sources([single]));
	assert.ok('plan' in result, 'errors' in result ? result.errors.join('; ') : '');
	assert.equal(result.plan.sets?.[0].operands.length, 1);
});

// --- the Tables tab ---

function tableNodes(nodes: ProjectPickerNode[]): ProjectPickerTableNode[] {
	return nodes.flatMap((node) => (node.kind === 'table' ? [node] : tableNodes(node.children)));
}

function pickerState(selected: Project, sets: SetItem[] = [PARTNERS]): Record<string, string> {
	return Object.fromEntries(
		tableNodes(buildPickerTree(selected, TABLES, generators, sets)).map((node) => [
			node.label,
			`${node.set ? 'set, ' : ''}${node.checked ? 'checked' : 'unchecked'}${node.locked ? ', locked' : ''}${node.found ? '' : ', not found'}`,
		]),
	);
}

test('a set operation sits in the tree of the Tables tab, under its own schema', () => {
	const tree = buildPickerTree(project([], []), TABLES, generators, [PARTNERS]);
	const [shop] = tree;
	assert.equal(shop.kind === 'group' && shop.segment, 'shop');
	// Tables of a group first, then its set operations, then what is nested below.
	assert.deepEqual(
		shop.kind === 'group' ? shop.children.map((node) => (node.kind === 'group' ? `[${node.segment}]` : node.label)) : [],
		['[export]', 'shop.customers', 'shop.products', 'shop.suppliers'],
	);
	const [set] = tableNodes(tree).filter((node) => node.set);
	assert.equal(set.label, 'shop.export.partners');
	assert.equal(set.path, 'sets/partners.tdset');
	assert.deepEqual(set.operands, [{ table: 'shop.customers', operation: '' }, { table: 'shop.suppliers', operation: 'union' }]);
});

test('a selected set operation keeps the tables it reads in the project', () => {
	assert.deepEqual(pickerState(project(BOTH_TABLES, ['sets/partners.tdset'])), {
		'shop.customers': 'checked, locked',
		'shop.products': 'unchecked',
		'shop.suppliers': 'checked, locked',
		'shop.export.partners': 'set, checked',
	});
	// Not selected, it holds nothing.
	assert.deepEqual(pickerState(project(BOTH_TABLES, [])), {
		'shop.customers': 'checked',
		'shop.products': 'unchecked',
		'shop.suppliers': 'checked',
		'shop.export.partners': 'set, unchecked',
	});
});

test('a set operation that does not parse is shown, but cannot be selected', () => {
	assert.deepEqual(pickerState(project([], ['sets/partners.tdset']), [setItem('sets/partners.tdset', null)])['sets/partners.tdset'], 'set, unchecked, not found');
});

// --- the files of a run ---

test('a selected set operation is one more file of the run, without an estimate', () => {
	const rows = buildOutputFiles(project(BOTH_TABLES, ['sets/partners.tdset']), TABLES, [], null, [], [PARTNERS]);
	assert.deepEqual(rows.map((row) => row.label), ['shop.customers', 'shop.suppliers', 'shop.export.partners']);
	const set = rows[2];
	assert.equal(set.set, true);
	assert.equal(set.found, true);
	assert.equal(set.ext, '.csv');
	assert.equal(set.estimatedMin, undefined);
	assert.equal(set.records, undefined);
});

test('the file of a set operation takes its name and type from its own output settings', () => {
	const custom = partners();
	custom.output.fileName = 'partners_{date}';
	custom.output.format = 'json';
	const temporary = partners({ name: 'scratch' });
	temporary.output.format = 'temp';
	const rows = buildOutputFiles(
		project(BOTH_TABLES, ['sets/partners.tdset', 'sets/scratch.tdset', 'sets/gone.tdset']),
		TABLES,
		[],
		{ counts: { 'shop.export.partners': 17 } } as never,
		[],
		[setItem('sets/partners.tdset', custom), setItem('sets/scratch.tdset', temporary)],
	).filter((row) => row.set);
	assert.deepEqual(
		rows.map((row) => [row.label, row.fileName, row.ext, row.found, row.temporary ?? false, row.lastRunRecords]),
		[
			['shop.export.partners', 'partners_{date}', '.json', true, false, 17],
			// A temporary result writes no file, so it has no extension either.
			['shop.export.scratch', '{schema}_{table}', '', true, true, undefined],
			['sets/gone.tdset', '', '.csv', false, false, undefined],
		],
	);
});
