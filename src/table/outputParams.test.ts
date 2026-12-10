import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Column, Table, createEmptyTable } from './model';
import { computeRequiredClosure } from './references';
import { findOutputParamLine, parseTableText, serializeTable } from './toml';
import { createEmptyFileGeneratorFile } from '../filegen/model';
import { serializeFileGenerator } from '../filegen/toml';
import { GeneratorParameter } from '../generator/types';
import { toPlanFileGenerators, toPlanOutput } from '../project/plan';
import { RefWorkspace, planRename } from '../refs/rename';
import { findUsages } from '../refs/usages';
import { WorkspaceItems, buildWorkspaceItems, toFileGeneratorOptions, toGeneratorList } from '../workspace/items';
import { validateWorkspace } from '../workspace/validate';

// The values a table sets for the parameters of its file generator
// (`[output.params]`): written to the file, checked, followed by a rename and
// handed to the run — like the parameters of a column generator.

function column(name: string, overrides: Partial<Column> = {}): Column {
	return { name, type: 'string', pk: false, fk: false, fkTable: '', fkColumn: '', description: '', hidden: false, unique: false, nullPercent: '', generator: { id: 'default', params: {} }, ...overrides };
}

/** A table of schema `shop` written by the file generator `report`, with the given values. */
function reportTable(params: Record<string, string>, columns: Column[] = [column('id'), column('secret', { hidden: true })]): Table {
	const table: Table = { ...createEmptyTable('export'), schema: 'shop', columns };
	table.output.format = 'custom:report';
	table.output.params = params;
	return table;
}

const PARAMETERS: GeneratorParameter[] = [
	{ name: 'title', type: 'string', description: '', required: true },
	{ name: 'first', type: 'integer', description: '', atMost: 'last' },
	{ name: 'last', type: 'integer', description: '' },
	{ name: 'source', type: 'table', description: '' },
	{ name: 'source_column', type: 'column', description: '' },
	{ name: 'list', type: 'lookup', description: '' },
	{ name: 'list_column', type: 'column', description: '' },
	{ name: 'key', type: 'own_column', description: '' },
];

const REPORT = serializeFileGenerator({ ...createEmptyFileGeneratorFile('report'), parameters: PARAMETERS });
const CUSTOMERS = serializeTable({ ...createEmptyTable('customers'), schema: 'shop', columns: [column('id'), column('name')] });
const COUNTRIES = 'code;currency;weight\nDE;EUR;1\n';

/** A workspace of the file generator, a table to refer to, a lookup list and the table written by the generator. */
function workspace(params: Record<string, string>): { items: WorkspaceItems; text: string } {
	const text = serializeTable(reportTable(params));
	const items = buildWorkspaceItems(
		Object.entries({ 'report.filegen': REPORT, 'customers.td': CUSTOMERS, 'countries.lkp': COUNTRIES, 'export.td': text }).map(([relativePath, content]) => ({
			relativePath,
			text: content,
		})),
	);
	return { items, text };
}

const COMPLETE = { title: 'Monthly', first: '1', last: '9', source: 'shop.customers', source_column: 'name', list: 'countries', list_column: 'code', key: 'id' };

test('the values are written as a block of their own at the end of the output part, and read back', () => {
	const text = serializeTable(reportTable({ title: 'Monthly "A"', first: '1', empty: ' ' }));
	const lines = text.split('\n');
	const start = lines.indexOf('[output.params]');
	assert.deepEqual(lines.slice(start, start + 4), ['[output.params]', 'title = "Monthly \\"A\\""', 'first = "1"', '']);
	assert.ok(start > lines.indexOf('[output.csv]') && start < lines.indexOf('[[columns]]'));
	assert.deepEqual(parseTableText(text).output.params, { title: 'Monthly "A"', first: '1' });
});

test('a table without values is written as before', () => {
	assert.ok(!serializeTable(reportTable({})).includes('[output.params]'));
	assert.deepEqual(parseTableText(serializeTable(reportTable({}))).output.params, {});
});

