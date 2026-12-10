import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	SetDefinition,
	createEmptySet,
	fromSetForm,
	logicalSetName,
	operandTableLabels,
	resultColumnTypes,
	setAsTable,
	setOperationOf,
	toSetForm,
} from './model';
import { findOperandLineInfo, parseSetText, serializeSet } from './toml';

// A set operation as a file: what the editor writes it reads back unchanged,
// and what a hand-written file says is kept or brought into the one form.

/** Customers and suppliers as one list of partners, without the ones that are blocked. */
function partners(): SetDefinition {
	return {
		...createEmptySet('partners'),
		schema: 'shop.export',
		description: 'Everyone the shop deals with.',
		columns: ['partner_no', 'name'],
		operands: [
			{ operation: '', table: 'shop.customers', columns: ['customer_no', 'name'] },
			{ operation: 'union', table: 'shop.suppliers', columns: ['supplier_no', 'company'] },
			{ operation: 'minus', table: 'shop.blocked', columns: ['partner_no', 'name'] },
		],
	};
}

const TABLES = [
	{ label: 'shop.customers', columns: [{ name: 'customer_no', type: 'integer' }, { name: 'name', type: 'string' }] },
	{ label: 'shop.suppliers', columns: [{ name: 'supplier_no', type: 'string' }, { name: 'company', type: 'string' }] },
];

test('a set operation survives serialize and parse unchanged', () => {
	const set = partners();
	const text = serializeSet(set);
	assert.deepEqual(parseSetText(text), set);
	assert.equal(serializeSet(parseSetText(text)), text);
});

test('the file names the tables in order, each with its operation and its columns', () => {
	const text = serializeSet(partners());
	assert.ok(text.startsWith('# Datenschmiede Mengenoperation\nschema = "shop.export"\nname = "partners"\n'));
	assert.ok(
		text.endsWith(
			[
				'[[columns]]',
				'name = "partner_no"',
				'',
				'[[columns]]',
				'name = "name"',
				'',
				'[[operands]]',
				'table = "shop.customers"',
				'columns = ["customer_no", "name"]',
				'',
				'[[operands]]',
				'operation = "union"',
				'table = "shop.suppliers"',
				'columns = ["supplier_no", "company"]',
				'',
				'[[operands]]',
				'operation = "minus"',
				'table = "shop.blocked"',
				'columns = ["partner_no", "name"]',
				'',
			].join('\n'),
		),
	);
	// The output settings come before the blocks: after them TOML would read them as part of the last one.
	assert.ok(text.indexOf('[output]') < text.indexOf('[[columns]]'));
});

test('an empty file is an empty set operation', () => {
	assert.deepEqual(parseSetText(''), createEmptySet());
	assert.deepEqual(parseSetText('  \n'), createEmptySet());
});

test('the first table has no operation, whatever a hand-written file says', () => {
	const set = parseSetText('name = "x"\n\n[[operands]]\noperation = "minus"\ntable = "a"\ncolumns = []\n');
	assert.equal(set.operands[0].operation, '');
	assert.ok(!serializeSet(set).includes('operation ='));
});

test('an operation is written under its one name; one nobody knows stays as written', () => {
	const set = partners();
	set.operands[1].operation = 'EXCEPT';
	set.operands[2].operation = 'Union All';
	const text = serializeSet(set);
	assert.ok(text.includes('operation = "minus"\ntable = "shop.suppliers"'));
	assert.ok(text.includes('operation = "union_all"\ntable = "shop.blocked"'));

	set.operands[1].operation = ' join ';
	assert.ok(serializeSet(set).includes('operation = "join"'));
});

test('a table without an operation is a union', () => {
	const set = parseSetText('name = "x"\n\n[[operands]]\ntable = "a"\ncolumns = []\n\n[[operands]]\ntable = "b"\ncolumns = []\n');
	assert.equal(set.operands[1].operation, '');
	assert.equal(setOperationOf(set.operands[1]), 'union');
	assert.ok(serializeSet(set).includes('operation = "union"\ntable = "b"'));
});

for (const [written, operation] of [
	['', 'union'],
	['union', 'union'],
	['UNION ALL', 'union_all'],
	['union-all', 'union_all'],
	['intersect', 'intersect'],
	['minus', 'minus'],
	['Except', 'minus'],
	['join', null],
] as const) {
	test(`the operation ${JSON.stringify(written)} is ${operation ?? 'none'}`, () => {
		assert.equal(setOperationOf({ operation: written }), operation);
	});
}

