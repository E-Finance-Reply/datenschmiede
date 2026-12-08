import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChainIssue, ChainTableSource, buildChainGroups, chainLinkOptions, chainRecordsByTable, chainTitle, validateChains } from './chains';
import { Chain, ChainStep, Project, createEmptyProject } from './model';
import { Column, Table, createEmptyTable } from '../table/model';

// Chains of linked records, read against the tables of the workspace.

function column(name: string, marks: Partial<Column> = {}): Column {
	return { name, type: 'string', pk: false, fk: false, fkTable: '', fkColumn: '', description: '', hidden: false, unique: false, nullPercent: '', ...marks };
}

function source(name: string, columns: Column[], marks: Partial<Table> = {}): ChainTableSource {
	return { relativePath: `${name}.td`, label: `bank.${name}`, table: { ...createEmptyTable(name), schema: 'bank', columns, ...marks } };
}

const ACCOUNTS = source('accounts', [column('id', { pk: true }), column('kind'), column('country')]);
const TRANSFERS = source('transfers', [
	column('id', { pk: true }),
	column('from_account', { fk: true, fkTable: 'bank.accounts', fkColumn: 'id' }),
	column('to_account', { fk: true, fkTable: 'bank.accounts', fkColumn: 'id', fkConditions: [{ column: 'country', operator: '!=', value: 'DE' }] }),
	column('amount'),
]);
/** Customers and their cards reference each other; the cards hang on the customers. */
const CUSTOMERS = source('customers', [column('id', { pk: true }), column('segment'), column('main_card', { fk: true, fkTable: 'bank.cards', fkColumn: 'no', fkDeferred: true })]);
const CARDS = source('cards', [column('no', { pk: true }), column('holder', { fk: true, fkTable: 'bank.customers', fkColumn: 'id' }), column('kind')]);
const STATES = source('states', [column('code', { pk: true })], { drivingLookup: 'states' });
const ALL = [ACCOUNTS, TRANSFERS, CUSTOMERS, CARDS, STATES];

function step(table: string, link?: [string, string], conditions: ChainStep['conditions'] = []): ChainStep {
	return { table, ...(link ? { link: { table: link[0], column: link[1] } } : {}), conditions };
}

function project(chains: Chain[], paths = ALL.map((entry) => entry.relativePath)): Project {
	return { ...createEmptyProject('Bank'), tables: paths.map((path) => ({ path, records: '10' })), chains };
}

function kinds(issues: ChainIssue[]): string[] {
	return issues.map((issue) => `${issue.chain}${issue.step === undefined ? '' : `.${issue.step}`}: ${issue.kind}${issue.detail ? ` (${issue.detail})` : ''}`);
}

const LOOP: Chain = {
	name: 'Money loop',
	records: '25',
	steps: [
		step('bank.accounts', undefined, [{ column: 'kind', operator: '=', value: 'private' }]),
		step('bank.transfers', ['bank.transfers', 'from_account'], [{ column: 'amount', operator: '>', value: '10000' }]),
		step('bank.accounts', ['bank.transfers', 'to_account'], [{ column: 'country', operator: '=', value: 'KY' }]),
	],
};

test('a chain without problems has none, and one group per step', () => {
	assert.deepEqual(validateChains(project([LOOP]), ALL), []);
	const groups = buildChainGroups(project([LOOP]), ALL);
	assert.deepEqual(groups.map((group) => [group.id, group.chain, group.step, group.table, group.count]), [
		['chain:0:0', 'Money loop', 1, 'bank.accounts', 25],
		['chain:0:1', 'Money loop', 2, 'bank.transfers', 25],
		['chain:0:2', 'Money loop', 3, 'bank.accounts', 25],
	]);
});

test('the record that carries the foreign key points at the record of the other step, whichever comes first', () => {
	const [first, transfer, last] = buildChainGroups(project([LOOP]), ALL);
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
	const [first, , last] = buildChainGroups(project([LOOP]), ALL);
	assert.deepEqual(first.conditions, [{ column: 'kind', operator: '=', value: 'private' }]);
	assert.deepEqual(last.conditions, [
		{ column: 'country', operator: '=', value: 'KY' },
		{ column: 'country', operator: '!=', value: 'DE' },
	]);
});

