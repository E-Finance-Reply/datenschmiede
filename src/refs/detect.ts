/**
 * Telling that something was renamed in an editor: the difference between
 * what a table or a lookup list was before a change and what it is after.
 *
 * The editors do not say "this was a rename" — they send the whole definition
 * after every change. A rename is what is left when nothing but one name
 * differs: the table's own name, or the name of the column in one position.
 * Anything else that happened at the same time (a column added, removed or
 * moved) makes it a different kind of change, and none is reported: following
 * a rename that was none would rewrite references to something else.
 *
 * Free of any vscode dependency.
 */

import { LookupList } from '../lookup/model';
import { Table, logicalTableName } from '../table/model';
import { Rename } from './rename';

/** The one position where two lists of names differ, if they are the same names otherwise — and not just reordered. */
function renamedPosition(before: string[], after: string[]): number | null {
	if (before.length !== after.length) {
		return null;
	}
	const changed = before.map((name, index) => (name === after[index] ? -1 : index)).filter((index) => index >= 0);
	if (changed.length !== 1) {
		return null;
	}
	const [index] = changed;
	// A name that was there before, or one that is there twice now, is no new
	// name: the column was replaced by a copy, or merged into another.
	if (before[index] === '' || after[index] === '' || before.includes(after[index]) || after.filter((name) => name === after[index]).length > 1) {
		return null;
	}
	return index;
}

/**
 * The renames between two states of a table: the table itself (its schema
 * and name are one identity), and at most one column.
 */
export function detectTableRenames(before: Table, after: Table): Rename[] {
	const renames: Rename[] = [];
	const from = logicalTableName(before);
	const to = logicalTableName(after);
	if (from !== '' && to !== '' && from !== to) {
		renames.push({ kind: 'table', from, schema: after.schema.trim(), name: after.name.trim() });
	}
	const names = (table: Table) => table.columns.map((column) => column.name.trim());
	const index = renamedPosition(names(before), names(after));
	if (index !== null && to !== '') {
		// The column belongs to the table as it is called NOW: that is what the
		// references of other tables name once the table's own rename is followed.
		renames.push({ kind: 'column', table: to, from: names(before)[index], to: names(after)[index] });
	}
	return renames;
}

/**
 * The renames between two states of a lookup list.
 *
 * @param beforeName The name the list was referenced by before — its own name, or the file's where it has none.
 * @param afterName The same for the list as it is now.
 */
export function detectLookupRenames(beforeName: string, before: LookupList, afterName: string, after: LookupList): Rename[] {
	const renames: Rename[] = [];
	if (beforeName !== '' && afterName !== '' && beforeName !== afterName) {
		renames.push({ kind: 'lookup', from: beforeName, to: afterName });
	}
	const names = (list: LookupList) => list.columns.map((column) => column.trim());
	const index = renamedPosition(names(before), names(after));
	if (index !== null && afterName !== '') {
		renames.push({ kind: 'lookupColumn', lookup: afterName, from: names(before)[index], to: names(after)[index] });
	}
	return renames;
}

/**
 * The rename between two states of a chain: its name, as projects refer to it.
 *
 * @param beforeName The name the chain was referenced by before — its own name, or the file's where it has none.
 * @param afterName The same for the chain as it is now.
 */
export function detectChainRenames(beforeName: string, afterName: string): Rename[] {
	return beforeName !== '' && afterName !== '' && beforeName !== afterName ? [{ kind: 'chain', from: beforeName, to: afterName }] : [];
}
