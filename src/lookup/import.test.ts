import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLookupText, serializeLookup } from './csv';
import { appendToLookup, guessWeightColumn, looksLikeHeader, parseClipboardTable, parseLooseWeight, recordsToLookup } from './import';
import { createEmptyLookup } from './model';

const WEIGHTS: [raw: string, expected: number | null][] = [
	['25', 25],
	['12,5', 12.5],
	['12.5', 12.5],
	['25 %', 25],
	['25%', 25],
	[' 7 ', 7],
	['0', 0],
	['', null],
	['-5', null],
	['1e3', null],
	['abc', null],
	['1.234,5', null],
];

for (const [raw, expected] of WEIGHTS) {
	test(`parseLooseWeight(${JSON.stringify(raw)}) is ${expected}`, () => {
		assert.equal(parseLooseWeight(raw), expected);
	});
}

const CLIPBOARD: [name: string, text: string, expected: string[][]][] = [
	['cells copied from a spreadsheet', 'DE\tGermany\t40\r\nAT\tAustria\t10\r\n', [['DE', 'Germany', '40'], ['AT', 'Austria', '10']]],
	['a spreadsheet cell with a line break', 'a\t"two\nlines"\nb\tc\n', [['a', 'two\nlines'], ['b', 'c']]],
	['one column', 'Berlin\nHamburg\nKöln\n', [['Berlin'], ['Hamburg'], ['Köln']]],
	['semicolons in every line', 'DE;40\nAT;10\n', [['DE', '40'], ['AT', '10']]],
	['commas in every line', 'DE,40\nAT,10\n', [['DE', '40'], ['AT', '10']]],
	['a comma in some lines is part of the value', 'Müller, Anna\nSchmidt\n', [['Müller, Anna'], ['Schmidt']]],
	['one line with a comma is one cell', 'Müller, Anna', [['Müller, Anna']]],
	['empty lines are skipped', 'a\n\nb\n', [['a'], ['b']]],
	['nothing', '', []],
];

for (const [name, text, expected] of CLIPBOARD) {
	test(`parseClipboardTable: ${name}`, () => {
		assert.deepEqual(parseClipboardTable(text), expected);
	});
}

const HEADERS: [name: string, records: string[][], expected: boolean][] = [
	['names above numbers', [['code', 'share'], ['DE', '40'], ['AT', '10']], true],
	['data all the way', [['DE', '40'], ['AT', '10']], false],
	['text only, no hint', [['DE', 'Germany'], ['AT', 'Austria']], false],
	['text only, but a column called weight', [['code', 'Gewicht'], ['DE', ''], ['AT', '']], true],
	['a single record', [['code', 'share']], false],
	['nothing', [], false],
];

for (const [name, records, expected] of HEADERS) {
	test(`looksLikeHeader: ${name}`, () => {
		assert.equal(looksLikeHeader(records), expected);
	});
}

test('the weight column is the one named so, else a last column of numbers', () => {
	assert.equal(guessWeightColumn(['Anteil', 'code'], [['40', 'DE']]), 0);
	assert.equal(guessWeightColumn(['code', 'x'], [['DE', '40'], ['AT', '10 %']]), 1);
	assert.equal(guessWeightColumn(null, [['DE', '40'], ['AT', '10']]), 1);
	assert.equal(guessWeightColumn(null, [['DE', 'x'], ['AT', '10']]), null);
	// A single column of numbers is the values, not their weights.
	assert.equal(guessWeightColumn(null, [['40'], ['10']]), null);
	assert.equal(guessWeightColumn(['code', 'name'], []), null);
});

test('without weights every row gets the same share', () => {
	const list = recordsToLookup([['code', 'name'], ['DE', 'Germany'], ['AT', 'Austria'], ['CH', 'Switzerland']], true, { kind: 'equal' });
	assert.deepEqual(list.columns, ['code', 'name']);
	assert.deepEqual(list.rows, [
		{ values: ['DE', 'Germany'], weight: '33.33' },
		{ values: ['AT', 'Austria'], weight: '33.33' },
		{ values: ['CH', 'Switzerland'], weight: '33.33' },
	]);
});

test('a weight column that adds up to a hundred is kept as written', () => {
	const list = recordsToLookup([['code', 'share'], ['DE', '70'], ['AT', '17,5'], ['CH', '12.5 %']], true, { kind: 'column', index: 1 });
	assert.deepEqual(list.columns, ['code']);
	assert.deepEqual(list.rows.map((row) => row.weight), ['70', '17.5', '12.5']);
});

test('counts become shares', () => {
	const list = recordsToLookup([['DE', '1400'], ['AT', '400'], ['CH', '200']], false, { kind: 'column', index: 1 });
	assert.deepEqual(list.columns, ['column_1']);
	assert.deepEqual(list.rows, [
		{ values: ['DE'], weight: '70' },
		{ values: ['AT'], weight: '20' },
		{ values: ['CH'], weight: '10' },
	]);
});

test('a weight that is no number stays empty instead of being guessed', () => {
	const list = recordsToLookup([['DE', '60'], ['AT', 'viel'], ['CH', '40']], false, { kind: 'column', index: 1 });
	assert.deepEqual(list.rows.map((row) => row.weight), ['60', '', '40']);
});

test('identical rows are counted', () => {
	const list = recordsToLookup([['land'], ['DE'], ['AT'], ['DE'], ['DE'], [' AT ']], true, { kind: 'count' });
	assert.deepEqual(list.rows, [
		{ values: ['DE'], weight: '60' },
		{ values: ['AT'], weight: '40' },
	]);
});

test('ragged rows are padded, and a column cannot be called weight', () => {
	const list = recordsToLookup([['Weight', '', 'name'], ['1'], ['2', 'b', 'c', 'd']], true, { kind: 'equal' });
	assert.deepEqual(list.columns, ['Weight_2', 'column_2', 'name', 'column_4']);
	assert.deepEqual(list.rows.map((row) => row.values), [['1', '', '', ''], ['2', 'b', 'c', 'd']]);
});

test('an imported list survives being written and read', () => {
	const built = recordsToLookup([['code', 'name'], ['DE', 'Deutsch"land'], ['AT', 'Öster;reich']], true, { kind: 'equal' });
	const list = { ...createEmptyLookup('laender'), ...built };
	assert.deepEqual(parseLookupText(serializeLookup(list)), list);
});

test('appending matches columns by name and adds the ones that are new', () => {
	const list = { ...createEmptyLookup('laender'), columns: ['code', 'name'], rows: [{ values: ['DE', 'Germany'], weight: '100' }] };
	const appended = appendToLookup(list, { columns: ['NAME', 'currency', 'code'], rows: [{ values: ['Austria', 'EUR', 'AT'], weight: '' }] });
	assert.deepEqual(appended.columns, ['code', 'name', 'currency']);
	assert.deepEqual(appended.rows, [
		{ values: ['DE', 'Germany', ''], weight: '100' },
		{ values: ['AT', 'Austria', 'EUR'], weight: '' },
	]);
	assert.equal(appended.name, 'laender');
});
