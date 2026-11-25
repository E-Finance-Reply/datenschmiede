import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TokenizerOptions, tokenize, unquoteIdentifier } from './tokenizer';

/** The tokens of a text as `kind:text`, compact enough to state a whole line as a list. */
function brief(text: string, options?: TokenizerOptions): string[] {
	return tokenize(text, options).map((token) => `${token.kind}:${token.text}`);
}

const MYSQL: TokenizerOptions = { hashComments: true, backslashEscapes: true };
const BIGQUERY: TokenizerOptions = { hashComments: true, backslashEscapes: true, tripleQuotes: true };

const CASES: [name: string, text: string, options: TokenizerOptions | undefined, expected: string[]][] = [
	[
		'words, numbers and punctuation',
		'CREATE TABLE t (id INT, x NUMERIC(10,2));',
		undefined,
		[
			'word:CREATE',
			'word:TABLE',
			'word:t',
			'punct:(',
			'word:id',
			'word:INT',
			'punct:,',
			'word:x',
			'word:NUMERIC',
			'punct:(',
			'number:10',
			'punct:,',
			'number:2',
			'punct:)',
			'punct:)',
			'punct:;',
		],
	],
	['a line comment with ; and ) in it', 'a -- no; end)\nb', undefined, ['word:a', 'word:b']],
	['a line comment without a blank behind the dashes', 'a --b\nc', undefined, ['word:a', 'word:c']],
	['a block comment with ; and ) in it', 'a /* no; end)\n more */ b', undefined, ['word:a', 'word:b']],
	['a block comment that is never closed', 'a /* open', undefined, ['word:a']],
	['a hash comment where the dialect has them', 'a # no; end)\nb', MYSQL, ['word:a', 'word:b']],
	['a hash comment directly behind punctuation and a number', 'a,#x\n5#y\nb', MYSQL, ['word:a', 'punct:,', 'number:5', 'word:b']],
	['a hash that continues a name, even where the dialect has hash comments', 'emp# NUMBER, # the number\nb', MYSQL, ['word:emp#', 'word:NUMBER', 'punct:,', 'word:b']],
	['a hash as part of a name where it has not', 'CREATE TABLE #temp', undefined, ['word:CREATE', 'word:TABLE', 'word:#temp']],
	["a string with ; and ) and a doubled quote", "x 'it''s; a)' y", undefined, ['word:x', "string:'it''s; a)'", 'word:y']],
	['a string that ends with a backslash, read as standard SQL', "'C:\\', 'b'", undefined, ["string:'C:\\'", 'punct:,', "string:'b'"]],
	['a backslash that shields a quote, read as MySQL', "'a\\'b', 'c'", MYSQL, ["string:'a\\'b'", 'punct:,', "string:'c'"]],
	['an escaped backslash at the end of a string, read as MySQL', "'C:\\\\', 'b'", MYSQL, ["string:'C:\\\\'", 'punct:,', "string:'b'"]],
	['a national string', "N'süß' x", undefined, ["string:N'süß'", 'word:x']],
	['an escape string, whose backslash shields a quote in every dialect', "E'a\\'b' x", undefined, ["string:E'a\\'b'", 'word:x']],
	['a hex string and a bit string', "X'0F' b'01'", undefined, ["string:X'0F'", "string:b'01'"]],
	['a word that only ends like a prefix', "then'x'", undefined, ['word:then', "string:'x'"]],
	['a dollar-quoted string', 'AS $$ a; b) $$ LANGUAGE', undefined, ['word:AS', 'string:$$ a; b) $$', 'word:LANGUAGE']],
	['a dollar-quoted string with a tag', '$fn$ a $$ b $fn$ x', undefined, ['string:$fn$ a $$ b $fn$', 'word:x']],
	['a dollar that opens nothing', 'a = $1 AND $action', undefined, ['word:a', 'punct:=', 'word:$1', 'word:AND', 'word:$action']],
	['a triple-quoted string', 'x = """a "quoted"\n b"""', BIGQUERY, ['word:x', 'punct:=', 'string:"""a "quoted"\n b"""']],
	["a triple-quoted string in single quotes", "'''it's'''", BIGQUERY, ["string:'''it's'''"]],
	['three single quotes read as standard SQL', "'''a''' b", undefined, ["string:'''a'''", 'word:b']],
	['a raw string in double quotes', 'r"a\\"b" x', BIGQUERY, ['string:r"a\\"b"', 'word:x']],
	['a raw bytes string', "RB'\\x00' x", BIGQUERY, ["string:RB'\\x00'", 'word:x']],
	['a double-quoted name with a doubled quote', '"a ""b"" c" x', undefined, ['quoted:"a ""b"" c"', 'word:x']],
	['a double-quoted string with an escaped quote, read as BigQuery', '"a \\"b\\" c" x', BIGQUERY, ['quoted:"a \\"b\\" c"', 'word:x']],
	['a backtick name', '`order``s`.`a.b`', undefined, ['quoted:`order``s`', 'punct:.', 'quoted:`a.b`']],
	['square brackets as punctuation', '[dbo].[Orders]', undefined, ['punct:[', 'word:dbo', 'punct:]', 'punct:.', 'punct:[', 'word:Orders', 'punct:]']],
	['an array type', 'INT[]', undefined, ['word:INT', 'punct:[', 'punct:]']],
	['a cast in one piece', "'1'::int", undefined, ["string:'1'", 'punct:::', 'word:int']],
	['nested type brackets one by one', 'ARRAY<ARRAY<INT>>', undefined, ['word:ARRAY', 'punct:<', 'word:ARRAY', 'punct:<', 'word:INT', 'punct:>', 'punct:>']],
	['numbers', '1 1.5 1e5 2.5E-3 0x1F', undefined, ['number:1', 'number:1.5', 'number:1e5', 'number:2.5E-3', 'number:0x1F']],
	['a number in front of a dot that is no decimal point', '1.a', undefined, ['number:1', 'punct:.', 'word:a']],
	['a name that begins with digits', '2fa_enabled INT', undefined, ['word:2fa_enabled', 'word:INT']],
	['names with @ and non-ASCII letters', '@name = größe_€', undefined, ['word:@name', 'punct:=', 'word:größe_', 'punct:€']],
	['a byte order mark and a non-breaking space', '\ufeffid\u00a0INT', undefined, ['word:id', 'word:INT']],
	[
		'the rows of COPY … FROM stdin as no tokens at all',
		"COPY t (a, b) FROM stdin;\n1\tit's; a (row\n2\t\\N\n\\.\n\nSELECT 1;",
		undefined,
		['word:COPY', 'word:t', 'punct:(', 'word:a', 'punct:,', 'word:b', 'punct:)', 'word:FROM', 'word:stdin', 'punct:;', 'word:SELECT', 'number:1', 'punct:;'],
	],
	['rows of a COPY that never end as what they look like', 'COPY t FROM stdin;\n1\ta', undefined, ['word:COPY', 'word:t', 'word:FROM', 'word:stdin', 'punct:;', 'number:1', 'word:a']],
	['a string that is never closed', "a 'open; b", undefined, ['word:a', "string:'open; b"]],
	['a quoted name that is never closed', 'a "open b', undefined, ['word:a', 'quoted:"open b']],
	['nothing', ' \n\t ', undefined, []],
];

