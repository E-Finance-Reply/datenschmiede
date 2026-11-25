import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLookupText } from '../lookup/csv';
import { parseProjectText } from '../project/toml';
import { parseTableText } from '../table/toml';
import { DraftLookup, ImportDraft } from './model';
import { ExistingWorkspace, baseFolderSegments, planImport, safeFileName } from './plan';
import { EMPTY_WORKSPACE, draftColumn, draftTable, importOptions, planIssues } from './testing';

function shop(): ImportDraft {
	return {
		source: 'ddl',
		dialect: 'postgres',
		tables: [
			draftTable('shop', 'customers', [
				draftColumn('customer_id', { type: 'integer', pk: true, nullable: false, generator: { id: 'sequence', params: { start: '1', step: '1' } } }),
				draftColumn('email', { type: 'email', unique: true, nullable: false }),
				draftColumn('note', { type: 'text', nullable: true }),
			]),
			draftTable('shop', 'orders', [
				draftColumn('order_id', { type: 'integer', pk: true, nullable: false }),
				draftColumn('customer_id', { type: 'integer', fk: { table: 'shop.customers', column: 'customer_id', enabled: true }, nullable: true }),
				draftColumn('placed_at', { type: 'datetime', nullable: true }),
			]),
		],
		lookups: [],
		warnings: [],
	};
}

const codes = (messages: { code: string }[]) => messages.map((message) => message.code);

const NAME_CASES: [name: string, expected: string][] = [
	['kunden', 'kunden'],
	[' kunden ', 'kunden'],
	['a/b\\c:d', 'a_b_c_d'],
	['wer?*', 'wer__'],
	['ende.', 'ende'],
	['..', 'unnamed'],
	['', 'unnamed'],
	['con', 'con_'],
	['LPT1', 'LPT1_'],
	['.verborgen', '.verborgen'],
	['Größe €', 'Größe €'],
];

for (const [name, expected] of NAME_CASES) {
	test(`safeFileName(${JSON.stringify(name)}) is ${JSON.stringify(expected)}`, () => {
		assert.equal(safeFileName(name), expected);
	});
}

const BASE_CASES: [folder: string, expected: string[] | null][] = [
	['', []],
	['.', []],
	['data', ['data']],
	['data/import', ['data', 'import']],
	['data\\import\\', ['data', 'import']],
	['./data', ['data']],
	['..', null],
	['data/../..', null],
	['/etc', null],
	['C:\\temp', null],
	['\\\\server\\share', null],
	['da:ta', null],
];

for (const [folder, expected] of BASE_CASES) {
	test(`base folder ${JSON.stringify(folder)} is ${expected ? `[${expected.join(', ')}]` : 'refused'}`, () => {
		assert.deepEqual(baseFolderSegments(folder), expected);
	});
}

test('tables go into a folder per schema, and the files have nothing to complain about', () => {
	const plan = planImport(shop(), importOptions(), EMPTY_WORKSPACE);
	assert.deepEqual(plan.problems, []);
	assert.deepEqual(
		plan.files.map((file) => [file.kind, file.path, file.overwrite]),
		[
			['table', 'tables/shop/customers.td', false],
			['table', 'tables/shop/orders.td', false],
		],
	);
	assert.deepEqual(plan.tables.map((table) => table.path), ['tables/shop/customers.td', 'tables/shop/orders.td']);
	assert.deepEqual(planIssues(plan), []);
});

test('a dotted schema becomes nested folders below the base folder', () => {
	const draft = shop();
	draft.tables[0].schema = 'ag.core';
	draft.tables[1].columns[1].fk = { table: 'ag.core.customers', column: 'customer_id', enabled: true };
	const plan = planImport(draft, importOptions({ baseFolder: 'data/import' }), EMPTY_WORKSPACE);
	assert.deepEqual(plan.tables.map((table) => table.path), ['data/import/tables/ag/core/customers.td', 'data/import/tables/shop/orders.td']);
});

test('without schema folders everything lies in the base folder', () => {
	const plan = planImport(shop(), importOptions({ schemaFolders: false, baseFolder: 'x' }), EMPTY_WORKSPACE);
	assert.deepEqual(plan.tables.map((table) => table.path), ['x/customers.td', 'x/orders.td']);
});

