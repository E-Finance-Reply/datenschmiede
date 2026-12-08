import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyGeneratorFile } from '../generator/model';
import { serializeGenerator } from '../generator/toml';
import { createEmptyProject } from '../project/model';
import { serializeProject } from '../project/toml';
import { Column, Table, createEmptyTable } from '../table/model';
import { serializeTable } from '../table/toml';
import { PythonCheckResult, prepareCodeChecks } from './codeChecks';
import { Finding, WorkspaceFindings } from './findings';
import { WorkspaceItems, buildWorkspaceItems } from './items';
import { readWorkspace } from './source';
import { validateWorkspace } from './validate';

// The validation of a whole workspace, as the Problems view and `validate` of
// the command line report it.

function column(name: string, overrides: Partial<Column> = {}): Column {
	return { name, type: 'string', pk: false, fk: false, fkTable: '', fkColumn: '', description: '', hidden: false, unique: false, nullPercent: '', generator: { id: 'default', params: {} }, ...overrides };
}

function tableText(name: string, columns: Column[]): string {
	const table: Table = { ...createEmptyTable(name), schema: 'shop', columns };
	return serializeTable(table);
}

function workspace(files: Record<string, string | null>): WorkspaceItems {
	return buildWorkspaceItems(Object.entries(files).map(([relativePath, text]) => ({ relativePath, text })));
}

/** Findings by file, each as `line: code` (lines counted from 1, as an editor shows them). */
function report(items: WorkspaceItems, findings: WorkspaceFindings = validateWorkspace(items)): Record<string, string[]> {
	const result: Record<string, string[]> = {};
	for (const [item, list] of findings) {
		if (list.length > 0) {
			result[item.relativePath] = list.map((finding) => `${finding.line + 1}: ${finding.code}`);
		}
	}
	return result;
}

function findingsOf(items: WorkspaceItems, path: string, findings: WorkspaceFindings = validateWorkspace(items)): Finding[] {
	const entry = [...findings].find(([item]) => item.relativePath === path);
	assert.ok(entry, `${path} was not checked`);
	return entry[1];
}

const lineOf = (text: string, needle: string): number => text.split('\n').findIndex((line) => line.includes(needle)) + 1;

const CUSTOMERS = tableText('customers', [column('id', { pk: true })]);

test('the samples have no findings', async () => {
	const items = await readWorkspace('samples');
	assert.ok(items.tables.length > 10 && items.projects.length === 2);
	assert.deepEqual(report(items), {});
});

test('every file is checked, also one without findings', () => {
	const items = workspace({ 'customers.td': CUSTOMERS, 'lists/status.lkp': '"value";"weight"\n"open";"1"\n' });
	const findings = validateWorkspace(items);
	assert.equal(findings.size, 2);
	assert.deepEqual(report(items, findings), {});
});

test('a foreign key to a table that does not exist is reported on the line of its column', () => {
	const orders = tableText('orders', [
		column('id', { pk: true }),
		column('customer', { fk: true, fkTable: 'shop.clients', fkColumn: 'id', generator: { id: 'foreign-key', params: {} } }),
	]);
	const items = workspace({ 'customers.td': CUSTOMERS, 'orders.td': orders });
	const [finding] = findingsOf(items, 'orders.td');
	assert.equal(finding.code, 'fk-table-not-found');
	assert.equal(finding.warning, false);
	assert.equal(finding.line + 1, lineOf(orders, 'name = "customer"'));
	assert.equal(finding.column, 0);
	assert.equal(finding.endColumn, 'name = "customer"'.length);
	assert.match(finding.message, /"customer" references table "shop\.clients"/);
});

test('broken TOML is reported where it breaks, and nothing else about that file', () => {
	const items = workspace({ 'broken.td': 'name = "x"\nschema = \n' });
	const [finding, ...rest] = findingsOf(items, 'broken.td');
	assert.equal(finding.code, 'parse-error');
	assert.equal(finding.line, 1);
	assert.ok(finding.column > 0);
	assert.deepEqual(rest, []);
});

test('a file that could not be read has no findings: there is no place to name', () => {
	assert.deepEqual(report(workspace({ 'gone.td': null })), {});
});

