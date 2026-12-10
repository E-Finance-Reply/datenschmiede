import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatProjectIssueMessage } from '../diagnosticMessages';
import { Column, StructureNode, Table, createEmptyTable, createStructureNode, logicalTableName } from '../table/model';
import { WorkspaceItems, buildWorkspaceItems, toGeneratorList } from '../workspace/items';
import { validateWorkspace } from '../workspace/validate';
import { Project, ProjectTable, createEmptyProject } from './model';
import { ProjectPickerNode, ProjectPickerTableNode, buildPickerTree } from './pickerTree';
import { buildPlan } from './plan';
import { serializeProject } from './toml';
import { RequiredTableSource, validateRequiredTables } from './validation';

// A table the project needs but does not list: a table of the project gained a
// reference after it was selected, or the file was edited by hand. The Problems
// view, the run and the Tables tab have to agree on it.

function column(name: string, overrides: Partial<Column> = {}): Column {
	return { name, type: 'string', pk: false, fk: false, fkTable: '', fkColumn: '', description: '', hidden: false, unique: false, nullPercent: '', generator: { id: 'default', params: {} }, ...overrides };
}

const fk = (name: string, table: string): Column => column(name, { fk: true, fkTable: table, fkColumn: 'id', generator: { id: 'foreign-key', params: {} } });

function table(name: string, columns: Column[]): Table {
	return { ...createEmptyTable(name), schema: 'shop', columns: [column('id', { pk: true, type: 'integer' }), ...columns] };
}

const CUSTOMERS = table('customers', []);
const ORDERS = table('orders', [fk('customer', 'shop.customers')]);
/** Its first foreign key points at the customers, the second one at the orders. */
const NOTES = table('notes', [fk('customer', 'shop.customers'), fk('order', 'shop.orders')]);
const EMPLOYEES = table('employees', [fk('manager', 'shop.employees')]);

function nesting(): Table {
	const value: StructureNode = { ...createStructureNode('value', 'id'), source: 'id' };
	const children: StructureNode = { ...createStructureNode('children', 'orders'), table: 'shop.orders', via: 'customer', children: [] };
	const customers = table('customers', []);
	customers.output = { ...customers.output, format: 'json', json: { ...customers.output.json, nodes: [value, children] } };
	return customers;
}

const FILES: Record<string, Table> = { 'customers.td': CUSTOMERS, 'orders.td': ORDERS, 'notes.td': NOTES, 'employees.td': EMPLOYEES };

function sources(files: Record<string, Table> = FILES): RequiredTableSource[] {
	return Object.entries(files).map(([relativePath, item]) => ({ relativePath, table: item, label: logicalTableName(item) }));
}

function project(...tables: ProjectTable[]): Project {
	return { ...createEmptyProject('Shop'), tables };
}

const generators = toGeneratorList([]);

test('a table the project needs but does not list is reported on the table that needs it', () => {
	assert.deepEqual(validateRequiredTables(project({ path: 'orders.td', records: '1..3' }), sources(), generators), [
		{ path: 'orders.td', label: 'shop.orders', kind: 'required-table-missing', detail: 'shop.customers' },
	]);
	// Once per table it needs, also when one of them is listed.
	assert.deepEqual(
		validateRequiredTables(project({ path: 'notes.td', records: '1' }, { path: 'orders.td', records: '1' }), sources(), generators).map((issue) => [issue.path, issue.detail]),
		[
			['notes.td', 'shop.customers'],
			['orders.td', 'shop.customers'],
		],
	);
});

test('nothing is reported when everything needed is listed, for a reference to the table itself, or for a file that is gone', () => {
	assert.deepEqual(validateRequiredTables(project({ path: 'customers.td', records: '10' }, { path: 'orders.td', records: '1..3' }), sources(), generators), []);
	assert.deepEqual(validateRequiredTables(project({ path: 'employees.td', records: '10' }), sources(), generators), []);
	assert.deepEqual(validateRequiredTables(project({ path: 'gone.td', records: '10' }), sources(), generators), []);
});

