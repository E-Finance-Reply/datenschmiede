import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateFileGenerator } from './validation';
import { parseFileGeneratorText, serializeFileGenerator } from './toml';
import { createEmptyFileGeneratorFile } from './model';

/** The kinds reported for a file generator given as TOML text. */
function kinds(text: string): string[] {
	return validateFileGenerator(parseFileGeneratorText(text), text).map((issue) => `${issue.key}:${issue.kind}`);
}

/** A complete file generator as the editor writes it, with single lines replaced. */
function fileText(replace: Record<string, string> = {}): string {
	let text = serializeFileGenerator({ ...createEmptyFileGeneratorFile('report'), extension: 'rep' });
	for (const [line, replacement] of Object.entries(replace)) {
		assert.ok(text.includes(line), `the file holds the line ${line}`);
		text = text.replace(line, replacement);
	}
	return text;
}

test('a new file generator has nothing to report', () => {
	assert.deepEqual(kinds(fileText()), []);
});

const CASES: [name: string, replace: Record<string, string>, expected: string[]][] = [
	['no name', { 'name = "report"': 'name = " "' }, ['name:filegen-missing-name']],
	['an unknown structure', { 'structure = "none"': 'structure = "yaml"' }, ['structure:filegen-structure-invalid']],
	['a structure in upper case', { 'structure = "none"': 'structure = "JSON"' }, []],
	['an extension with a path in it', { 'extension = "rep"': 'extension = "a/b"' }, ['extension:filegen-extension-invalid']],
	['an extension of dots only', { 'extension = "rep"': 'extension = ".."' }, ['extension:filegen-extension-invalid']],
	['an extension with a leading dot', { 'extension = "rep"': 'extension = ".rep"' }, []],
	['a double extension', { 'extension = "rep"': 'extension = "tar.gz"' }, []],
];

for (const [name, replace, expected] of CASES) {
	test(`${name} reports ${JSON.stringify(expected)}`, () => {
		assert.deepEqual(kinds(fileText(replace)), expected);
	});
}

test('a write method without code is reported', () => {
	const file = { ...createEmptyFileGeneratorFile('report'), code: { parameters: '', write: '  \n', scratch: '' } };
	assert.deepEqual(
		validateFileGenerator(file, serializeFileGenerator(file)).map((issue) => issue.kind),
		['filegen-empty-write'],
	);
});
