import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ProjectRecordsRow, validateProjectRecords, validateProjectSettings } from './validation';
import { createEmptyProject, parseReferenceDate, parseSeed } from './model';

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
];

for (const [name, overrides, expected] of RECORD_CASES) {
	test(`${name} reports ${JSON.stringify(expected)}`, () => {
		assert.deepEqual(
			validateProjectRecords([row(overrides)]).map((issue) => issue.kind),
			expected,
		);
	});
}
