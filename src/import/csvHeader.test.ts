import { test } from 'node:test';
import assert from 'node:assert/strict';
import { csvHeaderToDraftTable, guessType, readCsvShape } from './csvHeader';

const bytes = (text: string) => new TextEncoder().encode(text);

const TYPE_CASES: [name: string, values: string[], expected: ReturnType<typeof guessType>][] = [
	['whole numbers', ['1', '-20', '+3', '0'], { type: 'integer' }],
	['numbers with a leading zero are codes', ['00123', '04711'], { type: 'string' }],
	['a decimal point, same decimals everywhere', ['1.50', '20.00'], { type: 'decimal', decimal: '.' }],
	['a decimal comma', ['1,50', '20,00', '3,25'], { type: 'decimal', decimal: ',' }],
	['varying decimals', ['1.5', '2.125', '3'], { type: 'float', decimal: '.' }],
	['many decimals', ['0.123456', '1.654321'], { type: 'float', decimal: '.' }],
	['truth values in words', ['true', 'FALSE', 'True'], { type: 'boolean' }],
	['German truth values', ['ja', 'nein', 'Ja'], { type: 'boolean' }],
	['0 and 1 are numbers', ['0', '1', '1'], { type: 'integer' }],
	['ISO dates', ['2026-01-31', '2025-12-01'], { type: 'date', dateFormat: '%Y-%m-%d' }],
	['German dates', ['31.01.2026', '01.12.2025'], { type: 'date', dateFormat: '%d.%m.%Y' }],
	['ISO timestamps', ['2026-01-31 14:30:00', '2026-01-31T08:00:59'], { type: 'datetime', dateFormat: '%Y-%m-%d %H:%M:%S' }],
	['timestamps with a zone', ['2026-01-31T14:30:00Z', '2026-01-31T14:30:00.123+01:00'], { type: 'datetime', dateFormat: '%Y-%m-%d %H:%M:%S' }],
	['German timestamps', ['31.01.2026 14:30'], { type: 'datetime', dateFormat: '%d.%m.%Y %H:%M' }],
	['times of day', ['08:00', '17:45:10'], { type: 'time' }],
	['UUIDs', ['3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b'], { type: 'uuid' }],
	['e-mail addresses', ['a@b.de', 'x.y@example.com'], { type: 'email' }],
	['words', ['Berlin', 'Köln'], { type: 'string' }],
	['one value that does not fit', ['1', '2', 'n/a?'], { type: 'string' }],
	['long text', ['x'.repeat(300)], { type: 'text' }],
	['text with a line break', ['two\nlines'], { type: 'text' }],
	['empty values are skipped', ['', 'NULL', '7', ' '], { type: 'integer' }],
	['nothing but empty values', ['', 'NULL'], { type: 'string' }],
	['no values', [], { type: 'string' }],
];

for (const [name, values, expected] of TYPE_CASES) {
	test(`guessType: ${name}`, () => {
		assert.deepEqual(guessType(values), expected);
	});
}

test('the shape of a German export: semicolons, decimal comma, German dates', () => {
	const shape = readCsvShape(bytes('Kunden-Nr;Umsatz;Seit\nK-1;10,50;01.02.2024\nK-2;7,25;15.03.2025\n'), true);
	assert.equal(shape?.delimiter, ';');
	assert.equal(shape?.encoding, 'utf-8');
	assert.equal(shape?.quoted, false);
	assert.deepEqual(shape?.names, ['Kunden-Nr', 'Umsatz', 'Seit']);
	assert.deepEqual(
		shape?.guesses.map((guess) => guess.type),
		['string', 'decimal', 'date'],
	);
});

test('a file that was cut off loses its last, incomplete line', () => {
	const shape = readCsvShape(bytes('id,qty\n1,5\n2,7\n3,tr'), false);
	assert.deepEqual(
		shape?.guesses.map((guess) => guess.type),
		['integer', 'integer'],
	);
});

test('a file without a first line has no shape', () => {
	assert.equal(readCsvShape(bytes(''), true), null);
	assert.equal(readCsvShape(bytes(';;\n'), true), null);
});

test('the draft table is named after the file and mirrors its format', () => {
	const table = csvHeaderToDraftTable('kunden.csv', bytes('"id";"email";"";"umsatz"\n"1";"a@b.de";"x";"1,50"\n'), true);
	assert.equal(table?.name, 'kunden');
	assert.equal(table?.sourceName, 'kunden.csv');
	assert.deepEqual(
		table?.columns.map((column) => [column.name, column.type, column.sourceName]),
		[
			['id', 'integer', ''],
			['email', 'email', ''],
			['column_3', 'string', ''],
			['umsatz', 'decimal', ''],
		],
	);
	assert.equal(table?.output?.format, 'csv');
	assert.equal(table?.output?.csv.delimiter, ';');
	assert.equal(table?.output?.csv.quoteAll, true);
	assert.equal(table?.output?.csv.decimal, ',');
});

test('the draft keeps names and types, and none of the values', () => {
	const table = csvHeaderToDraftTable('geheim.csv', bytes('name;iban\nGEHEIMNIS-A;GEHEIMNIS-B\n'), true);
	assert.ok(!JSON.stringify(table).includes('GEHEIMNIS'));
});

test('a column whose name says what it holds gets a matching generator', () => {
	const table = csvHeaderToDraftTable('kunden.csv', bytes('vorname;ort\nAnna;Kiel\n'), true);
	assert.deepEqual(
		table?.columns.map((column) => column.generator?.params.provider),
		['first_name', 'city'],
	);
});
