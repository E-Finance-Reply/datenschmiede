import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ImportDraft } from './model';
import { planImport } from './plan';
import { applyReview, freeName, planView, readOptions } from './review';
import { EMPTY_WORKSPACE, draftColumn, draftTable, importOptions } from './testing';

function draft(): ImportDraft {
	return {
		source: 'profile',
		tables: [
			draftTable('', 'orders', [
				draftColumn('id', { type: 'integer', pk: true, description: 'from the source', generator: { id: 'sequence', params: { start: '1' } } }),
				draftColumn('customer', { fk: { table: 'customers', column: 'id', enabled: false } }),
				draftColumn('status', { lookupId: 'list-0-2' }),
			]),
		],
		lookups: [
			{
				id: 'list-0-2',
				include: false,
				name: 'orders_status',
				column: 'status',
				rows: [
					{ value: 'open', count: 3, include: true },
					{ value: 'paid', count: 7, include: true },
				],
				otherCount: 0,
				table: 0,
				columnIndex: 2,
			},
		],
		warnings: [],
	};
}

/** A copy as the webview holds it: plain JSON. */
const copy = (value: unknown) => JSON.parse(JSON.stringify(value));

test('what the review offers to change is taken over', () => {
	const edited = copy(draft());
	edited.tables[0].include = false;
	edited.tables[0].schema = 'shop';
	edited.tables[0].name = 'bestellungen';
	edited.tables[0].records = '500';
	edited.tables[0].recordsPerParent = '2..4';
	edited.tables[0].overwrite = true;
	edited.tables[0].columns[0].name = 'order_id';
	edited.tables[0].columns[0].type = 'string';
	edited.tables[0].columns[0].pk = false;
	edited.tables[0].columns[0].unique = true;
	edited.tables[0].columns[0].nullPercent = '5';
	edited.tables[0].columns[1].fk.enabled = true;
	edited.tables[0].columns[2].include = false;
	edited.lookups[0].include = true;
	edited.lookups[0].name = 'status';
	edited.lookups[0].rows[1].include = false;

	const result = applyReview(draft(), edited);
	const [table] = result.tables;
	assert.deepEqual([table.include, table.schema, table.name, table.records, table.recordsPerParent, table.overwrite], [false, 'shop', 'bestellungen', '500', '2..4', true]);
	const [id, customer, status] = table.columns;
	assert.deepEqual([id.name, id.type, id.pk, id.unique, id.nullPercent], ['order_id', 'string', false, true, '5']);
	assert.equal(customer.fk?.enabled, true);
	assert.equal(status.include, false);
	assert.deepEqual([result.lookups[0].include, result.lookups[0].name], [true, 'status']);
	assert.deepEqual(result.lookups[0].rows.map((row) => row.include), [true, false]);
});

test('what comes from the source cannot be changed from the review', () => {
	const edited = copy(draft());
	edited.source = 'ddl';
	edited.tables[0].description = 'injected';
	edited.tables[0].sourceName = 'elsewhere';
	edited.tables[0].columns[0].description = 'injected';
	edited.tables[0].columns[0].generator = { id: 'constant', params: { value: 'injected' } };
	edited.tables[0].columns[1].fk = { table: 'other', column: 'x', enabled: true };
	edited.tables[0].columns[2].lookupId = 'other';
	edited.lookups[0].column = 'other';
	edited.lookups[0].rows[0].value = 'injected';
	edited.lookups[0].rows[0].count = 1_000_000;
	edited.lookups[0].table = 5;

	const result = applyReview(draft(), edited);
	const expected = draft();
	expected.tables[0].columns[1].fk = { table: 'customers', column: 'id', enabled: true };
	assert.deepEqual(result, expected);
	assert.ok(!JSON.stringify(result).includes('injected'));
});

test('a value of the wrong kind keeps what the draft has', () => {
	const edited = copy(draft());
	edited.tables[0].include = 'yes';
	edited.tables[0].name = { evil: true };
	edited.tables[0].schema = 'x'.repeat(501);
	edited.tables[0].columns[0].type = 'blob';
	edited.tables[0].columns[1].fk = 'on';
	edited.lookups[0].rows = 'all';
	assert.deepEqual(applyReview(draft(), edited), draft());
});

test('missing and surplus entries are ignored', () => {
	const edited = copy(draft());
	edited.tables[0].columns.length = 1;
	edited.tables.push({ include: true, name: 'ghost', columns: [] });
	edited.lookups = [];
	assert.deepEqual(applyReview(draft(), edited), draft());
	assert.deepEqual(applyReview(draft(), null), draft());
	assert.deepEqual(applyReview(draft(), 'nonsense'), draft());
});

test('options are read one by one', () => {
	const previous = importOptions({ baseFolder: 'data', fileType: 'csv', sqlDialect: 'ansi' });
	assert.deepEqual(
		readOptions({ baseFolder: 'in', schemaFolders: false, fileType: 'sql', sqlDialect: 'bigquery', nullablePercent: '5', createProject: true, projectName: 'p' }, previous),
		{ baseFolder: 'in', schemaFolders: false, fileType: 'sql', sqlDialect: 'bigquery', nullablePercent: '5', createProject: true, projectName: 'p' },
	);
	assert.deepEqual(readOptions({ fileType: 'exe', sqlDialect: 'oracle', baseFolder: 7, createProject: 'yes' }, previous), previous);
	assert.deepEqual(readOptions(undefined, previous), previous);
});

test('the view of a plan carries no file contents', () => {
	const source = draft();
	source.lookups[0].include = true;
	const plan = planImport(source, importOptions({ createProject: true, projectName: 'p' }), EMPTY_WORKSPACE);
	const view = planView(plan);
	assert.deepEqual([view.tableCount, view.lookupCount, view.replaceCount, view.projectPath], [1, 1, 0, 'p.tdproject']);
	assert.ok(!JSON.stringify(view).includes('paid'));
});

test('freeName numbers a name that is taken, ignoring case', () => {
	const taken = new Set(['status', 'status_2']);
	assert.equal(freeName('Status', taken), 'Status_3');
	assert.equal(freeName('neu', taken), 'neu');
	assert.equal(freeName('neu', taken), 'neu_2');
});
