import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUILTIN_GENERATORS, findBuiltinGenerator } from './index';
import { GeneratorBase, isOrderedPair } from '../base';
import { GeneratorContext, referenceContext, splitList } from '../types';

/** A column `value` in a table with two more columns, one of them a foreign key. */
const CONTEXT: GeneratorContext = {
	ownColumnName: 'value',
	ownColumns: ['value', 'ordered', 'customer_id'],
	fkTable: '',
	fkColumn: '',
	ownForeignKeys: { customer_id: 'shop.customers' },
	tables: [{ label: 'shop.customers', columns: ['id', 'name'] }],
	lookups: [{ name: 'countries', columns: ['code'] }],
};

function generator(id: string): GeneratorBase {
	const found = findBuiltinGenerator(id);
	assert.ok(found, `generator "${id}" is registered`);
	return found;
}

/** The parameters a configuration is rejected for, in order. */
function rejected(id: string, params: Record<string, string>): string[] {
	return generator(id)
		.validate({ id, params }, CONTEXT)
		.map((issue) => `${issue.paramName}:${issue.kind}`);
}

test('every built-in generator has an id of its own, a name and a description', () => {
	const ids = BUILTIN_GENERATORS.map((entry) => entry.id);
	assert.equal(new Set(ids).size, ids.length);
	for (const entry of BUILTIN_GENERATORS) {
		assert.ok(entry.name.trim() && entry.description.trim(), entry.id);
		// A pair that has to be in order names two parameters that exist.
		for (const pair of entry.orderedPairs) {
			assert.deepEqual(
				pair.filter((name) => !entry.parameters.some((parameter) => parameter.name === name)),
				[],
				entry.id,
			);
		}
	}
});

const ORDERED: [first: string, second: string, expected: boolean][] = [
	['1', '2', true],
	['2', '2', true],
	['10', '9', false],
	['1,5', '1.4', false],
	['-3', '-5', false],
	['2026-01-31', '2026-02-01', true],
	['2026-02-01', '2026-01-31', false],
	['2026-01-31T10:00', '2026-01-31 09:59', false],
	['08:00', '17:00', true],
	['17:00', '08:00:30', false],
	// Nothing to compare: only the run knows these values.
	['today-90d', '2026-01-31', true],
	['abc', '1', true],
];

for (const [first, second, expected] of ORDERED) {
	test(`isOrderedPair(${JSON.stringify(first)}, ${JSON.stringify(second)}) is ${expected}`, () => {
		assert.equal(isOrderedPair(first, second), expected);
	});
}

const LISTS: [text: string, expected: string[]][] = [
	['a, b, c', ['a', 'b', 'c']],
	['Smith\\, John, Doe', ['Smith, John', 'Doe']],
	[' a ,, b, ', ['a', 'b']],
	['', []],
];

for (const [text, expected] of LISTS) {
	test(`splitList(${JSON.stringify(text)}) is ${JSON.stringify(expected)}`, () => {
		assert.deepEqual(splitList(text), expected);
	});
}

