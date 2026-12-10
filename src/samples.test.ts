import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseTableText, serializeTable } from './table/toml';
import { parseSetText, serializeSet } from './setop/toml';
import { parseProjectText, serializeProject } from './project/toml';
import { parseLookupText, serializeLookup } from './lookup/csv';
import { parseGeneratorText, serializeGenerator } from './generator/toml';
import { parseFileGeneratorText, serializeFileGenerator } from './filegen/toml';

// Every sample file must survive parse -> serialize byte for byte: the editors
// rewrite the whole document on each change, so a serializer that reorders,
// drops or reformats anything would show up as a diff in every file a user
// merely opens and touches.

/** Parse and serialize per file extension — the pair each editor uses. */
const ROUND_TRIPS: Record<string, (text: string) => string> = {
	'.td': (text) => serializeTable(parseTableText(text)),
	'.tdset': (text) => serializeSet(parseSetText(text)),
	'.tdproject': (text) => serializeProject(parseProjectText(text)),
	'.lkp': (text) => serializeLookup(parseLookupText(text)),
	'.tdgen': (text) => serializeGenerator(parseGeneratorText(text)),
	'.filegen': (text) => serializeFileGenerator(parseFileGeneratorText(text)),
};

/** All sample files with a Datenschmiede extension, relative to the workspace root (generated output excluded). */
function sampleFiles(): string[] {
	return (readdirSync('samples', { recursive: true }) as string[])
		.map((entry) => join('samples', entry).replace(/\\/g, '/'))
		.filter((file) => !file.startsWith('samples/output/'))
		.filter((file) => Object.keys(ROUND_TRIPS).some((extension) => file.endsWith(extension)))
		.sort();
}

/** The extension that decides which serializer a file belongs to (`.tdproject` and `.tdset` before `.td`). */
function extensionOf(file: string): string {
	return Object.keys(ROUND_TRIPS)
		.sort((a, b) => b.length - a.length)
		.find((extension) => file.endsWith(extension)) as string;
}

test('the samples folder holds files of all six types', () => {
	const found = new Set(sampleFiles().map(extensionOf));
	assert.deepEqual([...found].sort(), Object.keys(ROUND_TRIPS).sort());
});

for (const file of sampleFiles()) {
	test(`${file} survives parse and serialize unchanged`, () => {
		// Git may check the file out with CRLF; the serializers always write LF.
		const text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
		assert.equal(ROUND_TRIPS[extensionOf(file)](text), text);
	});
}
