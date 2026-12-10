import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildProjectChainOptions, buildProjectChainProblems } from './chainsView';
import { ChainSource } from './chains';
import { ProjectChain, createEmptyProject } from './model';
import { ALL, CARD_RING, LOOP, chain, step } from '../chain/testing';

// What the chains tab of the project editor is handed: the chains to choose from, and the problems of the selected ones.

const LOOP_FILE: ChainSource = { relativePath: 'chains/loop.tdchain', name: 'Money loop', chain: { ...LOOP, description: ' Follows the money. ' } };
const RING_FILE: ChainSource = { relativePath: 'chains/ring.tdchain', name: 'Card ring', chain: CARD_RING };

function project(chains: ProjectChain[], paths = ALL.map((entry) => entry.relativePath)) {
	return { ...createEmptyProject('Bank'), tables: paths.map((path) => ({ path, records: '10' })), chains };
}

test('the chains of the workspace are offered by name, each with the tables of its steps', () => {
	const unfinished: ChainSource = { relativePath: 'new.tdchain', name: 'new', chain: chain('', [step(''), step(' bank.cards ')]) };
	assert.deepEqual(buildProjectChainOptions([LOOP_FILE, unfinished, RING_FILE]), [
		{ name: 'Card ring', path: 'chains/ring.tdchain', steps: ['bank.customers', 'bank.cards', 'bank.customers', 'bank.cards'], description: '' },
		{ name: 'Money loop', path: 'chains/loop.tdchain', steps: ['bank.accounts', 'bank.transfers', 'bank.accounts'], description: 'Follows the money.' },
		{ name: 'new', path: 'new.tdchain', steps: ['', 'bank.cards'], description: '' },
	]);
});

test('a file that cannot be read is not offered, and of two files with the same name only the first', () => {
	const unreadable: ChainSource = { relativePath: 'broken.tdchain', name: 'broken', chain: null };
	const copy: ChainSource = { ...LOOP_FILE, relativePath: 'copy/loop.tdchain' };
	assert.deepEqual(
		buildProjectChainOptions([unreadable, LOOP_FILE, copy]).map((option) => option.path),
		['chains/loop.tdchain'],
	);
});

test('the problems of the selected chains arrive placed and worded like in the Problems view', () => {
	const broken: ChainSource = { relativePath: 'chains/broken.tdchain', name: 'Broken', chain: chain('Broken', [step('bank.accounts'), step('bank.transfers')]) };
	const selected = project(
		[
			{ name: 'Money loop', records: '5' },
			{ name: 'Card ring', records: 'many' },
			{ name: 'Gone', records: '1' },
			{ name: 'Broken', records: '1' },
			{ name: ' ', records: '' },
		],
		['accounts.td', 'transfers.td', 'customers.td'],
	);
	const problems = buildProjectChainProblems(selected, [LOOP_FILE, RING_FILE, broken], ALL);
	assert.deepEqual(problems, [
		{ chain: 1, kind: 'chain-records-invalid', message: 'Chain "Card ring": "many" is not a number of chains — use a whole number from 1 on.' },
		{
			chain: 1,
			kind: 'chain-table-not-in-project',
			message: 'Chain "Card ring", step 2: table "bank.cards" is not part of this project, so a run would not generate it. Select it on the Tables tab.',
		},
		{ chain: 2, kind: 'chain-not-found', message: 'Chain "Gone" was not found. It may have been deleted or renamed.' },
		{ chain: 3, kind: 'chain-invalid', message: 'Chain "Broken" cannot be created: its definition has problems (see chains/broken.tdchain).' },
		{ chain: 4, kind: 'chain-records-missing', message: 'Chain "#5" has no number of chains to create.' },
		{ chain: 4, kind: 'chain-name-missing', message: 'Chain #5 of this project has no name, so it is not known which chain is meant.' },
	]);
});

test('a chain that is still written into the project is said to have to move', () => {
	const problems = buildProjectChainProblems(project([{ name: 'Old', records: '2', steps: [step('bank.accounts')] }]), [], ALL);
	assert.deepEqual(problems.map((problem) => problem.kind), ['chain-inline']);
	assert.match(problems[0].message, /^Chain "Old" is still written into the project\./);
});

test('a project without chains has no problems with them', () => {
	assert.deepEqual(buildProjectChainProblems(project([]), [LOOP_FILE], ALL), []);
	assert.deepEqual(buildProjectChainProblems(createEmptyProject('Bank'), [], []), []);
});
