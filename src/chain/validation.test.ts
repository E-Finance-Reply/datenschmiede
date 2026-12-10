import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChainIssue, chainLinkOptions, resolveChain, tablesByLabel, validateChain } from './validation';
import { ACCOUNTS, ALL, CARDS, CARD_RING, CUSTOMERS, LOOP, TRANSFERS, chain, step } from './testing';

// A chain of linked records on its own, read against the tables of the workspace.

function kinds(issues: ChainIssue[]): string[] {
	return issues.map((issue) => `${issue.step === undefined ? '' : `${issue.step}: `}${issue.kind}${issue.detail ? ` (${issue.detail})` : ''}`);
}

test('a chain without problems has none, and its foreign keys are known with their direction', () => {
	assert.deepEqual(validateChain(LOOP, ALL), []);
	const resolved = resolveChain(LOOP, tablesByLabel(ALL));
	assert.deepEqual(resolved.labels, ['bank.accounts', 'bank.transfers', 'bank.accounts']);
	assert.deepEqual(resolved.paths, ['accounts.td', 'transfers.td', 'accounts.td']);
	// The transfer carries both foreign keys: one to the step before, one to the step after.
	assert.deepEqual(
		resolved.links.map(({ conditions: _conditions, ...link }) => link),
		[
			{ step: 1, child: 1, parent: 0, column: 'from_account', parentColumn: 'id' },
			{ step: 2, child: 1, parent: 2, column: 'to_account', parentColumn: 'id' },
		],
	);
	assert.deepEqual(resolved.links[1].conditions, [{ column: 'country', operator: '!=', value: 'DE' }]);
});

test('two tables that reference each other can follow each other any number of times', () => {
	assert.deepEqual(validateChain(CARD_RING, ALL), []);
	assert.deepEqual(
		resolveChain(CARD_RING, tablesByLabel(ALL)).links.map((link) => [link.child, link.column, link.parent]),
		[
			[0, 'main_card', 1],
			[1, 'holder', 2],
			[2, 'main_card', 3],
		],
	);
});

test('what is wrong with a chain is said step by step', () => {
	assert.deepEqual(kinds(validateChain(chain('a', []), ALL)), ['chain-no-steps']);
	assert.deepEqual(kinds(validateChain(chain('b', [step(''), step('bank.nowhere', ['bank.nowhere', 'x']), step('bank.states')]), ALL)), [
		'0: chain-table-missing',
		'1: chain-table-not-found (bank.nowhere)',
		'2: chain-table-lookup-led (bank.states)',
	]);
	const issues = validateChain(
		chain('c', [
			step('bank.accounts', undefined, [
				{ column: '', operator: '=', value: '' },
				{ column: 'colour', operator: '~', value: 'x' },
				{ column: 'kind', operator: '<', value: ' ' },
			]),
			step('bank.transfers'),
			step('bank.accounts', ['bank.transfers', 'amount']),
			step('bank.accounts', ['bank.accounts', 'id']),
			step('bank.cards', ['bank.cards', 'holder']),
			step('bank.transfers', ['bank.customers', 'main_card']),
		]),
		ALL,
	);
	assert.deepEqual(kinds(issues), [
		'0: chain-condition-column-missing',
		'0: chain-condition-column-not-found (colour)',
		'0: chain-condition-operator-invalid (~)',
		'0: chain-condition-value-missing (kind)',
		'1: chain-link-missing',
		'2: chain-link-not-found (bank.transfers.amount)',
		'3: chain-link-self (bank.accounts)',
		'4: chain-link-unrelated (bank.cards.holder)',
		'5: chain-link-unrelated (bank.customers.main_card)',
	]);
	assert.deepEqual(issues.filter((issue) => issue.condition !== undefined).map((issue) => issue.condition), [0, 1, 1, 2]);
	assert.equal(validateChain(chain('d', [step('bank.states')]), ALL)[0].detail2, 'states');
});

test('one foreign key cannot point at the record before and the one after', () => {
	const twice = chain('x', [step('bank.accounts'), step('bank.transfers', ['bank.transfers', 'from_account']), step('bank.accounts', ['bank.transfers', 'from_account'])]);
	assert.deepEqual(kinds(validateChain(twice, ALL)), ['2: chain-link-twice (bank.transfers.from_account)']);
});

test('a chain is read against every table of the workspace, the first of two with the same name', () => {
	const copy = { ...ACCOUNTS, relativePath: 'copy/accounts.td' };
	assert.deepEqual(resolveChain(LOOP, tablesByLabel([copy, ...ALL])).paths, ['copy/accounts.td', 'transfers.td', 'copy/accounts.td']);
	// A file that cannot be read defines no table.
	const unreadable = { relativePath: 'broken.td', label: 'bank.accounts', table: null };
	assert.deepEqual(resolveChain(LOOP, tablesByLabel([unreadable, ...ALL])).paths, ['accounts.td', 'transfers.td', 'accounts.td']);
});

test('the foreign keys to choose from are those between the two tables, the ones of the step itself first', () => {
	assert.deepEqual(chainLinkOptions(TRANSFERS, ACCOUNTS), [
		{ table: 'bank.transfers', column: 'from_account' },
		{ table: 'bank.transfers', column: 'to_account' },
	]);
	assert.deepEqual(chainLinkOptions(CARDS, CUSTOMERS), [
		{ table: 'bank.cards', column: 'holder' },
		{ table: 'bank.customers', column: 'main_card' },
	]);
	assert.deepEqual(chainLinkOptions(ACCOUNTS, CARDS), []);
	// A table and itself: a hierarchy, which is no part of a chain.
	assert.deepEqual(chainLinkOptions(ACCOUNTS, ACCOUNTS), []);
});