const CASES: [name: string, id: string, params: Record<string, string>, expected: string[]][] = [
	['random-int in order', 'random-int', { min: '1', max: '9' }, []],
	['random-int out of order', 'random-int', { min: '9', max: '1' }, ['min:gen-param-invalid']],
	['random-float with decimal commas out of order', 'random-float', { min: '1,5', max: '1,4' }, ['min:gen-param-invalid']],
	['random-int with a column as its upper bound', 'random-int', { min: '9', max: '{ordered}' }, []],

	['a date range of fixed dates', 'date-range', { min: '2026-01-01', max: '2026-12-31' }, []],
	['a date range of relative dates', 'date-range', { min: 'today-1y', max: 'TODAY' }, []],
	['a date range out of order', 'date-range', { min: '2026-12-31', max: '2026-01-01' }, ['min:gen-param-invalid']],
	['a date range with a day that does not exist', 'date-range', { min: '2026-02-30', max: 'today' }, ['min:gen-param-invalid']],
	['a date range with a time of day', 'date-range', { min: '2026-01-01T10:00', max: 'today' }, ['min:gen-param-invalid']],
	['a date range with text', 'date-range', { min: 'soon', max: 'later' }, ['min:gen-param-invalid', 'max:gen-param-invalid']],
	['a date range without bounds', 'date-range', {}, ['min:gen-param-missing', 'max:gen-param-missing']],
	['a date range with business days', 'date-range', { min: 'today-7d', max: 'today', business_days: 'true' }, []],
	['a date range counted from a column', 'date-range', { min: '{ordered}', max: 'today' }, []],
	['a timestamp range with times of day', 'datetime-range', { min: '2026-01-01T10:00', max: 'now' }, []],
	['a timestamp range with a relative hour', 'datetime-range', { min: 'now-12h', max: 'now' }, []],
	['a time range', 'time-range', { min: '08:00', max: '17:00:30' }, []],
	['a time range out of order', 'time-range', { min: '17:00', max: '08:00' }, ['min:gen-param-invalid']],
	['a time range with a relative bound', 'time-range', { min: 'now', max: '17:00' }, ['min:gen-param-invalid']],

	['a date offset', 'date-offset', { base: 'ordered', min: '-3', max: '5', unit: 'days' }, []],
	['a date offset from a column that does not exist', 'date-offset', { base: 'gone', min: '1', max: '5' }, ['base:gen-own-column-not-found']],
	['a date offset from itself', 'date-offset', { base: 'value', min: '1', max: '5' }, ['base:gen-own-column-not-found']],
	['a date offset out of order', 'date-offset', { base: 'ordered', min: '5', max: '1' }, ['min:gen-param-invalid']],
	['a date offset in an unknown unit', 'date-offset', { base: 'ordered', min: '1', max: '5', unit: 'weeks' }, ['unit:gen-param-invalid']],

	['a plain sequence', 'sequence', {}, []],
	['a sequence in a pattern, per order', 'sequence', { start: '100', step: '10', pattern: 'K-####', restart_by: 'customer_id' }, []],
	['a sequence with half a step', 'sequence', { step: '0.5' }, ['step:gen-param-invalid']],
	['a sequence restarting by a column that does not exist', 'sequence', { restart_by: 'gone' }, ['restart_by:gen-own-column-not-found']],

	['a normal distribution', 'normal', { mean: '100', stddev: '15' }, []],
	['a normal distribution within a range', 'normal', { mean: '0', stddev: '1,5', min: '-3', max: '3', decimals: '1' }, []],
	['a normal distribution without a deviation', 'normal', { mean: '100' }, ['stddev:gen-param-missing']],
	['a normal distribution with a negative deviation', 'normal', { mean: '100', stddev: '-1' }, ['stddev:gen-param-invalid']],
	['a normal distribution with its range out of order', 'normal', { mean: '0', stddev: '1', min: '3', max: '-3' }, ['min:gen-param-invalid']],

	['a choice', 'choice', { values: 'new, paid, shipped' }, []],
	['a weighted choice', 'choice', { values: 'new, paid', weights: '70, 30' }, []],
	['a choice of nothing but commas', 'choice', { values: ' , ' }, ['values:gen-param-invalid']],
	['a choice with too few weights', 'choice', { values: 'new, paid', weights: '70' }, ['weights:gen-param-invalid']],
	['a choice with a weight that is no number', 'choice', { values: 'new, paid', weights: '70, many' }, ['weights:gen-param-invalid']],
	['a choice with all weights zero', 'choice', { values: 'new, paid', weights: '0, 0' }, ['weights:gen-param-invalid']],
	['a choice without values', 'choice', {}, ['values:gen-param-missing']],

	['a constant', 'constant', { value: 'EUR' }, []],
	['a constant without a value', 'constant', {}, ['value:gen-param-missing']],
	['a pattern', 'pattern', { mask: '??-####' }, []],

	['a related value', 'related', { fk: 'customer_id', column: 'name' }, []],
	['a related value of a column the target does not have', 'related', { fk: 'customer_id', column: 'gone' }, ['column:gen-column-not-found']],
	['a related value through a column that is no foreign key', 'related', { fk: 'ordered', column: 'name' }, ['fk:gen-param-invalid']],
	['a related value through a column that does not exist', 'related', { fk: 'gone', column: 'name' }, ['fk:gen-own-column-not-found']],
];

