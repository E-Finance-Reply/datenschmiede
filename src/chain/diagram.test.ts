import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildChainDiagram } from './diagram';
import { ALL, CARD_RING, LOOP, chain, step } from './testing';

// The diagram of a chain: one box per step, in the order of the steps.

test('every step has a box of its own, also where two steps name the same table', () => {
	const diagram = buildChainDiagram(LOOP, ALL);
	assert.equal(diagram.sequence, true);
	assert.deepEqual(
		diagram.tables.map((table) => [table.id, table.step, table.label, table.schema, table.name, table.path]),
		[
			['step:0', 1, 'bank.accounts', 'bank', 'accounts', 'accounts.td'],
			['step:1', 2, 'bank.transfers', 'bank', 'transfers', 'transfers.td'],
			['step:2', 3, 'bank.accounts', 'bank', 'accounts', 'accounts.td'],
		],
	);
});

test('an edge runs from the step that carries the foreign key to the step it points at', () => {
	assert.deepEqual(buildChainDiagram(LOOP, ALL).edges, [
		{ fromTable: 'step:1', fromColumn: 'from_account', toTable: 'step:0', toColumn: 'id' },
		{ fromTable: 'step:1', fromColumn: 'to_account', toTable: 'step:2', toColumn: 'id', conditions: ['country != DE'] },
	]);
	assert.deepEqual(
		buildChainDiagram(CARD_RING, ALL).edges.map((edge) => `${edge.fromTable}.${edge.fromColumn} -> ${edge.toTable}.${edge.toColumn}`),
		['step:0.main_card -> step:1.no', 'step:1.holder -> step:2.id', 'step:2.main_card -> step:3.no'],
	);
});

test('a box lists the key, the columns of its links and what the step asks for — with the conditions in place of the type', () => {
	const [first, transfer, last] = buildChainDiagram(LOOP, ALL).tables;
	const shown = (table: typeof first) => table.columns.filter((column) => column.key).map((column) => (column.note ? `${column.name} ${column.note}` : column.name));
	assert.deepEqual(shown(first), ['id', 'kind = private']);
	assert.deepEqual(shown(transfer), ['id', 'from_account', 'to_account', 'amount > 10000']);
	// The record a foreign key with conditions points at has to meet those as well.
	assert.deepEqual(shown(last), ['id', 'country = KY, != DE']);
	// Every other column is there, for the diagram to show on request.
	assert.deepEqual(first.columns.filter((column) => !column.key).map((column) => column.name), ['country']);
	assert.deepEqual(transfer.columns.find((column) => column.name === 'from_account'), {
		name: 'from_account',
		type: 'string',
		pk: false,
		fk: true,
		key: true,
		hidden: false,
	});
});

test('a foreign key that is no link of the chain is no key column of its box', () => {
	const short = chain('Short', [step('bank.accounts'), step('bank.transfers', ['bank.transfers', 'to_account'])]);
	const transfer = buildChainDiagram(short, ALL).tables[1];
	assert.deepEqual(transfer.columns.filter((column) => column.key).map((column) => column.name), ['id', 'to_account']);
});

test('a step without a table has no box, one whose table is not there an empty one, and a broken link no edge', () => {
	const broken = chain('Broken', [step('bank.accounts'), step(''), step('bank.nowhere', ['bank.nowhere', 'x']), step('bank.transfers', ['bank.transfers', 'amount'])]);
	const diagram = buildChainDiagram(broken, ALL);
	assert.deepEqual(
		diagram.tables.map((table) => [table.id, table.label, table.schema, table.name, table.path, table.columns.length]),
		[
			['step:0', 'bank.accounts', 'bank', 'accounts', 'accounts.td', 3],
			['step:2', 'bank.nowhere', 'bank', 'nowhere', '', 0],
			['step:3', 'bank.transfers', 'bank', 'transfers', 'transfers.td', 4],
		],
	);
	assert.deepEqual(diagram.edges, []);
	assert.deepEqual(buildChainDiagram(chain('Empty', []), ALL), { tables: [], edges: [], sequence: true });
});
