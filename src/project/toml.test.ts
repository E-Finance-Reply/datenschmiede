import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findLegacyChainsLine, findProjectKeyLine, findTableLineInfo, parseProjectText, serializeProject } from './toml';
import { createEmptyProject } from './model';

test('an empty file is an empty project', () => {
	assert.deepEqual(parseProjectText('  \n'), createEmptyProject());
});

test('a fixed count is written as a number, a range as a string', () => {
	const project = createEmptyProject('p');
	project.tables = [
		{ path: 'a.td', records: '100' },
		{ path: 'b.td', records: '1..3' },
		{ path: 'c.td' },
	];
	const text = serializeProject(project);
	assert.match(text, /path = "a\.td"\nrecords = 100\n/);
	assert.match(text, /path = "b\.td"\nrecords = "1\.\.3"\n/);
	assert.match(text, /path = "c\.td"\n$/);
	assert.deepEqual(parseProjectText(text).tables, project.tables);
});

test('a count that is no TOML integer stays readable as a string', () => {
	const project = createEmptyProject('p');
	project.tables = [{ path: 'a.td', records: '9007199254740992' }];
	const text = serializeProject(project);
	assert.match(text, /records = "9007199254740992"/);
	// The file still parses, and the value reaches validation unchanged.
	assert.equal(parseProjectText(text).tables[0].records, '9007199254740992');
});

test('an invalid record value is kept as text for validation', () => {
	const project = parseProjectText('name = "p"\n\n[[tables]]\npath = "a.td"\nrecords = "many"\n');
	assert.equal(project.tables[0].records, 'many');
});

test('a tables entry without a path is skipped', () => {
	const project = parseProjectText('name = "p"\n\n[[tables]]\nrecords = 5\n\n[[tables]]\npath = "b.td"\n');
	assert.deepEqual(project.tables, [{ path: 'b.td' }]);
});

test('optional keys are only written when set', () => {
	const text = serializeProject(createEmptyProject('p'));
	assert.equal(text, '# Datenschmiede Testdatenprojekt\nname = "p"\ndescription = ""\n');
});

test('seed and reference date are written only when set', () => {
	const project = { ...createEmptyProject('p'), seed: '42', referenceDate: '2026-01-31 14:30' };
	const text = serializeProject(project);
	assert.match(text, /\nseed = 42\nreference_date = "2026-01-31 14:30"\n/);
	const read = parseProjectText(text);
	assert.equal(read.seed, '42');
	assert.equal(read.referenceDate, '2026-01-31 14:30');
});

test('a seed that is no number is kept as text for validation', () => {
	const project = { ...createEmptyProject('p'), seed: 'abc' };
	const text = serializeProject(project);
	assert.match(text, /\nseed = "abc"\n/);
	assert.equal(parseProjectText(text).seed, 'abc');
});

test('a hand-written bare TOML date is read as a reference date', () => {
	assert.equal(parseProjectText('name = "p"\nreference_date = 2026-01-31\n').referenceDate, '2026-01-31');
});

test('a project from a form that does not know seed and reference date is still written', () => {
	const project = { name: 'p', description: '', python: null, outputPath: '', requirements: '', tables: [] };
	// The webview hands the project over as plain JSON, without these fields.
	const text = serializeProject(project as unknown as Parameters<typeof serializeProject>[0]);
	assert.equal(text, '# Datenschmiede Testdatenprojekt\nname = "p"\ndescription = ""\n');
});

test('the line of a project setting is found before the first section only', () => {
	const text = 'name = "p"\nseed = 7\n\n[[tables]]\npath = "a.td"\nreference_date = "x"\n';
	assert.equal(findProjectKeyLine(text, 'seed'), 1);
	assert.equal(findProjectKeyLine(text, 'reference_date'), null);
});

test('line info is keyed by path', () => {
	const text = 'name = "p"\n\n[[tables]]\npath = "a.td"\n\n[[tables]]\npath = \'b.td\'\nrecords = 1\n';
	const info = findTableLineInfo(text);
	assert.deepEqual(info.get('a.td'), { tablesLine: 2, pathLine: 3 });
	assert.deepEqual(info.get('b.td'), { tablesLine: 5, pathLine: 6 });
});

// Link chains are gone: what a project still carries of them is not read.

const LEGACY_CHAINS_TEXT = [
	'name = "p"',
	'',
	'[[tables]]',
	'path = "a.td"',
	'records = 100',
	'',
	'[[chains]]',
	'name = "Money loop"',
	'records = 25',
	'',
	'[[chains.steps]]',
	'table = "bank.accounts"',
	'conditions = [',
	'\t{ column = "kind", operator = "=", value = "private" },',
	']',
	'',
	'[[chains.steps]]',
	'table = "bank.transfers"',
	'link = { table = "bank.transfers", column = "from_account" }',
	'',
	'[[chains]]',
	'name = "By name"',
	'records = 3',
	'',
].join('\n');

test('a project that still has chains is read without them, and written without them', () => {
	const project = parseProjectText(LEGACY_CHAINS_TEXT);
	const expected = createEmptyProject('p');
	expected.tables = [{ path: 'a.td', records: '100' }];
	assert.deepEqual(project, expected);
	assert.equal(serializeProject(project), serializeProject(expected));
	assert.ok(!serializeProject(project).includes('chains'));
});

test('the line of the first chains entry is found, and none where a project has none', () => {
	assert.equal(findLegacyChainsLine(LEGACY_CHAINS_TEXT), 6);
	// Also in a file with Windows line endings, and written with spaces.
	assert.equal(findLegacyChainsLine('name = "p"\r\n\r\n [[ chains ]]\r\nname = "x"\r\n'), 2);
	assert.equal(findLegacyChainsLine('name = "p"\n\n[[tables]]\npath = "chains.td"\n'), null);
	assert.equal(findLegacyChainsLine(''), null);
});
