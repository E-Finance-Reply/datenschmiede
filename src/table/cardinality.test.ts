import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCardinality, parseCount } from './cardinality';

const COUNTS: [input: string, expected: number | null][] = [
	['100', 100],
	['0', 0],
	['007', 7],
	['', null],
	[' 5', null],
	['1..3', null],
	['-1', null],
	['1.5', null],
	['9007199254740991', 9007199254740991],
	// One beyond Number.MAX_SAFE_INTEGER: no longer an exact number.
	['9007199254740992', null],
];

for (const [input, expected] of COUNTS) {
	test(`parseCount(${JSON.stringify(input)}) is ${expected}`, () => {
		assert.equal(parseCount(input), expected);
	});
}

const CARDINALITIES: [input: string, expected: { min: number; max: number } | null][] = [
	['5', { min: 5, max: 5 }],
	['1..3', { min: 1, max: 3 }],
	[' 0 .. 2 ', { min: 0, max: 2 }],
	['3..3', { min: 3, max: 3 }],
	['3..1', null],
	['1-3', null],
	['1...3', null],
	['', null],
	['1..9007199254740992', null],
];

for (const [input, expected] of CARDINALITIES) {
	test(`parseCardinality(${JSON.stringify(input)}) is ${JSON.stringify(expected)}`, () => {
		assert.deepEqual(parseCardinality(input), expected);
	});
}
