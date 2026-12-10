import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChainSource, ProjectChainIssue, buildChainGroups, chainRecordsByTable, chainTablePaths, chainTitle, chainsByName, validateProjectChains } from './chains';
import { Project, ProjectChain, createEmptyProject } from './model';
import { Chain } from '../chain/model';
import { ALL, CARD_RING, LOOP, chain, step } from '../chain/testing';

// The chains a project selects, read against the chain files and the tables of the workspace.

function file(defined: Chain, relativePath = `chains/${defined.name}.tdchain`): ChainSource {
	return { relativePath, name: defined.name, chain: defined };
}

const CHAINS = [file(LOOP), file(CARD_RING)];

function project(chains: ProjectChain[], paths = ALL.map((entry) => entry.relativePath)): Project {
	return { ...createEmptyProject('Bank'), tables: paths.map((path) => ({ path, records: '10' })), chains };
}

function kinds(issues: ProjectChainIssue[]): string[] {
	return issues.map((issue) => `${issue.chain}${issue.step === undefined ? '' : `.${issue.step}`}: ${issue.kind}${issue.detail ? ` (${issue.detail})` : ''}`);
}

const LOOP_25 = { name: 'Money loop', records: '25' };

test('a selected chain without problems has none, and one group per step', () => {
	assert.deepEqual(validateProjectChains(project([LOOP_25]), CHAINS, ALL), []);
	const groups = buildChainGroups(project([LOOP_25]), CHAINS, ALL);
	assert.deepEqual(groups.map((group) => [group.id, group.chain, group.step, group.table, group.count]), [
		['chain:0:0', 'Money loop', 1, 'bank.accounts', 25],
		['chain:0:1', 'Money loop', 2, 'bank.transfers', 25],
		['chain:0:2', 'Money loop', 3, 'bank.accounts', 25],
	]);
});

test('the record that carries the foreign key points at the record of the other step, whichever comes first', () => {
	const [first, transfer, last] = buildChainGroups(project([LOOP_25]), CHAINS, ALL);
	// The transfer carries both foreign keys: one to the step before, one to the step after.
	assert.deepEqual(transfer.links, [
		{ column: 'from_account', table: 'bank.accounts', group: 'chain:0:0' },
		{ column: 'to_account', table: 'bank.accounts', group: 'chain:0:2' },
	]);
	assert.deepEqual([first.links, last.links], [[], []]);
	// What they point at is the key of the accounts, which therefore is never left empty there.
	assert.deepEqual([first.keep, transfer.keep, last.keep], [['id'], [], ['id']]);
});

test('the conditions of a foreign key hold for the record a chain makes it point at', () => {
	const [first, , last] = buildChainGroups(project([LOOP_25]), CHAINS, ALL);
	assert.deepEqual(first.conditions, [{ column: 'kind', operator: '=', value: 'private' }]);
	assert.deepEqual(last.conditions, [
		{ column: 'country', operator: '=', value: 'KY' },
		{ column: 'country', operator: '!=', value: 'DE' },
	]);
});

test('a step joined through the foreign key that decides its records takes one of those instead of adding one', () => {
	const selected = project([{ name: 'Card ring', records: '4' }]);
	assert.deepEqual(validateProjectChains(selected, CHAINS, ALL), []);
	const groups = buildChainGroups(selected, CHAINS, ALL);
	assert.deepEqual(groups.map((group) => group.links), [
		[{ column: 'main_card', table: 'bank.cards', group: 'chain:0:1' }],
		[{ column: 'holder', table: 'bank.customers', group: 'chain:0:2' }],
		[{ column: 'main_card', table: 'bank.cards', group: 'chain:0:3' }],
		[],
	]);
	assert.deepEqual(groups.map((group) => group.claim), [null, 'holder', null, null]);
	// The customers get two records per chain, the cards one: the other card is one a customer has anyway.
	assert.deepEqual([...chainRecordsByTable(groups)], [['bank.customers', 8], ['bank.cards', 4]]);
});

