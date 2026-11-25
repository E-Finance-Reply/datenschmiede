import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeBytes, detectDelimiter, parseDelimited, uniqueHeaderNames } from './delimited';

const DELIMITER_CASES: [name: string, text: string, expected: string][] = [
	['semicolons', 'a;b;c\n1;2;3\n', ';'],
	['commas', 'a,b,c\n1,2,3\n', ','],
	['tabs', 'a\tb\tc\n1\t2\t3\n', '\t'],
	['pipes', 'a|b|c\n1|2|3\n', '|'],
	['a comma inside quotes does not count', '"a,b";c\n"1,2";3\n', ';'],
	['decimal commas beside semicolons', 'price;qty\n1,50;2\n2,75;3\n', ';'],
	['a single column', 'name\nx\ny\n', ','],
	['nothing at all', '', ','],
	['the consistent one wins over the frequent one', 'a;b\n"x, y, z";1\nq, r;2\n', ';'],
];

for (const [name, text, expected] of DELIMITER_CASES) {
	test(`detectDelimiter: ${name}`, () => {
		assert.equal(detectDelimiter(text), expected);
	});
}

const PARSE_CASES: [name: string, text: string, delimiter: string, expected: string[][]][] = [
	['plain rows', 'a;b\n1;2\n', ';', [['a', 'b'], ['1', '2']]],
	['a last line without a line break', 'a,b\n1,2', ',', [['a', 'b'], ['1', '2']]],
	['Windows line endings', 'a,b\r\n1,2\r\n', ',', [['a', 'b'], ['1', '2']]],
	['old Mac line endings', 'a,b\r1,2\r', ',', [['a', 'b'], ['1', '2']]],
	['empty lines are skipped', 'a\n\n\nb\n', ',', [['a'], ['b']]],
	['empty fields stay', 'a;;c\n;;\n', ';', [['a', '', 'c'], ['', '', '']]],
	['a quoted delimiter', '"a;b";c\n', ';', [['a;b', 'c']]],
	['a doubled quote', '"say ""hi""";x\n', ';', [['say "hi"', 'x']]],
	['a line break inside quotes', '"two\nlines";x\ny;z\n', ';', [['two\nlines', 'x'], ['y', 'z']]],
	['an empty quoted field is a field', '""\n', ',', [['']]],
	['a quote in the middle of a value is a character', 'a "b" c,d\n', ',', [['a "b" c', 'd']]],
	['text after a closing quote is kept', '"a"b,c\n', ',', [['ab', 'c']]],
	['a missing closing quote ends with the text', 'a,"b\nc', ',', [['a', 'b\nc']]],
	['a tab-separated row from a spreadsheet', 'DE\tGermany\t40\n', '\t', [['DE', 'Germany', '40']]],
];

for (const [name, text, delimiter, expected] of PARSE_CASES) {
	test(`parseDelimited: ${name}`, () => {
		assert.deepEqual(parseDelimited(text, delimiter), expected);
	});
}

test('parseDelimited stops after the records asked for', () => {
	assert.deepEqual(parseDelimited('a\nb\nc\nd\n', ',', 2), [['a'], ['b']]);
});

const HEADER_CASES: [name: string, header: string[], expected: string[]][] = [
	['names as they are', ['id', 'name'], ['id', 'name']],
	['trimmed', [' id ', 'name\t'], ['id', 'name']],
	['an empty one gets its position', ['id', '', ' '], ['id', 'column_2', 'column_3']],
	['a repeated one is numbered', ['a', 'a', 'a'], ['a', 'a_2', 'a_3']],
	['repetition ignores case', ['Name', 'name'], ['Name', 'name_2']],
	['a number that is taken is skipped', ['a', 'a_2', 'a'], ['a', 'a_2', 'a_3']],
];

for (const [name, header, expected] of HEADER_CASES) {
	test(`uniqueHeaderNames: ${name}`, () => {
		assert.deepEqual(uniqueHeaderNames(header), expected);
	});
}

test('decodeBytes reads UTF-8', () => {
	assert.deepEqual(decodeBytes(new TextEncoder().encode('größe;€')), { text: 'größe;€', encoding: 'utf-8' });
});

test('decodeBytes drops the byte order mark of UTF-8', () => {
	const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('id;name')]);
	assert.deepEqual(decodeBytes(bytes), { text: 'id;name', encoding: 'utf-8-sig' });
});

test('decodeBytes reads UTF-16 with a byte order mark', () => {
	const bytes = new Uint8Array([0xff, 0xfe, 0x69, 0x00, 0x64, 0x00]);
	assert.deepEqual(decodeBytes(bytes), { text: 'id', encoding: 'utf-16le' });
});

test('decodeBytes falls back to Windows-1252 for bytes that are no UTF-8', () => {
	// "Größe" as Excel on a German Windows saves it.
	const bytes = new Uint8Array([0x47, 0x72, 0xf6, 0xdf, 0x65]);
	assert.deepEqual(decodeBytes(bytes), { text: 'Größe', encoding: 'cp1252' });
});