test('the tables whose records a file nests are needed as well', () => {
	assert.deepEqual(
		validateRequiredTables(project({ path: 'customers.td', records: '10' }), sources({ ...FILES, 'customers.td': nesting() }), generators).map((issue) => [issue.label, issue.detail]),
		[['shop.customers', 'shop.orders']],
	);
});

test('the message names both tables and where to add the missing one', () => {
	assert.equal(
		formatProjectIssueMessage({ path: 'orders.td', label: 'shop.orders', kind: 'required-table-missing', detail: 'shop.customers' }),
		'Table "shop.orders" needs table "shop.customers" for a foreign key, a generator or the records nested in its file, but "shop.customers" is not part of this project, so a run would not generate it. Select it on the Tables tab.',
	);
});

test('the run refuses such a project with the message of the Problems view', () => {
	const result = buildPlan('/work', project({ path: 'notes.td', records: '1' }, { path: 'orders.td', records: '1' }), {
		tables: Object.entries(FILES).map(([relativePath, item]) => ({ relativePath, table: item })),
		generators,
		lookups: [],
		fileGenerators: [],
		chains: [],
	});
	assert.ok('errors' in result);
	assert.deepEqual(
		result.errors.map((message) => message.slice(0, message.indexOf(' for a'))),
		['Table "shop.notes" needs table "shop.customers"', 'Table "shop.orders" needs table "shop.customers"'],
	);
});

test('the foreign key that decides the records is the first one to another table, as in the editor', () => {
	const result = buildPlan('/work', project({ path: 'customers.td', records: '10' }, { path: 'notes.td', records: '1..2' }, { path: 'orders.td', records: '1' }), {
		tables: Object.entries(FILES).map(([relativePath, item]) => ({ relativePath, table: item })),
		generators,
		lookups: [],
		fileGenerators: [],
		chains: [],
	});
	assert.ok('plan' in result);
	const notes = result.plan.tables.find((item) => item.label === 'shop.notes');
	assert.deepEqual(notes?.driving_fk, { table: 'shop.customers', column: 'id' });
	assert.equal(notes?.driving_fk_column, 'customer');
});

test('the Problems view puts it on the line of the table that needs it', () => {
	const text = serializeProject(project({ path: 'orders.td', records: '1..3' }));
	const items: WorkspaceItems = buildWorkspaceItems([
		{ relativePath: 'shop.tdproject', text },
		{ relativePath: 'customers.td', text: null },
	]);
	// The tables themselves, as parsed models: the project check only reads them.
	items.tables = sources().map((source) => ({ ...source, text: '', error: null }));
	const findings = validateWorkspace(items);
	const [finding] = findings.get(items.projects[0]) ?? [];
	assert.equal(finding?.code, 'required-table-missing');
	assert.equal(finding.warning, false);
	assert.equal(finding.line + 1, text.split('\n').findIndex((line) => line === 'path = "orders.td"') + 1);
});

// --- the Tables tab -----------------------------------------------------------------------------------

function tableNodes(nodes: ProjectPickerNode[]): ProjectPickerTableNode[] {
	return nodes.flatMap((node) => (node.kind === 'table' ? [node] : tableNodes(node.children)));
}

function pickerState(selected: Project): Record<string, string> {
	const items = sources().map((source) => ({ ...source, text: '', error: null }));
	return Object.fromEntries(
		tableNodes(buildPickerTree(selected, items, generators)).map((node) => [node.label, `${node.checked ? 'checked' : 'unchecked'}${node.locked ? ', locked' : ''}`]),
	);
}

test('the Tables tab shows a needed table that the project does not list unchecked, so a click adds it', () => {
	assert.deepEqual(pickerState(project({ path: 'orders.td', records: '1..3' })), {
		'shop.customers': 'unchecked',
		'shop.employees': 'unchecked',
		'shop.notes': 'unchecked',
		'shop.orders': 'checked',
	});
	// Listed, it is locked as long as another listed table needs it.
	assert.deepEqual(pickerState(project({ path: 'customers.td', records: '10' }, { path: 'orders.td', records: '1..3' })), {
		'shop.customers': 'checked, locked',
		'shop.employees': 'unchecked',
		'shop.notes': 'unchecked',
		'shop.orders': 'checked',
	});
});
