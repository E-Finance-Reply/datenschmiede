import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chainFileName, chainNameOf, createEmptyChain } from './model';
import { findStepLines, parseChainText, serializeChain } from './toml';
import { LOOP } from './testing';

// The text of a `.tdchain` file.

const LOOP_TEXT = `# Datenschmiede Verknüpfungskette
name = "Money loop"
description = ""

[[steps]]
table = "bank.accounts"
conditions = [
\t{ column = "kind", operator = "=", value = "private" },
]

[[steps]]
table = "bank.transfers"
link = { table = "bank.transfers", column = "from_account" }
conditions = [
\t{ column = "amount", operator = ">", value = "10000" },
]

[[steps]]
table = "bank.accounts"
link = { table = "bank.transfers", column = "to_account" }
conditions = [
\t{ column = "country", operator = "=", value = "KY" },
]
`;

test('a chain is written as a lean, fixed text and read back unchanged', () => {
	assert.equal(serializeChain(LOOP), LOOP_TEXT);
	assert.deepEqual(parseChainText(LOOP_TEXT), LOOP);
	assert.equal(serializeChain(parseChainText(LOOP_TEXT)), LOOP_TEXT);
});

test('a description keeps its lines, and a new chain starts with its first step', () => {
	const chain = { ...createEmptyChain('Fresh'), description: 'First line.\n\nWith "quotes" and a \\ backslash.' };
	assert.deepEqual(parseChainText(serializeChain(chain)), chain);
	assert.deepEqual(createEmptyChain().steps, [{ table: '', conditions: [] }]);
});

test('an empty file is a chain without a name and without steps', () => {
	assert.deepEqual(parseChainText(''), { name: '', description: '', steps: [] });
	assert.deepEqual(parseChainText('  \n'), { name: '', description: '', steps: [] });
});

test('what was written by hand is read leniently, and every step keeps its place', () => {
	const chain = parseChainText(`name = 7
[[steps]]
[[steps]]
table = " bank.accounts "
link = { table = " bank.transfers " }
conditions = "none"
[[steps]]
table = "bank.transfers"
link = "x"
`);
	assert.deepEqual(chain, {
		name: '',
		description: '',
		steps: [
			{ table: '', conditions: [] },
			{ table: 'bank.accounts', link: { table: 'bank.transfers', column: '' }, conditions: [] },
			{ table: 'bank.transfers', conditions: [] },
		],
	});
});

test('the line of every step is found in the text', () => {
	assert.deepEqual(findStepLines(LOOP_TEXT), [4, 10, 17]);
	assert.deepEqual(findStepLines('name = "x"\n'), []);
});

test('a chain is called by its name, or by its file where it has none', () => {
	assert.equal(chainNameOf({ name: ' Money loop ' }, 'chains/loop.tdchain'), 'Money loop');
	assert.equal(chainNameOf({ name: '  ' }, 'chains/loop.tdchain'), 'loop');
	assert.equal(chainFileName('chains\\Money loop.TDCHAIN'), 'Money loop');
});