test('a schema cannot lead out of the base folder', () => {
	const draft = shop();
	draft.tables[0].schema = '../../etc';
	draft.tables[0].name = '..\\passwd';
	const plan = planImport(draft, importOptions({ baseFolder: 'in' }), EMPTY_WORKSPACE);
	for (const file of plan.files) {
		assert.ok(file.path.startsWith('in/'), file.path);
		assert.ok(!file.path.split('/').includes('..'), file.path);
	}
});

test('a base folder outside the workspace is refused, and nothing is planned', () => {
	const plan = planImport(shop(), importOptions({ baseFolder: '../elsewhere' }), EMPTY_WORKSPACE);
	assert.deepEqual(codes(plan.problems), ['base-folder-invalid']);
	assert.deepEqual(plan.files, []);
});

test('the columns keep what the draft says about them', () => {
	const plan = planImport(shop(), importOptions({ nullablePercent: '5' }), EMPTY_WORKSPACE);
	const customers = parseTableText(plan.files[0].text);
	assert.deepEqual(
		customers.columns.map((column) => [column.name, column.type, column.pk, column.unique, column.nullPercent, column.generator?.id]),
		[
			// The only key column is unique as it is, and never empty.
			['customer_id', 'integer', true, false, '', 'sequence'],
			['email', 'email', false, true, '', 'default'],
			['note', 'text', false, false, '5', 'default'],
		],
	);
	const orders = parseTableText(plan.files[1].text);
	assert.deepEqual(
		orders.columns.map((column) => [column.name, column.fk, column.fkTable, column.fkColumn, column.nullPercent, column.generator?.id]),
		[
			['order_id', false, '', '', '', 'default'],
			// The foreign key the number of records hangs on cannot be empty either.
			['customer_id', true, 'shop.customers', 'customer_id', '', 'foreign-key'],
			['placed_at', false, '', '', '5', 'default'],
		],
	);
});

test('a script goes back to its database as a script unless another file type is chosen', () => {
	const asSource = planImport(shop(), importOptions({ fileType: 'source' }), EMPTY_WORKSPACE);
	const table = parseTableText(asSource.files[0].text);
	assert.equal(table.output.format, 'sql');
	assert.equal(table.output.sql.dialect, 'postgres');

	const asParquet = planImport(shop(), importOptions({ fileType: 'parquet' }), EMPTY_WORKSPACE);
	assert.equal(parseTableText(asParquet.files[0].text).output.format, 'parquet');

	const asSql = planImport(shop(), importOptions({ fileType: 'sql', sqlDialect: 'mysql' }), EMPTY_WORKSPACE);
	assert.equal(parseTableText(asSql.files[0].text).output.sql.dialect, 'mysql');
});

test('a column that is not ticked is not written, nor a table', () => {
	const draft = shop();
	draft.tables[0].columns[2].include = false;
	draft.tables[1].include = false;
	const plan = planImport(draft, importOptions(), EMPTY_WORKSPACE);
	assert.deepEqual(plan.files.map((file) => file.path), ['tables/shop/customers.td']);
	assert.deepEqual(parseTableText(plan.files[0].text).columns.map((column) => column.name), ['customer_id', 'email']);
	assert.equal(plan.tables[1].path, '');
});

test('a foreign key that is switched off leaves an ordinary column', () => {
	const draft = shop();
	draft.tables[1].columns[1].fk = { table: 'shop.customers', column: 'customer_id', enabled: false };
	const plan = planImport(draft, importOptions({ nullablePercent: '10' }), EMPTY_WORKSPACE);
	const column = parseTableText(plan.files[1].text).columns[1];
	assert.deepEqual([column.fk, column.fkTable, column.generator?.id, column.nullPercent], [false, '', 'default', '10']);
});

test('a foreign key to a table that is neither imported nor there is a warning, not a problem', () => {
	const draft = shop();
	draft.tables[0].include = false;
	const plan = planImport(draft, importOptions(), EMPTY_WORKSPACE);
	assert.deepEqual(plan.problems, []);
	assert.deepEqual(plan.warnings, [{ code: 'fk-target-missing', table: 1, detail: 'customer_id → shop.customers' }]);
});

