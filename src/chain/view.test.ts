import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildChainProblems, buildChainTableOptions } from './view';
import { ChainTableSource } from './validation';
import { ACCOUNTS, ALL, CARDS, LOOP, STATES, TRANSFERS, chain, column, source, step } from './testing';

// What the chain editor is handed: the tables a step can name, and the problems of the chain.

test('a step can name every table of the workspace, each with its columns and foreign keys', () => {
	const orders = source('orders', [
		column('id', { pk: true }),
		column('account', { fk: true, fkTable: 'bank.accounts', fkColumn: 'id' }),
		column('parent', { fk: true, fkTable: 'bank.orders', fkColumn: 'id' }),
		column('unfinished', { fk: true, fkTable: '', fkColumn: '' }),
		column('  '),
	]);
	assert.deepEqual(buildChainTableOptions([orders, STATES, ACCOUNTS]), [
		{ label: 'bank.accounts', columns: ['id', 'kind', 'country'], foreignKeys: [] },
		{
			label: 'bank.orders',
			columns: ['id', 'account', 'parent', 'unfinished'],
			// A foreign key without a table joins nothing; one to the table itself is listed, and never offered between two steps.
			foreignKeys: [
				{ column: 'account', table: 'bank.accounts', targetColumn: 'id' },
				{ column: 'parent', table: 'bank.orders', targetColumn: 'id' },
			],
		},
		{ label: 'bank.states', columns: ['code'], foreignKeys: [], drivingLookup: 'states' },
	]);
});

test('a file that cannot be read is not offered, and of two files with the same name the first counts', () => {
	const unreadable: ChainTableSource = { relativePath: 'broken.td', label: 'broken.td', table: null };
	const copy = { ...source('accounts', [column('other')]), relativePath: 'copy/accounts.td' };
	const options = buildChainTableOptions([unreadable, ACCOUNTS, copy, CARDS]);
	assert.deepEqual(options.map((option) => [option.label, option.columns.length]), [
		['bank.accounts', 3],
		['bank.cards', 3],
	]);
});

test('the problems of a chain arrive placed and worded like in the Problems view', () => {
	const broken = chain('', [
		step('bank.accounts', undefined, [
			{ column: 'state', operator: '=', value: 'active' },
			{ column: 'kind', operator: '<', value: '' },
		]),
		step('bank.transfers'),
		step(''),
	]);
	const problems = buildChainProblems(broken, [ACCOUNTS, TRANSFERS], 'loop');
	assert.deepEqual(
		problems.map(({ message: _message, ...place }) => place),
		[
			{ step: 0, condition: 0, kind: 'chain-condition-column-not-found' },
			{ step: 0, condition: 1, kind: 'chain-condition-value-missing' },
			{ step: 1, kind: 'chain-link-missing' },
			{ step: 2, kind: 'chain-table-missing' },
		],
	);
	assert.equal(problems[2].message, 'Chain "loop", step 2: choose the foreign key that joins this step to the one before.');
	assert.deepEqual(buildChainProblems(chain('Empty', []), ALL, 'Empty'), [{ kind: 'chain-no-steps', message: 'Chain "Empty" has no steps yet.' }]);
	assert.deepEqual(buildChainProblems(LOOP, ALL, 'Money loop'), []);
});