for (const [name, text, options, expected] of CASES) {
	test(`tokenize reads ${name}`, () => {
		assert.deepEqual(brief(text, options), expected);
	});
}

test('every token knows where it starts', () => {
	const text = "a  'b c'\n\t[d]";
	for (const token of tokenize(text)) {
		assert.equal(text.slice(token.start, token.start + token.text.length), token.text);
	}
	assert.deepEqual(
		tokenize(text).map((token) => token.start),
		[0, 3, 10, 11, 12],
	);
});

const LINE_STARTS: [name: string, text: string, expected: boolean[]][] = [
	['the first token of every line', 'a b\nGO\n  c d', [true, false, true, true, false]],
	['the token behind a comment that spans lines', 'a /* x\n y */ GO', [true, true]],
	['not the token behind a comment within its line', 'a /* x */ GO', [true, false]],
	['the token behind a comment that fills the start of the line', 'a\n/* x */ GO', [true, true]],
	['not the token behind a string that spans lines', "'a\nb' GO", [true, false]],
	['the token behind a line comment', 'a -- x\nGO', [true, true]],
];

for (const [name, text, expected] of LINE_STARTS) {
	test(`a line starts with ${name}`, () => {
		assert.deepEqual(
			tokenize(text).map((token) => token.lineStart),
			expected,
		);
	});
}

const IDENTIFIERS: [text: string, expected: string][] = [
	['"Order"', 'Order'],
	['"a ""b"" c"', 'a "b" c'],
	['`order``s`', 'order`s'],
	['`proj.ds.t`', 'proj.ds.t'],
	['""', ''],
	['"open', 'open'],
];

for (const [text, expected] of IDENTIFIERS) {
	test(`unquoteIdentifier(${text}) is ${JSON.stringify(expected)}`, () => {
		assert.equal(unquoteIdentifier(text), expected);
	});
}