test('every table gets one entry per result column, no more and no fewer', () => {
	const set = partners();
	set.operands[1].columns = ['supplier_no'];
	set.operands[2].columns = ['partner_no', 'name', 'left over'];
	const text = serializeSet(set);
	assert.ok(text.includes('columns = ["supplier_no", ""]'));
	assert.ok(text.includes('columns = ["partner_no", "name"]\n'));
});

test('a column name with a quote or a backslash is read back as it was', () => {
	const set = partners();
	set.columns = ['a "quoted" name', 'back\\slash'];
	set.operands = [{ operation: '', table: 't', columns: ['say "hi"', 'c:\\x'] }];
	assert.deepEqual(parseSetText(serializeSet(set)), set);
});

test('the result columns of a hand-written file may be plain strings', () => {
	assert.deepEqual(parseSetText('name = "x"\ncolumns = ["a", "b"]\n').columns, ['a', 'b']);
});

test('the lines of the tables are found in the order of the file', () => {
	const text = serializeSet(partners());
	const lines = text.split('\n');
	const info = findOperandLineInfo(text);
	assert.equal(info.length, 3);
	assert.equal(lines[info[0].operandLine], '[[operands]]');
	assert.equal(info[0].operationLine, null);
	assert.equal(lines[info[0].tableLine as number], 'table = "shop.customers"');
	assert.equal(lines[info[1].operationLine as number], 'operation = "union"');
	assert.equal(lines[info[2].tableLine as number], 'table = "shop.blocked"');
	assert.equal(lines[info[2].columnsLine as number], 'columns = ["partner_no", "name"]');
});

test('a set operation is named like a table: schema and name', () => {
	assert.equal(logicalSetName(partners()), 'shop.export.partners');
	assert.equal(logicalSetName({ schema: '', name: ' partners ' }), 'partners');
	assert.equal(logicalSetName({ schema: 'shop', name: '' }), '');
});

test('the tables a set operation reads are listed once each, in order', () => {
	const set = partners();
	set.operands.push({ operation: 'union', table: ' shop.customers ', columns: [] }, { operation: 'union', table: '', columns: [] });
	assert.deepEqual(operandTableLabels(set), ['shop.customers', 'shop.suppliers', 'shop.blocked']);
});

test('a result column has the data type the first table gives it, and string where that cannot be told', () => {
	assert.deepEqual(resultColumnTypes(partners(), TABLES), ['integer', 'string']);
	assert.deepEqual(resultColumnTypes(partners(), []), ['string', 'string']);

	const unknownColumn = partners();
	unknownColumn.operands[0].columns = ['gone', ''];
	assert.deepEqual(resultColumnTypes(unknownColumn, TABLES), ['string', 'string']);
	assert.deepEqual(resultColumnTypes({ ...partners(), operands: [] }, TABLES), ['string', 'string']);
});

test('as a table a set operation has its result columns and shares its output settings', () => {
	const set = partners();
	const table = setAsTable(set, TABLES);
	assert.deepEqual(table.columns.map((column) => `${column.name}:${column.type}`), ['partner_no:integer', 'name:string']);
	assert.equal(table.schema, 'shop.export');
	assert.equal(table.drivingLookup, '');
	// The same object: what changes the output of the table changes the set operation's.
	assert.equal(table.output, set.output);
});

test('the form of the editor leads back to the set operation it was made from', () => {
	const set = partners();
	set.operands[1].columns = ['supplier_no'];
	const form = toSetForm(set, TABLES);
	// One entry per result column, so the form can edit them by position.
	assert.deepEqual(form.operands[1].columns, ['supplier_no', '']);
	assert.deepEqual(form.columns.map((column) => column.type), ['integer', 'string']);
	const back = fromSetForm(form);
	assert.deepEqual(back, { ...set, operands: [set.operands[0], { ...set.operands[1], columns: ['supplier_no', ''] }, set.operands[2]] });
});

test('a form with parts missing is read as empty there', () => {
	const set = fromSetForm({ name: 'x', columns: [{ name: 'a' }] as never, operands: [{ table: 't' }] as never });
	assert.equal(set.schema, '');
	assert.deepEqual(set.columns, ['a']);
	assert.deepEqual(set.operands, [{ operation: '', table: 't', columns: [''] }]);
	assert.equal(set.output.format, createEmptySet().output.format);
	assert.deepEqual(fromSetForm({}).operands, []);
});