test('a table defined twice is an error in both files, each naming the other', () => {
	const items = workspace({ 'a/customers.td': CUSTOMERS, 'b/customers.td': CUSTOMERS });
	assert.deepEqual(report(items), { 'a/customers.td': [`${lineOf(CUSTOMERS, 'name = "customers"')}: duplicate-table`], 'b/customers.td': [`${lineOf(CUSTOMERS, 'name = "customers"')}: duplicate-table`] });
	assert.match(findingsOf(items, 'a/customers.td')[0].message, /also defined in b\/customers\.td/);
});

test('a list name used twice is a warning, a list that does not parse is no rival', () => {
	const list = '# name: status\n"value";"weight"\n"open";"1"\n';
	const items = workspace({ 'a.lkp': list, 'b.lkp': list, 'c.lkp': '# name: status\n"value";"weight"\n"open;"1"\n' });
	const result = report(items);
	assert.deepEqual(result['a.lkp'], ['1: duplicate-lookup']);
	assert.deepEqual(result['b.lkp'], ['1: duplicate-lookup']);
	assert.deepEqual(result['c.lkp'], ['3: parse-error']);
	assert.ok(findingsOf(items, 'a.lkp')[0].warning);
	assert.doesNotMatch(findingsOf(items, 'a.lkp')[0].message, /c\.lkp/);
});

test('a row of a list without a usable weight is reported on its line', () => {
	const items = workspace({ 'status.lkp': '"value";"weight"\n"open";"1"\n"closed";""\n"lost";"many"\n' });
	assert.deepEqual(report(items), { 'status.lkp': ['3: missing-weight', '4: invalid-weight'] });
});

test('a project reports its settings on their lines and a missing table on its path', () => {
	const project = serializeProject({
		...createEmptyProject('Shop'),
		seed: 'abc',
		tables: [{ path: 'customers.td', records: '100' }, { path: 'gone.td', records: '5' }, { path: 'orders.td', records: '' }],
	});
	const orders = tableText('orders', [column('id', { pk: true })]);
	const items = workspace({ 'customers.td': CUSTOMERS, 'orders.td': orders, 'shop.tdproject': project });
	assert.deepEqual(report(items), {
		'shop.tdproject': [`${lineOf(project, 'seed = ')}: invalid-seed`, `${lineOf(project, 'path = "gone.td"')}: table-missing`, `${lineOf(project, 'path = "orders.td"')}: missing-records`],
	});
});

test('tables that refer to each other in a circle are warned about in both', () => {
	const fk = (table: string) => column('other', { fk: true, fkTable: table, fkColumn: 'id', generator: { id: 'foreign-key', params: {} } });
	const items = workspace({
		'a.td': tableText('a', [column('id', { pk: true }), fk('shop.b')]),
		'b.td': tableText('b', [column('id', { pk: true }), fk('shop.a')]),
	});
	assert.deepEqual(report(items), { 'a.td': ['1: cycle-tables'], 'b.td': ['1: cycle-tables'] });
});

test('a generator without a name and without code is reported', () => {
	const generator = serializeGenerator({ ...createEmptyGeneratorFile(''), code: { ...createEmptyGeneratorFile('').code, generate: '' } });
	const items = workspace({ 'empty.tdgen': generator });
	assert.deepEqual(
		findingsOf(items, 'empty.tdgen').map((finding) => [finding.code, finding.warning]),
		[['gen-file-missing-name', false], ['gen-file-empty-generate', true]],
	);
});

// --- the checks that need Python: what is asked, and where an answer belongs -------------------

test('a workspace without code asks Python nothing', () => {
	assert.equal(prepareCodeChecks(workspace({ 'customers.td': CUSTOMERS })), null);
});