for (const [name, id, params, expected] of CASES) {
	test(`${name} reports ${JSON.stringify(expected)}`, () => {
		assert.deepEqual(rejected(id, params), expected);
	});
}

test('a related value requires its foreign key column first and the column it reads', () => {
	const refs = generator('related').requiredRefs({ id: 'related', params: { fk: 'customer_id', column: 'name' } }, CONTEXT);
	assert.deepEqual(refs.ownColumns, ['customer_id']);
	assert.deepEqual(refs.columns, [{ table: 'shop.customers', column: 'name' }]);
});

test('a foreign key requires its table, its column and the columns its conditions look at', () => {
	const context: GeneratorContext = {
		...CONTEXT,
		ownColumnName: 'customer_id',
		fkTable: 'shop.customers',
		fkColumn: 'id',
		fkConditions: [
			{ column: 'status', operator: '=', value: 'active' },
			{ column: 'status', operator: '!=', value: '' },
			{ column: 'id', operator: '>', value: '100' },
			{ column: 'country', operator: 'in', value: 'DE, AT' },
			{ column: ' ', operator: '=', value: 'x' },
		],
	};
	const refs = generator('foreign-key').requiredRefs({ id: 'foreign-key', params: {} }, context);
	assert.deepEqual(refs.tables, ['shop.customers']);
	// Each column once, the referenced one first.
	assert.deepEqual(refs.columns, [
		{ table: 'shop.customers', column: 'id' },
		{ table: 'shop.customers', column: 'status' },
		{ table: 'shop.customers', column: 'country' },
	]);
	assert.deepEqual(refs.ownColumns, []);
	// Without conditions it is the table and the column alone, as before.
	const plain = generator('foreign-key').requiredRefs({ id: 'foreign-key', params: {} }, { ...context, fkConditions: undefined });
	assert.deepEqual(plain.columns, [{ table: 'shop.customers', column: 'id' }]);
});

const FK_DISPLAY: [name: string, conditions: { column: string; operator: string; value: string }[] | undefined, expected: string][] = [
	['no condition', undefined, 'FK → shop.customers.id'],
	['an empty list of conditions', [], 'FK → shop.customers.id'],
	['one condition', [{ column: 'status', operator: '=', value: 'active' }], 'FK → shop.customers.id (status = active)'],
	[
		'several conditions',
		[{ column: 'status', operator: '=', value: 'active' }, { column: 'country', operator: 'in', value: 'DE, AT' }],
		'FK → shop.customers.id (status = active, country in DE, AT)',
	],
	['a comparison with nothing', [{ column: 'left_on', operator: '=', value: ' ' }], 'FK → shop.customers.id (left_on = ∅)'],
	['a condition that is not filled in yet', [{ column: '', operator: '', value: '' }], 'FK → shop.customers.id (? = ∅)'],
];

test('a foreign key that adds records to the table it points at says how many, next to its conditions', () => {
	const fkConditions = [{ column: 'status', operator: '=', value: 'active' }];
	const shown = (fkAdditionalRecords: string | undefined, conditions = fkConditions) =>
		generator('foreign-key').displayString({ id: 'foreign-key', params: {} }, { ...CONTEXT, fkTable: 'shop.customers', fkColumn: 'id', fkConditions: conditions, fkAdditionalRecords });
	assert.equal(shown('25'), 'FK → shop.customers.id (status = active; +25)');
	assert.equal(shown(' '), 'FK → shop.customers.id (status = active)');
	assert.equal(shown(undefined), 'FK → shop.customers.id (status = active)');
	// Without conditions there is nothing such records would meet.
	assert.equal(shown('25', []), 'FK → shop.customers.id');
});

