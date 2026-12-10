import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findChainLines, findProjectKeyLine, findTableLineInfo, parseProjectText, serializeProject } from './toml';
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

// The chains a project selects (see ProjectChain in project/model.ts).

const CHAIN_TEXT = ['', '[[chains]]', 'name = "Money loop"', 'records = 25', '', '[[chains]]', 'name = ""', 'records = "many"', ''].join('\n');

test('the selected chains are written block by block after the tables, and read back as they were', () => {
	const project = createEmptyProject('p');
	project.tables = [{ path: 'a.td', records: '100' }];
	project.chains = [
		{ name: 'Money loop', records: '25' },
		// What is no number stays as typed, for validation to report; an entry without a name is kept.
		{ name: '', records: 'many' },
	];
	const text = serializeProject(project);
	assert.ok(text.endsWith(`path = "a.td"\nrecords = 100\n${CHAIN_TEXT}`), text);
	assert.deepEqual(parseProjectText(text), project);
});

test('a project without chains is written as before, and has none when read', () => {
	const project = createEmptyProject('p');
	project.tables = [{ path: 'a.td', records: '100' }];
	const text = serializeProject({ ...project, chains: [] });
	assert.equal(text, serializeProject(project));
	assert.ok(!text.includes('chains'));
	assert.equal(parseProjectText(text).chains, undefined);
});

test('the lines of the selected chains are found in text order', () => {
	const text = `name = "p"\n${CHAIN_TEXT}`;
	const lines = text.split('\n');
	assert.deepEqual(findChainLines(text).map((line) => [lines[line], lines[line + 1]]), [
		['[[chains]]', 'name = "Money loop"'],
		['[[chains]]', 'name = ""'],
	]);
});

test('an entry written by hand is read leniently', () => {
	const project = parseProjectText('[[chains]]\nname = " Money loop "\nrecords = "3"\n\n[[chains]]\nrecords = 2.5\n\n[[chains]]\nname = 7\n');
	assert.deepEqual(project.chains, [
		{ name: 'Money loop', records: '3' },
		{ name: '', records: '2.5' },
		{ name: '', records: '' },
	]);
});

// From before chains were files of their own: a chain written into the project.

const INLINE_TEXT = [
	'',
	'[[chains]]',
	'name = "Money loop"',
	'records = 25',
	'',
	'[[chains.steps]]',
	'table = "bank.accounts"',
	'conditions = [',
	'\t{ column = "kind", operator = "=", value = "private" },',
	'\t{ column = "country", operator = "in", value = "DE, AT" },',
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

test('a chain that is still written into the project keeps its steps, next to the ones selected by name', () => {
	const project = parseProjectText(`name = "p"\n${INLINE_TEXT}`);
	assert.deepEqual(project.chains, [
		{
			name: 'Money loop',
			records: '25',
			steps: [
				{ table: 'bank.accounts', conditions: [{ column: 'kind', operator: '=', value: 'private' }, { column: 'country', operator: 'in', value: 'DE, AT' }] },
				{ table: 'bank.transfers', link: { table: 'bank.transfers', column: 'from_account' }, conditions: [] },
			],
		},
		{ name: 'By name', records: '3' },
	]);
	// Written back as it was: nothing is lost by opening and saving such a project.
	assert.ok(serializeProject(project).endsWith(INLINE_TEXT), serializeProject(project));
	assert.deepEqual(findChainLines(`name = "p"\n${INLINE_TEXT}`), [2, 17]);
});