const WORKSPACE: ExistingWorkspace = {
	tables: [
		{ label: 'shop.customers', path: 'defs/kunden.td', references: ['shop.regions'] },
		{ label: 'shop.regions', path: 'defs/regionen.td', references: [] },
		{ label: 'other.orders', path: 'tables/shop/orders.td', references: [] },
	],
	lookups: [{ name: 'countries', path: 'lookups/countries.lkp' }],
	projects: ['demo.tdproject'],
};

test('a table name that exists in the workspace blocks the import until the user decides', () => {
	const plan = planImport(shop(), importOptions(), WORKSPACE);
	assert.deepEqual(plan.problems, [{ code: 'table-exists', table: 0, detail: 'shop.customers' }]);
	assert.equal(plan.tables[0].existingPath, 'defs/kunden.td');
});

test('overwriting replaces the existing file where it lies', () => {
	const draft = shop();
	draft.tables[0].overwrite = true;
	const plan = planImport(draft, importOptions(), WORKSPACE);
	assert.deepEqual(plan.problems, []);
	assert.deepEqual(
		plan.files.map((file) => [file.path, file.overwrite]),
		[
			['defs/kunden.td', true],
			// The wanted path is taken by a file of another table: this one gets a number.
			['tables/shop/orders_2.td', false],
		],
	);
});

test('matching an existing table name ignores case', () => {
	const draft = shop();
	draft.tables[0].schema = 'SHOP';
	draft.tables[0].name = 'Customers';
	assert.deepEqual(codes(planImport(draft, importOptions(), WORKSPACE).problems), ['table-exists']);
});

test('two tables of one name, a table without a name, one without columns', () => {
	const draft = shop();
	draft.tables.push(draftTable('shop', 'orders', [draftColumn('x')]));
	draft.tables.push(draftTable('', ' ', [draftColumn('x')], { sourceName: 'raw.csv' }));
	draft.tables.push(draftTable('', 'leer', [draftColumn('x', { include: false })]));
	const plan = planImport(draft, importOptions(), EMPTY_WORKSPACE);
	assert.deepEqual(plan.problems, [
		{ code: 'table-twice', table: 2, detail: 'shop.orders' },
		{ code: 'table-without-name', table: 3, detail: 'raw.csv' },
		{ code: 'table-without-columns', table: 4, detail: 'leer' },
	]);
});

test('two columns of one name are a problem', () => {
	const draft = shop();
	draft.tables[0].columns[2].name = 'email';
	assert.deepEqual(planImport(draft, importOptions(), EMPTY_WORKSPACE).problems, [{ code: 'column-twice', table: 0, detail: 'shop.customers.email' }]);
});

test('with nothing ticked there is nothing to import', () => {
	const draft = shop();
	draft.tables.forEach((table) => (table.include = false));
	assert.deepEqual(codes(planImport(draft, importOptions(), EMPTY_WORKSPACE).problems), ['nothing-selected']);
});

function withList(include: boolean): ImportDraft {
	const draft = shop();
	draft.tables[1].columns.push(draftColumn('status', { lookupId: 'list-1-3', generator: { id: 'constant', params: { value: 'x' } } }));
	const lookup: DraftLookup = {
		id: 'list-1-3',
		include,
		name: 'orders_status',
		column: 'status',
		rows: [
			{ value: 'open', count: 30, include: true },
			{ value: 'paid', count: 60, include: true },
			{ value: 'secret', count: 10, include: false },
		],
		otherCount: 2,
		table: 1,
		columnIndex: 3,
	};
	draft.lookups.push(lookup);
	return draft;
}

test('a proposed list that was not accepted is not written, and the column keeps its own generator', () => {
	const plan = planImport(withList(false), importOptions(), EMPTY_WORKSPACE);
	assert.deepEqual(plan.files.map((file) => file.kind), ['table', 'table']);
	assert.equal(parseTableText(plan.files[1].text).columns[3].generator?.id, 'constant');
	assert.ok(!plan.files.some((file) => file.text.includes('paid')));
});