test('a step joined through the foreign key that decides its records takes one of those instead of adding one', () => {
	const chain: Chain = {
		name: '',
		records: '4',
		steps: [step('bank.customers'), step('bank.cards', ['bank.customers', 'main_card']), step('bank.customers', ['bank.cards', 'holder']), step('bank.cards', ['bank.customers', 'main_card'])],
	};
	assert.deepEqual(validateChains(project([chain]), ALL), []);
	const groups = buildChainGroups(project([chain]), ALL);
	// customer → card → customer → card: the foreign key of the customers waits, the one of the cards decides their records.
	assert.deepEqual(groups.map((group) => group.links), [
		[{ column: 'main_card', table: 'bank.cards', group: 'chain:0:1' }],
		[{ column: 'holder', table: 'bank.customers', group: 'chain:0:2' }],
		[{ column: 'main_card', table: 'bank.cards', group: 'chain:0:3' }],
		[],
	]);
	assert.deepEqual(groups.map((group) => group.claim), [null, 'holder', null, null]);
	assert.deepEqual(groups.map((group) => group.chain), ['#1', '#1', '#1', '#1']);
	// The customers get two records per chain, the cards one: the other card is one a customer has anyway.
	assert.deepEqual([...chainRecordsByTable(groups)], [['bank.customers', 8], ['bank.cards', 4]]);
});

test('a preview creates a handful of chains at most', () => {
	assert.deepEqual(buildChainGroups(project([LOOP]), ALL, 20).map((group) => group.count), [20, 20, 20]);
	assert.deepEqual(buildChainGroups(project([{ ...LOOP, records: '3' }]), ALL, 20).map((group) => group.count), [3, 3, 3]);
});

test('a chain is called by its name, or by its number', () => {
	assert.equal(chainTitle({ name: ' Money loop ' }, 0), 'Money loop');
	assert.equal(chainTitle({ name: '  ' }, 2), '#3');
});

test('what is wrong with a chain is said step by step, and such a chain creates nothing', () => {
	const broken: Chain[] = [
		{ name: 'a', records: '', steps: [] },
		{ name: 'b', records: 'many', steps: [step(''), step('bank.nowhere', ['bank.nowhere', 'x']), step('bank.states')] },
		{
			name: 'c',
			records: '2',
			steps: [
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
			],
		},
	];
	const withoutCards = ALL.map((entry) => entry.relativePath).filter((path) => path !== 'cards.td');
	const issues = validateChains(project(broken, withoutCards), ALL);
	assert.deepEqual(kinds(issues), [
		'0: chain-records-missing',
		'0: chain-no-steps',
		'1: chain-records-invalid (many)',
		'1.0: chain-table-missing',
		'1.1: chain-table-not-found (bank.nowhere)',
		'1.2: chain-table-lookup-led (bank.states)',
		'2.0: chain-condition-column-missing',
		'2.0: chain-condition-column-not-found (colour)',
		'2.0: chain-condition-operator-invalid (~)',
		'2.0: chain-condition-value-missing (kind)',
		'2.1: chain-link-missing',
		'2.2: chain-link-not-found (bank.transfers.amount)',
		'2.3: chain-link-self (bank.accounts)',
		'2.4: chain-table-not-in-project (bank.cards)',
		'2.4: chain-link-unrelated (bank.cards.holder)',
		'2.5: chain-link-unrelated (bank.customers.main_card)',
	]);
	assert.equal(issues.find((issue) => issue.kind === 'chain-table-lookup-led')?.detail2, 'states');
	assert.deepEqual(issues.filter((issue) => issue.condition !== undefined).map((issue) => issue.condition), [0, 1, 1, 2]);
	assert.deepEqual(buildChainGroups(project(broken, withoutCards), ALL), []);
});

test('one foreign key cannot point at the record before and the one after', () => {
	const chain: Chain = {
		name: 'x',
		records: '1',
		steps: [step('bank.accounts'), step('bank.transfers', ['bank.transfers', 'from_account']), step('bank.accounts', ['bank.transfers', 'from_account'])],
	};
	assert.deepEqual(kinds(validateChains(project([chain]), ALL)), ['0.2: chain-link-twice (bank.transfers.from_account)']);
});

test('a broken chain does not keep the others from being created', () => {
	const groups = buildChainGroups(project([{ name: 'a', records: '', steps: [] }, LOOP]), ALL);
	assert.deepEqual(groups.map((group) => group.id), ['chain:1:0', 'chain:1:1', 'chain:1:2']);
});

test('a project without chains has no problems and no groups', () => {
	const plain = { ...createEmptyProject('Bank'), tables: [] };
	assert.deepEqual(validateChains(plain, ALL), []);
	assert.deepEqual(buildChainGroups(plain, ALL), []);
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