test('values written by hand as numbers or with a quoted key are read as text', () => {
	const text = serializeTable(reportTable({ title: 'x' })).replace('title = "x"', 'first = 5\n"last page" = true');
	assert.deepEqual(parseTableText(text).output.params, { first: '5', 'last page': 'true' });
	assert.equal(findOutputParamLine(text, 'last page'), text.split('\n').indexOf('"last page" = true'));
	assert.equal(findOutputParamLine(text, 'title'), null);
});

/** The findings of the table written by the file generator, each as `line: code message`. */
function findings(params: Record<string, string>): string[] {
	const { items, text } = workspace(params);
	const entry = [...validateWorkspace(items)].find(([item]) => item.relativePath === 'export.td');
	assert.ok(entry);
	return entry[1].map((finding) => `${text.split('\n')[finding.line]} -> ${finding.code}`);
}

test('complete values have nothing to report', () => {
	assert.deepEqual(findings(COMPLETE), []);
});

const FINDINGS: [name: string, params: Record<string, string>, expected: string[]][] = [
	['a mandatory parameter without a value sits on the output block', { ...COMPLETE, title: '' }, ['[output] -> gen-param-missing']],
	['a number that is none sits on its line', { ...COMPLETE, first: 'one' }, ['first = "one" -> gen-param-invalid']],
	['a first value above the last one', { ...COMPLETE, first: '10' }, ['first = "10" -> gen-param-invalid']],
	['a table that does not exist', { ...COMPLETE, source: 'shop.gone' }, ['source = "shop.gone" -> gen-table-not-found']],
	['a column the table does not have', { ...COMPLETE, source_column: 'gone' }, ['source_column = "gone" -> gen-column-not-found']],
	['a lookup list that does not exist', { ...COMPLETE, list: 'gone' }, ['list = "gone" -> gen-lookup-not-found']],
	['a column the list does not have', { ...COMPLETE, list_column: 'gone' }, ['list_column = "gone" -> gen-lookup-column-not-found']],
	['a column of the own table that does not exist', { ...COMPLETE, key: 'gone' }, ['key = "gone" -> gen-own-column-not-found']],
	['a hidden column, which never reaches the file', { ...COMPLETE, key: 'secret' }, ['key = "secret" -> gen-own-column-not-found']],
	['braces in a text, which name no column here', { ...COMPLETE, title: 'Report {gone}' }, []],
];

for (const [name, params, expected] of FINDINGS) {
	test(`${name}: ${JSON.stringify(expected)}`, () => {
		assert.deepEqual(findings(params), expected);
	});
}

test('the message names the parameter of the file generator', () => {
	const { items } = workspace({ ...COMPLETE, source: 'shop.gone' });
	const entry = [...validateWorkspace(items)].find(([item]) => item.relativePath === 'export.td');
	assert.match(entry?.[1][0].message ?? '', /^File generator parameter "source" references table "shop\.gone"/);
});

test('a generator file whose at_most names no parameter is told so on that parameter', () => {
	const text = serializeFileGenerator({ ...createEmptyFileGeneratorFile('report'), parameters: [{ name: 'first', type: 'integer', description: '', atMost: 'end' }] });
	const items = buildWorkspaceItems([{ relativePath: 'report.filegen', text }]);
	const [finding] = [...validateWorkspace(items)][0][1];
	assert.equal(finding.code, 'gen-file-param-at-most');
	assert.equal(text.split('\n')[finding.line], 'name = "first"');
});

test('a table named by a parameter belongs to the run, without deciding its order', () => {
	const { items } = workspace(COMPLETE);
	const generators = toGeneratorList(items.generators, items.fileGenerators);
	assert.deepEqual([...computeRequiredClosure(new Set(['export.td']), items.tables, generators)], ['customers.td']);
	// Without the file generators nobody knows what the values mean.
	assert.deepEqual([...computeRequiredClosure(new Set(['export.td']), items.tables, toGeneratorList(items.generators))], []);
});