test('the answers of the Python check land in the file and on the line they are about', () => {
	const file = createEmptyGeneratorFile('checked');
	const generator = serializeGenerator({ ...file, code: { ...file.code, generate: 'return 1\nreturn (', validate: 'return ["too long"]' } });
	const users = tableText('users', [column('id', { pk: true }), column('code', { generator: { id: 'custom:checked', params: { length: '99' } } })]);
	const items = workspace({ 'checked.tdgen': generator, 'users.td': users, 'customers.td': CUSTOMERS });

	const request = prepareCodeChecks(items);
	assert.ok(request);
	const payload = JSON.parse(request.payloadJson) as { defs: { id: number; generate: string }[]; checks: { id: number; def_id: number; params: Record<string, string> }[] };
	assert.equal(payload.defs.length, 1);
	assert.equal(payload.defs[0].generate, 'return 1\nreturn (');
	// Only the column that uses a generator with a validate cell is checked.
	assert.deepEqual(payload.checks, [{ id: 0, def_id: 0, params: { length: '99' } }]);

	const answer: PythonCheckResult = {
		syntax: [{ id: 0, cell: 'generate', line: 2, message: "'(' was never closed" }],
		validations: [{ id: 0, messages: ['too long'] }],
		filegenSyntax: [],
	};
	const findings = validateWorkspace(items);
	request.apply(answer, findings);

	const syntax = findingsOf(items, 'checked.tdgen', findings).find((finding) => finding.code === 'gen-file-python-syntax');
	assert.ok(syntax?.warning);
	// The body starts on the line below the key: its second line is two lines down.
	assert.equal(syntax.line + 1, lineOf(generator, 'generate = ') + 2);
	assert.equal(syntax.message, 'Python syntax error in "generate": \'(\' was never closed');

	const [validation] = findingsOf(items, 'users.td', findings);
	assert.equal(validation.code, 'gen-custom-validate');
	assert.equal(validation.line + 1, lineOf(users, 'name = "code"'));
	assert.equal(validation.message, 'Column "code": too long');
});

test('a circle is none once one of the two foreign keys is filled in afterwards', () => {
	const fk = (table: string, fkDeferred = false) => column('other', { fk: true, fkTable: table, fkColumn: 'id', fkDeferred, generator: { id: 'foreign-key', params: {} } });
	const items = workspace({
		'a.td': tableText('a', [column('id', { pk: true }), fk('shop.b', true)]),
		'b.td': tableText('b', [column('id', { pk: true }), fk('shop.a')]),
	});
	assert.deepEqual(report(items), {});
});

test('the circle says how to resolve it', () => {
	const fk = (table: string) => column('other', { fk: true, fkTable: table, fkColumn: 'id', generator: { id: 'foreign-key', params: {} } });
	const items = workspace({
		'a.td': tableText('a', [column('id', { pk: true }), fk('shop.b')]),
		'b.td': tableText('b', [column('id', { pk: true }), fk('shop.a')]),
	});
	assert.match(findingsOf(items, 'a.td')[0].message, /Circular reference between tables \(shop\.a → shop\.b → shop\.a\).*mark one of the two foreign keys as "Fill in afterwards"/);
});

test('the problems of a chain sit on the line of the chain or of the step', () => {
	const orders = tableText('orders', [column('id', { pk: true }), column('customer', { fk: true, fkTable: 'shop.customers', fkColumn: 'id', generator: { id: 'foreign-key', params: {} } })]);
	const project = serializeProject({
		...createEmptyProject('Shop'),
		tables: [{ path: 'customers.td', records: '10' }, { path: 'orders.td', records: '1..2' }],
		chains: [
			{ name: 'Fine', records: '5', steps: [{ table: 'shop.customers', conditions: [] }, { table: 'shop.orders', link: { table: 'shop.orders', column: 'customer' }, conditions: [] }] },
			{ name: 'Broken', records: 'x', steps: [{ table: 'shop.customers', conditions: [{ column: 'nix', operator: '=', value: '1' }] }, { table: 'shop.orders', conditions: [] }] },
		],
	});
	const items = workspace({ 'customers.td': CUSTOMERS, 'orders.td': orders, 'shop.tdproject': project });
	const lines = project.split('\n');
	const brokenLine = lines.findIndex((line, index) => line === '[[chains]]' && lines[index + 1] === 'name = "Broken"') + 1;
	const stepLines = lines.map((line, index) => (line === '[[chains.steps]]' && index + 1 > brokenLine ? index + 1 : 0)).filter((line) => line > 0);
	assert.deepEqual(report(items), {
		'shop.tdproject': [`${brokenLine}: chain-records-invalid`, `${stepLines[0]}: chain-condition-column-not-found`, `${stepLines[1]}: chain-link-missing`],
	});
	assert.equal(
		findingsOf(items, 'shop.tdproject')[1].message,
		'Chain "Broken", step 1: a condition looks at column "nix", which table "shop.customers" does not have. It may have been renamed or removed.',
	);
});
