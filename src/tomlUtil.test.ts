import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ParseError, parseToml, tomlInteger, tomlString } from './tomlUtil';

const STRINGS = [
	'',
	'plain',
	'with "quotes" and \\ backslash',
	'tab\there',
	'umlauts äöü ß €',
	'two\nlines',
	'ends with a quote"\nsecond line"',
	'three quotes """ inside\nand a second line',
	'trailing newline\n',
	'backslash at the end of a line \\\nnext',
];

for (const value of STRINGS) {
	test(`tomlString writes ${JSON.stringify(value)} so that the parser reads it back`, () => {
		assert.equal(parseToml(`value = ${tomlString(value)}`).value, value);
	});
}

const INTEGERS: [digits: string, expected: string | null][] = [
	['100', '100'],
	['0500', '500'],
	['000', '0'],
	['9007199254740991', '9007199254740991'],
	['9007199254740992', null],
	['1..3', null],
	['', null],
	['-5', null],
];

for (const [digits, expected] of INTEGERS) {
	test(`tomlInteger(${JSON.stringify(digits)}) is ${JSON.stringify(expected)}`, () => {
		assert.equal(tomlInteger(digits), expected);
	});
}

test('a syntax error becomes a ParseError with its position', () => {
	assert.throws(
		() => parseToml('name = "a"\nbroken = = 1\n'),
		(err: unknown) => err instanceof ParseError && err.line === 2 && typeof err.column === 'number',
	);
});