test('the plan hands over the values that are set and the tables they name', () => {
	const { items } = workspace({ ...COMPLETE, last: '', stale: 'kept' });
	const generators = toGeneratorList(items.generators, items.fileGenerators);
	const output = toPlanOutput(reportTable({ ...COMPLETE, last: '', stale: 'kept' }), 'shop.export', generators);
	assert.deepEqual(output.params, { ...Object.fromEntries(Object.entries(COMPLETE).filter(([name]) => name !== 'last')), stale: 'kept' });
	assert.deepEqual(output.table_refs, ['shop.customers']);
	// A table that names itself waits for nobody.
	assert.deepEqual(toPlanOutput(reportTable({ ...COMPLETE, source: 'shop.export' }), 'shop.export', generators).table_refs, []);
	// Another file type has no file generator to ask.
	const csv = reportTable(COMPLETE);
	csv.output.format = 'csv';
	assert.deepEqual([toPlanOutput(csv, 'shop.export', generators).params, toPlanOutput(csv, 'shop.export', generators).table_refs], [{}, []]);
	assert.deepEqual(toPlanFileGenerators(items.fileGenerators)[0].parameters.slice(0, 2), [
		{ name: 'title', type: 'string' },
		{ name: 'first', type: 'integer' },
	]);
});

test('the table editor is handed the parameters with the file generator', () => {
	const { items } = workspace(COMPLETE);
	const [option] = toFileGeneratorOptions(items.fileGenerators);
	assert.deepEqual(option.parameters, PARAMETERS);
	assert.deepEqual(option.orderedPairs, [['first', 'last']]);
});

function refWorkspace(params: Record<string, string>): RefWorkspace {
	const { items, text } = workspace(params);
	return {
		tables: [
			{ path: 'customers.td', text: CUSTOMERS },
			{ path: 'export.td', text },
		],
		sets: [],
		lookups: [{ path: 'countries.lkp', text: COUNTRIES }],
		generators: [],
		fileGenerators: [{ path: 'report.filegen', text: REPORT }],
		generatorList: toGeneratorList(items.generators, items.fileGenerators),
	};
}

/** The values of the table after a rename. */
function renamed(rename: Parameters<typeof planRename>[1]): Record<string, string> {
	const plan = planRename(refWorkspace(COMPLETE), rename, true);
	assert.deepEqual(plan.skipped, []);
	const edit = plan.edits.find((item) => item.path === 'export.td');
	assert.ok(edit, 'the table is rewritten');
	return parseTableText(edit.newText).output.params;
}

test('a rename follows a name into the values of the file generator', () => {
	assert.equal(renamed({ kind: 'table', from: 'shop.customers', schema: 'crm', name: 'clients' }).source, 'crm.clients');
	assert.equal(renamed({ kind: 'column', table: 'shop.customers', from: 'name', to: 'full_name' }).source_column, 'full_name');
	assert.equal(renamed({ kind: 'lookup', from: 'countries', to: 'lands' }).list, 'lands');
	assert.equal(renamed({ kind: 'lookupColumn', lookup: 'countries', from: 'code', to: 'iso' }).list_column, 'iso');
	assert.equal(renamed({ kind: 'column', table: 'shop.export', from: 'id', to: 'number' }).key, 'number');
});

test('a rename of the file generator keeps the values', () => {
	const plan = planRename(refWorkspace(COMPLETE), { kind: 'fileGenerator', from: 'report', to: 'summary' }, true);
	const output = parseTableText(plan.edits.find((item) => item.path === 'export.td')?.newText ?? '').output;
	assert.equal(output.format, 'custom:summary');
	assert.deepEqual(output.params, COMPLETE);
});

test('the usages of a table name the parameter of the file generator, on its line', () => {
	const workspaceFiles = refWorkspace(COMPLETE);
	const text = workspaceFiles.tables[1].text;
	const usages = findUsages(workspaceFiles, { kind: 'table', label: 'shop.customers' }).filter((usage) => usage.path === 'export.td');
	assert.deepEqual(
		usages.map((usage) => [usage.field, usage.detail, text.split('\n')[usage.line]]),
		[['output_param', 'source', 'source = "shop.customers"']],
	);
});
