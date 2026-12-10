/**
 * What the tests of the chains share: a small bank — accounts and the
 * transfers between them, customers and cards that reference each other, a
 * table led by a lookup list — and the chain that runs through it.
 *
 * Only tests import this file.
 */

import { Chain, ChainStep } from './model';
import { ChainTableSource } from './validation';
import { Column, Table, createEmptyTable } from '../table/model';

export function column(name: string, marks: Partial<Column> = {}): Column {
	return { name, type: 'string', pk: false, fk: false, fkTable: '', fkColumn: '', description: '', hidden: false, unique: false, nullPercent: '', ...marks };
}

export function source(name: string, columns: Column[], marks: Partial<Table> = {}): ChainTableSource {
	return { relativePath: `${name}.td`, label: `bank.${name}`, table: { ...createEmptyTable(name), schema: 'bank', columns, ...marks } };
}

export const ACCOUNTS = source('accounts', [column('id', { pk: true }), column('kind'), column('country')]);
export const TRANSFERS = source('transfers', [
	column('id', { pk: true }),
	column('from_account', { fk: true, fkTable: 'bank.accounts', fkColumn: 'id' }),
	column('to_account', { fk: true, fkTable: 'bank.accounts', fkColumn: 'id', fkConditions: [{ column: 'country', operator: '!=', value: 'DE' }] }),
	column('amount'),
]);
/** Customers and their cards reference each other; the cards hang on the customers. */
export const CUSTOMERS = source('customers', [column('id', { pk: true }), column('segment'), column('main_card', { fk: true, fkTable: 'bank.cards', fkColumn: 'no', fkDeferred: true })]);
export const CARDS = source('cards', [column('no', { pk: true }), column('holder', { fk: true, fkTable: 'bank.customers', fkColumn: 'id' }), column('kind')]);
export const STATES = source('states', [column('code', { pk: true })], { drivingLookup: 'states' });
export const ALL = [ACCOUNTS, TRANSFERS, CUSTOMERS, CARDS, STATES];

export function step(table: string, link?: [string, string], conditions: ChainStep['conditions'] = []): ChainStep {
	return { table, ...(link ? { link: { table: link[0], column: link[1] } } : {}), conditions };
}

export function chain(name: string, steps: ChainStep[]): Chain {
	return { name, description: '', steps };
}

/** A private account → a transfer above 10,000 → an account on the Caymans. */
export const LOOP = chain('Money loop', [
	step('bank.accounts', undefined, [{ column: 'kind', operator: '=', value: 'private' }]),
	step('bank.transfers', ['bank.transfers', 'from_account'], [{ column: 'amount', operator: '>', value: '10000' }]),
	step('bank.accounts', ['bank.transfers', 'to_account'], [{ column: 'country', operator: '=', value: 'KY' }]),
]);

/** customer → card → customer → card: the foreign key of the customers waits, the one of the cards decides their records. */
export const CARD_RING = chain('Card ring', [
	step('bank.customers'),
	step('bank.cards', ['bank.customers', 'main_card']),
	step('bank.customers', ['bank.cards', 'holder']),
	step('bank.cards', ['bank.customers', 'main_card']),
]);
