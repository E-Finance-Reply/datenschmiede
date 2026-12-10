import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUILTIN_GENERATORS } from '../generator/builtins';
import { FileGenerator } from '../filegen/generator';
import { parseFileGeneratorText } from '../filegen/toml';
import { closureOf } from '../table/references';
import { SetDefinition, SetOperand, createEmptySet } from './model';
import { addSetEdges, setRequiredLabels } from './references';
import { SetIssue, validateSet } from './validation';

// The checks of a set operation, and what it needs of the workspace.

const TABLES = [
	{ label: 'shop.customers', columns: [{ name: 'customer_no', type: 'integer' }, { name: 'name', type: 'string' }] },
	{ label: 'shop.suppliers', columns: [{ name: 'supplier_no', type: 'integer' }, { name: 'company', type: 'string' }, { name: 'since', type: 'date' }] },
];

function operand(table: string, columns: string[], operation = 'union'): SetOperand {
	return { operation, table, columns };
}

function partners(overrides: Partial<SetDefinition> = {}): SetDefinition {
	return {
		...createEmptySet('partners'),
		columns: ['partner_no', 'name'],
		operands: [operand('shop.customers', ['customer_no', 'name'], ''), operand('shop.suppliers', ['supplier_no', 'company'])],
		...overrides,
	};
}

/** An issue as one line: `kind[operand,column](detail)`, with a `?` for a warning. */
function line(issue: SetIssue): string {
	const place = [issue.operandIndex, issue.columnIndex].map((index) => (index === undefined ? '-' : String(index))).join(',');
	return `${issue.kind}[${place}]${issue.detail === undefined ? '' : `(${issue.detail})`}${issue.warning ? '?' : ''}`;
}

const issuesOf = (set: SetDefinition) => validateSet(set, TABLES).map(line);

test('a complete set operation has no issues', () => {
	assert.deepEqual(issuesOf(partners()), []);
});

test('fewer than two tables and no result column are warnings: the file is being written', () => {
	assert.deepEqual(issuesOf(createEmptySet('x')), ['set-operands-missing[-,-]?', 'set-columns-missing[-,-]?']);
	assert.deepEqual(issuesOf(partners({ operands: [operand('shop.customers', ['customer_no', 'name'], '')] })), ['set-operands-missing[-,-]?']);
});

test('a result column needs a name, and one of its own', () => {
	assert.deepEqual(issuesOf(partners({ columns: ['partner_no', ' '] })), ['set-column-unnamed[-,1]']);
	assert.deepEqual(issuesOf(partners({ columns: ['name', ' name '] })), ['set-column-duplicate[-,1](name)']);
});

test('a table that is not chosen or not found is reported once, not per column', () => {
	assert.deepEqual(issuesOf(partners({ operands: [operand('shop.customers', ['customer_no', 'name'], ''), operand(' ', ['a', 'b'])] })), [
		'set-operand-table-missing[1,-]',
	]);
	assert.deepEqual(issuesOf(partners({ operands: [operand('shop.customers', ['customer_no', 'name'], ''), operand('shop.gone', ['a', 'b'])] })), [
		'set-operand-table-not-found[1,-](shop.gone)',
	]);
});

test('every table needs a column for every result column — one that it has', () => {
	assert.deepEqual(issuesOf(partners({ operands: [operand('shop.customers', ['customer_no', 'name'], ''), operand('shop.suppliers', ['supplier_no'])] })), [
		'set-operand-column-missing[1,1](shop.suppliers)',
	]);
	assert.deepEqual(issuesOf(partners({ operands: [operand('shop.customers', ['customer_no', 'title'], ''), operand('shop.suppliers', ['supplier_no', 'company'])] })), [
		'set-operand-column-not-found[0,1](title)',
	]);
});

test('an operation nobody knows is an error — but not at the first table, which has none', () => {
	assert.deepEqual(issuesOf(partners({ operands: [operand('shop.customers', ['customer_no', 'name'], 'join'), operand('shop.suppliers', ['supplier_no', 'company'], 'join')] })), [
		'set-operand-operation-invalid[1,-](join)',
	]);
	assert.deepEqual(issuesOf(partners({ operands: [operand('shop.customers', ['customer_no', 'name'], ''), operand('shop.suppliers', ['supplier_no', 'company'], 'EXCEPT')] })), []);
});

test('a column of another data type than the first table supplies is a warning that names both', () => {
	const issues = validateSet(partners({ operands: [operand('shop.customers', ['customer_no', 'name'], ''), operand('shop.suppliers', ['supplier_no', 'since'])] }), TABLES);
	assert.deepEqual(issues.map(line), ['set-operand-type-mismatch[1,1](since)?']);
	assert.deepEqual(issues[0].types, ['date', 'string']);
});

test('a type is not compared where the first table supplies none', () => {
	// The first table's column is not found: that is the one thing to report.
	assert.deepEqual(issuesOf(partners({ operands: [operand('shop.customers', ['customer_no', 'gone'], ''), operand('shop.suppliers', ['supplier_no', 'since'])] })), [
		'set-operand-column-not-found[0,1](gone)',
	]);
});

// --- what a set operation needs ---

const REPORT = new FileGenerator(
	parseFileGeneratorText(
		[
			'name = "report"',
			'extension = "txt"',
			'',
			'[[parameters]]',
			'name = "totals"',
			'type = "table"',
			'',
		].join('\n'),
	),
);

test('a set operation needs the tables it combines, and the ones its file generator reads', () => {
	const set = partners();
	assert.deepEqual(setRequiredLabels(set), ['shop.customers', 'shop.suppliers']);

	set.output.format = 'custom:report';
	set.output.params = { totals: 'shop.totals' };
	assert.deepEqual(setRequiredLabels(set, [...BUILTIN_GENERATORS, REPORT]), ['shop.customers', 'shop.suppliers', 'shop.totals']);
	// Without the generator nobody can tell that the value names a table.
	assert.deepEqual(setRequiredLabels(set, BUILTIN_GENERATORS), ['shop.customers', 'shop.suppliers']);
});

test('the edges of a set operation lead from its file to the files of its tables', () => {
	const tables = [
		{ relativePath: 'tables/customers.td', label: 'shop.customers', table: {} },
		{ relativePath: 'tables/suppliers.td', label: 'shop.suppliers', table: {} },
		// A second file of the same name: the first one is the one a name means.
		{ relativePath: 'tables/suppliers_copy.td', label: 'shop.suppliers', table: {} },
		{ relativePath: 'tables/broken.td', label: 'tables/broken.td', table: null },
	];
	const sets = [
		{ relativePath: 'sets/partners.tdset', set: partners() },
		{ relativePath: 'sets/broken.tdset', set: null },
		{ relativePath: 'sets/nothing.tdset', set: partners({ operands: [operand('shop.gone', [], '')] }) },
	];
	const edges = addSetEdges(new Map([['tables/suppliers.td', ['tables/customers.td']]]), sets, tables);
	assert.deepEqual(Object.fromEntries(edges), {
		'tables/suppliers.td': ['tables/customers.td'],
		'sets/partners.tdset': ['tables/customers.td', 'tables/suppliers.td'],
	});
	// One closure for tables and set operations alike.
	assert.deepEqual([...closureOf(new Set(['sets/partners.tdset']), edges)].sort(), ['tables/customers.td', 'tables/suppliers.td']);
});
