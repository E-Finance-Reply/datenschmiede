import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ProjectRecordsRow, buildTableRows, validateProjectRecords, validateProjectSettings } from './validation';
import { createEmptyProject, parseReferenceDate, parseSeed } from './model';
import { Column, Table, createEmptyTable } from '../table/model';

const SEEDS: [input: string, expected: number | null][] = [
	['42', 42],
	['0', 0],
	[' 7 ', 7],
	['', null],
	['-1', null],
	['4.2', null],
	['abc', null],
	['9007199254740991', 9007199254740991],
	['9007199254740992', null],
];

for (const [input, expected] of SEEDS) {
	test(`parseSeed(${JSON.stringify(input)}) is ${expected}`, () => {
		assert.equal(parseSeed(input), expected);
	});
}

const REFERENCE_DATES: [input: string, expected: string | null][] = [
	['2026-01-31', '2026-01-31T00:00:00'],
	['2026-01-31 14:30', '2026-01-31T14:30:00'],
	['2026-01-31T14:30:59', '2026-01-31T14:30:59'],
	['2024-02-29', '2024-02-29T00:00:00'],
	['2026-02-29', null],
	['2026-13-01', null],
	['2026-01-31 24:00', null],
	['31.01.2026', null],
	['2026-1-31', null],
	['', null],
];

for (const [input, expected] of REFERENCE_DATES) {
	test(`parseReferenceDate(${JSON.stringify(input)}) is ${JSON.stringify(expected)}`, () => {
		assert.equal(parseReferenceDate(input), expected);
	});
}

test('seed and reference date are optional, but must be usable when set', () => {
	const project = createEmptyProject('p');
	assert.deepEqual(validateProjectSettings(project), []);

	project.seed = '42';
	project.referenceDate = '2026-01-31';
	assert.deepEqual(validateProjectSettings(project), []);

	project.seed = 'many';
	project.referenceDate = 'tomorrow';
	assert.deepEqual(
		validateProjectSettings(project).map((issue) => [issue.kind, issue.key, issue.detail]),
		[
			['invalid-seed', 'seed', 'many'],
			['invalid-reference-date', 'reference_date', 'tomorrow'],
		],
	);
});

/** A selected table row; primary with a valid count unless overridden. */
function row(overrides: Partial<ProjectRecordsRow>): ProjectRecordsRow {
	return { path: 'a.td', label: 'shop.a', found: true, secondary: false, records: '10', ...overrides };
}

const RECORD_CASES: [name: string, overrides: Partial<ProjectRecordsRow>, expected: string[]][] = [
	['a primary table with a count', {}, []],
	['a primary table without a count', { records: undefined }, ['missing-records']],
	['a primary table with a range', { records: '1..3' }, ['invalid-records']],
	['a referenced table with a range', { secondary: true, records: '1..3' }, []],
	['a referenced table with a dash', { secondary: true, records: '1-3' }, ['invalid-records-range-separator']],
	['a referenced table with one dot', { secondary: true, records: '1.3' }, ['invalid-records-range-separator']],
	['a referenced table with text', { secondary: true, records: 'few' }, ['invalid-records']],
	['a table whose file is gone', { found: false, records: undefined }, ['table-missing']],
	['a table led by a lookup list', { lookupDriven: true, records: undefined }, []],
	['a unique deciding key with one record per parent', { secondary: true, drivingUnique: true, records: '1' }, []],
	['a unique deciding key with an optional record', { secondary: true, drivingUnique: true, records: '0..1' }, []],
	['a unique deciding key with several records', { secondary: true, drivingUnique: true, records: '1..3' }, ['unique-fk-cardinality']],
	['a unique deciding key with a fixed count above one', { secondary: true, drivingUnique: true, records: '2' }, ['unique-fk-cardinality']],
];

for (const [name, overrides, expected] of RECORD_CASES) {
	test(`${name} reports ${JSON.stringify(expected)}`, () => {
		assert.deepEqual(
			validateProjectRecords([row(overrides)]).map((issue) => issue.kind),
			expected,
		);
	});
}

test('a table knows whether the key that decides its records has to be unique', () => {
	const column = (name: string, overrides: Partial<Column>): Column => ({
		name,
		type: 'integer',
		pk: false,
		fk: false,
		fkTable: '',
		fkColumn: '',
		description: '',
		hidden: false,
		unique: false,
		nullPercent: '',
		...overrides,
	});
	const table = (columns: Column[]): Table => ({ ...createEmptyTable('details'), schema: 'shop', columns });
	const project = { ...createEmptyProject('p'), tables: [{ path: 'details.td', records: '1' }] };
	const drivingUnique = (columns: Column[]) =>
		buildTableRows(project, [{ relativePath: 'details.td', table: table(columns) }])[0].drivingUnique;
	const fk = { fk: true, fkTable: 'shop.people', fkColumn: 'id' };

	assert.equal(drivingUnique([column('person_id', fk)]), false);
	assert.equal(drivingUnique([column('person_id', { ...fk, unique: true })]), true);
	// The only primary key column is unique without a mark …
	assert.equal(drivingUnique([column('person_id', { ...fk, pk: true })]), true);
	// … but one half of a composite key is not.
	assert.equal(drivingUnique([column('person_id', { ...fk, pk: true }), column('no', { pk: true })]), false);
});