test('a foreign key that is filled in afterwards is shown with a dashed arrow, everything else as usual', () => {
	const fkConditions = [{ column: 'status', operator: '=', value: 'active' }];
	const shown = (fkDeferred: boolean | undefined, conditions: typeof fkConditions | undefined = undefined, fkAdditionalRecords?: string) =>
		generator('foreign-key').displayString(
			{ id: 'foreign-key', params: {} },
			{ ...CONTEXT, fkTable: 'shop.customers', fkColumn: 'id', fkConditions: conditions, fkAdditionalRecords, fkDeferred },
		);
	assert.equal(shown(true), 'FK ⇢ shop.customers.id');
	assert.equal(shown(true, fkConditions), 'FK ⇢ shop.customers.id (status = active)');
	assert.equal(shown(true, fkConditions, '25'), 'FK ⇢ shop.customers.id (status = active; +25)');
	assert.equal(shown(false, fkConditions), 'FK → shop.customers.id (status = active)');
	assert.equal(shown(undefined), 'FK → shop.customers.id');
	// What it requires is the same either way: the table still has to be part of a run.
	const refs = (fkDeferred: boolean) =>
		generator('foreign-key').requiredRefs({ id: 'foreign-key', params: {} }, { ...CONTEXT, fkTable: 'shop.customers', fkColumn: 'id', fkDeferred });
	assert.deepEqual(refs(true), refs(false));
});

test('the context of a column carries the mark only for a foreign key that has it', () => {
	const base = { name: 'customer', fkTable: 'shop.customers', fkColumn: 'id' };
	assert.equal(referenceContext({ ...base, fk: true, fkDeferred: true }, []).fkDeferred, true);
	assert.ok(!('fkDeferred' in referenceContext({ ...base, fk: true }, [])));
	assert.ok(!('fkDeferred' in referenceContext({ ...base, fk: true, fkDeferred: false }, [])));
	// Left on a column that is no foreign key (any more), it does not count.
	assert.ok(!('fkDeferred' in referenceContext({ ...base, fk: false, fkDeferred: true }, [])));
});

for (const [name, fkConditions, expected] of FK_DISPLAY) {
	test(`a foreign key with ${name} is shown as ${JSON.stringify(expected)}`, () => {
		const context: GeneratorContext = { ...CONTEXT, fkTable: 'shop.customers', fkColumn: 'id', fkConditions };
		assert.equal(generator('foreign-key').displayString({ id: 'foreign-key', params: {} }, context), expected);
	});
}

test('a sequence and a date offset are generated after the columns they read', () => {
	const sequence = generator('sequence').requiredRefs({ id: 'sequence', params: { restart_by: 'customer_id', pattern: '{ordered}-##' } }, CONTEXT);
	assert.deepEqual(sequence.ownColumns, ['ordered', 'customer_id']);
	const offset = generator('date-offset').requiredRefs({ id: 'date-offset', params: { base: 'ordered', min: '1', max: '2' } }, CONTEXT);
	assert.deepEqual(offset.ownColumns, ['ordered']);
});

const DISPLAY: [id: string, params: Record<string, string>, expected: string][] = [
	['date-range', { min: 'today-1y', max: 'today' }, 'Date Range: today-1y … today'],
	['sequence', {}, 'Sequence: 1, 2, …'],
	['sequence', { start: '100', step: '10' }, 'Sequence: 100, 110, …'],
	['sequence', { pattern: '{year}-###', restart_by: 'customer_id' }, 'Sequence: {year}-### ↻ customer_id'],
	['normal', { mean: '100', stddev: '15' }, 'Normal Distribution: μ 100, σ 15'],
	['date-offset', { base: 'ordered', min: '1', max: '5', unit: 'days' }, 'Date Offset: ordered + 1 … 5 days'],
	['related', { fk: 'customer_id', column: 'name' }, 'Related Value: customer_id → name'],
];

for (const [id, params, expected] of DISPLAY) {
	test(`${id} with ${JSON.stringify(params)} is shown as ${JSON.stringify(expected)}`, () => {
		assert.equal(generator(id).displayString({ id, params }, CONTEXT), expected);
	});
}