test('an accepted list is written with the accepted rows only, weighted by their share', () => {
	const plan = planImport(withList(true), importOptions(), EMPTY_WORKSPACE, (table, column) => `from ${table}, ${column}`);
	assert.deepEqual(plan.problems, []);
	const file = plan.files.find((item) => item.kind === 'lookup');
	assert.equal(file?.path, 'lookups/orders_status.lkp');
	const list = parseLookupText(file?.text ?? '');
	assert.equal(list.name, 'orders_status');
	assert.equal(list.description, 'from shop.orders, status');
	assert.deepEqual(list.columns, ['status']);
	assert.deepEqual(
		list.rows.map((row) => [row.values[0], row.weight]),
		[
			['open', '33.33'],
			['paid', '66.67'],
		],
	);
	assert.ok(!plan.files.some((item) => item.text.includes('secret')));
	const column = parseTableText(plan.files.filter((item) => item.kind === 'table')[1].text).columns[3];
	assert.deepEqual(column.generator, { id: 'lookup', params: { list: 'orders_status', column: 'status' } });
	assert.deepEqual(planIssues(plan), []);
});

test('a list is not written without the column it is for', () => {
	const draft = withList(true);
	draft.tables[1].columns[3].include = false;
	assert.deepEqual(planImport(draft, importOptions(), EMPTY_WORKSPACE).files.map((file) => file.kind), ['table', 'table']);
});

test('a list name that is taken, and one used twice', () => {
	const draft = withList(true);
	draft.lookups[0].name = 'Countries';
	assert.deepEqual(planImport(draft, importOptions(), WORKSPACE).problems.filter((problem) => problem.lookup !== undefined), [
		{ code: 'lookup-exists', lookup: 0, detail: 'Countries' },
	]);

	const twice = withList(true);
	twice.tables[0].columns.push(draftColumn('kind', { lookupId: 'list-0-3' }));
	twice.lookups.push({ ...twice.lookups[0], id: 'list-0-3', table: 0, columnIndex: 3 });
	assert.deepEqual(planImport(twice, importOptions(), EMPTY_WORKSPACE).problems, [{ code: 'lookup-twice', lookup: 1, detail: 'orders_status' }]);
});

test('a project lists the imported tables with their records', () => {
	const draft = shop();
	draft.tables[0].records = '2000';
	draft.tables[1].records = '9999';
	draft.tables[1].recordsPerParent = '0..4';
	const plan = planImport(draft, importOptions({ createProject: true, projectName: 'Shop Demo', baseFolder: 'in' }), EMPTY_WORKSPACE);
	assert.equal(plan.projectPath, 'in/Shop Demo.tdproject');
	const project = parseProjectText(plan.files[plan.files.length - 1].text);
	assert.equal(project.name, 'Shop Demo');
	assert.deepEqual(
		project.tables.map((table) => [table.path, table.records]),
		[
			['in/tables/shop/customers.td', '2000'],
			// It hangs on a foreign key: the count per parent applies, not the total.
			['in/tables/shop/orders.td', '0..4'],
		],
	);
});

test('a project falls back to defaults where the source knows no counts', () => {
	const plan = planImport(shop(), importOptions({ createProject: true, projectName: 'p' }), EMPTY_WORKSPACE);
	const project = parseProjectText(plan.files[plan.files.length - 1].text);
	assert.deepEqual(project.tables.map((table) => table.records), ['100', '1..3']);
});

test('a project includes the tables of the workspace the imported ones point at, and their parents', () => {
	const draft = shop();
	draft.tables[0].include = false;
	const plan = planImport(draft, importOptions({ createProject: true, projectName: 'p' }), WORKSPACE);
	const project = parseProjectText(plan.files[plan.files.length - 1].text);
	assert.deepEqual(
		project.tables.map((table) => [table.path, table.records]),
		[
			['tables/shop/orders_2.td', '1..3'],
			['defs/kunden.td', '1..3'],
			['defs/regionen.td', '100'],
		],
	);
});

test('a project needs a name, and one that is free', () => {
	assert.deepEqual(codes(planImport(shop(), importOptions({ createProject: true }), EMPTY_WORKSPACE).problems), ['project-without-name']);
	assert.deepEqual(planImport(shop(), importOptions({ createProject: true, projectName: 'Demo', schemaFolders: false }), { ...EMPTY_WORKSPACE, projects: ['demo.tdproject'] }).problems, [
		{ code: 'project-exists', detail: 'Demo.tdproject' },
	]);
});