test('one chain file serves every project that selects it, each with a count of its own — also twice in one project', () => {
	const twice = project([LOOP_25, { name: 'Card ring', records: '2' }, { name: ' Money loop ', records: '3' }]);
	assert.deepEqual(validateProjectChains(twice, CHAINS, ALL), []);
	assert.deepEqual(
		buildChainGroups(twice, CHAINS, ALL).map((group) => `${group.id} ×${group.count}`),
		['chain:0:0 ×25', 'chain:0:1 ×25', 'chain:0:2 ×25', 'chain:1:0 ×2', 'chain:1:1 ×2', 'chain:1:2 ×2', 'chain:1:3 ×2', 'chain:2:0 ×3', 'chain:2:1 ×3', 'chain:2:2 ×3'],
	);
});

test('a preview creates a handful of chains at most', () => {
	assert.deepEqual(buildChainGroups(project([LOOP_25]), CHAINS, ALL, 20).map((group) => group.count), [20, 20, 20]);
	assert.deepEqual(buildChainGroups(project([{ ...LOOP_25, records: '3' }]), CHAINS, ALL, 20).map((group) => group.count), [3, 3, 3]);
});

test('an entry is called by its name, or by its number', () => {
	assert.equal(chainTitle({ name: ' Money loop ' }, 0), 'Money loop');
	assert.equal(chainTitle({ name: '  ' }, 2), '#3');
});

test('what keeps a selected chain from being created is said entry by entry, and such a chain creates nothing', () => {
	const broken = chain('Broken', [step('bank.accounts'), step('bank.transfers'), step('')]);
	const chains = [...CHAINS, file(broken)];
	const selected = project(
		[
			{ name: 'Money loop', records: '' },
			{ name: 'Money loop', records: 'many' },
			{ name: '', records: '3' },
			{ name: 'Gone', records: '3' },
			{ name: 'Broken', records: '3' },
			{ name: 'Card ring', records: '3' },
			{ name: 'Old', records: '3', steps: [step('bank.accounts')] },
		],
		['accounts.td', 'transfers.td', 'customers.td'],
	);
	const issues = validateProjectChains(selected, chains, ALL);
	assert.deepEqual(kinds(issues), [
		'0: chain-records-missing',
		'1: chain-records-invalid (many)',
		'2: chain-name-missing',
		'3: chain-not-found (Gone)',
		'4: chain-invalid (chains/Broken.tdchain)',
		// Said once per table, at the first step that names it.
		'5.1: chain-table-not-in-project (bank.cards)',
		'6: chain-inline',
	]);
	// The problems of the chain's own definition travel along, for a run to name them.
	assert.deepEqual(issues[4].issues?.map((issue) => `${issue.step}: ${issue.kind}`), ['1: chain-link-missing', '2: chain-table-missing']);
	assert.deepEqual(buildChainGroups(selected, chains, ALL), []);
});

test('a broken entry does not keep the others from being created', () => {
	const groups = buildChainGroups(project([{ name: 'Gone', records: '1' }, LOOP_25]), CHAINS, ALL);
	assert.deepEqual(groups.map((group) => group.id), ['chain:1:0', 'chain:1:1', 'chain:1:2']);
});

test('a chain is found by its name: the first of two files counts, and one that cannot be read defines none', () => {
	const copy = file(chain('Money loop', [step('bank.cards')]), 'copy/loop.tdchain');
	const unreadable: ChainSource = { relativePath: 'broken.tdchain', name: 'Money loop', chain: null };
	const byName = chainsByName([unreadable, ...CHAINS, copy]);
	assert.equal(byName.get('Money loop')?.relativePath, 'chains/Money loop.tdchain');
	assert.deepEqual([...byName.keys()], ['Money loop', 'Card ring']);
	assert.deepEqual(kinds(validateProjectChains(project([LOOP_25]), [unreadable], ALL)), ['0: chain-not-found (Money loop)']);
});

test('a project without chains has no problems and no groups', () => {
	const plain = { ...createEmptyProject('Bank'), tables: [] };
	assert.deepEqual(validateProjectChains(plain, CHAINS, ALL), []);
	assert.deepEqual(buildChainGroups(plain, CHAINS, ALL), []);
});

test('the tables a chain needs are those of its steps, each once', () => {
	assert.deepEqual(chainTablePaths(LOOP, ALL), ['accounts.td', 'transfers.td']);
	assert.deepEqual(chainTablePaths(CARD_RING, ALL), ['customers.td', 'cards.td']);
	// A step without a table, or with one that is not there, needs none.
	assert.deepEqual(chainTablePaths(chain('x', [step(''), step('bank.nowhere'), step('bank.cards')]), ALL), ['cards.td']);
});
