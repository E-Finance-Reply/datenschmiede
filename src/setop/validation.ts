/**
 * Semantic checks for a set operation (`.tdset`) — the counterpart to
 * table/validation.ts: every result column needs a name of its own, every
 * operand a table that exists and, per result column, a column of that table.
 *
 * Deliberately free of any vscode dependency; the caller translates the kinds
 * into messages for the Problems view (see formatSetIssueMessage in
 * src/diagnosticMessages.ts), while the webview surfaces the same rules inline
 * on the field (see media/table.js).
 */

import { SetDefinition, SetSourceTable, operandColumn, setOperationOf } from './model';

export type SetIssueKind =
	/** Fewer than two tables: there is nothing to combine (a warning). */
	| 'set-operands-missing'
	/** No result column: the file would hold nothing (a warning). */
	| 'set-columns-missing'
	| 'set-column-unnamed'
	| 'set-column-duplicate'
	| 'set-operand-table-missing'
	| 'set-operand-table-not-found'
	/** An operation no run knows (only possible in a hand-edited file). */
	| 'set-operand-operation-invalid'
	/** An operand that names no column for a result column, or one its table does not have. */
	| 'set-operand-column-missing'
	| 'set-operand-column-not-found'
	/** A column of another data type than the first operand's — what counts as the same record may surprise (a warning). */
	| 'set-operand-type-mismatch';

/** A single problem of a set operation. */
export interface SetIssue {
	kind: SetIssueKind;
	/** Index of the affected result column, where the problem is one of a column. */
	columnIndex?: number;
	/** Index of the affected operand, where the problem is one of an operand. */
	operandIndex?: number;
	/** What the message names: the rejected operation, the table or the column that was not found. */
	detail?: string;
	/** Type mismatch only: the two data types, the operand's first. */
	types?: [string, string];
	/** `true` -> warning instead of error in the Problems view. */
	warning?: boolean;
}

/**
 * Checks one set operation.
 *
 * @param tables The tables of the workspace with the data types of their
 * columns (see toSetSourceTables in workspace/items.ts).
 */
export function validateSet(set: SetDefinition, tables: readonly SetSourceTable[]): SetIssue[] {
	const issues: SetIssue[] = [];

	if (set.operands.length < 2) {
		issues.push({ kind: 'set-operands-missing', warning: true });
	}
	if (set.columns.length === 0) {
		issues.push({ kind: 'set-columns-missing', warning: true });
	}

	const seen = new Set<string>();
	set.columns.forEach((raw, columnIndex) => {
		const name = raw.trim();
		if (!name) {
			issues.push({ kind: 'set-column-unnamed', columnIndex });
		} else if (seen.has(name)) {
			issues.push({ kind: 'set-column-duplicate', columnIndex, detail: name });
		}
		seen.add(name);
	});

	// The data types the first operand gives the result columns: what the
	// others are measured against.
	const first = set.operands[0];
	const firstTable = first ? tables.find((table) => table.label === first.table.trim()) : undefined;
	const firstTypes = set.columns.map((_name, index) =>
		first ? firstTable?.columns.find((c) => c.name.trim() === operandColumn(first, index))?.type : undefined,
	);

	set.operands.forEach((operand, operandIndex) => {
		if (operandIndex > 0 && setOperationOf(operand) === null) {
			issues.push({ kind: 'set-operand-operation-invalid', operandIndex, detail: operand.operation.trim() });
		}
		const label = operand.table.trim();
		if (!label) {
			issues.push({ kind: 'set-operand-table-missing', operandIndex });
			return;
		}
		const table = tables.find((candidate) => candidate.label === label);
		if (!table) {
			issues.push({ kind: 'set-operand-table-not-found', operandIndex, detail: label });
			return;
		}
		set.columns.forEach((_name, columnIndex) => {
			const column = operandColumn(operand, columnIndex);
			if (!column) {
				issues.push({ kind: 'set-operand-column-missing', operandIndex, columnIndex, detail: label });
				return;
			}
			const source = table.columns.find((c) => c.name.trim() === column);
			if (!source) {
				issues.push({ kind: 'set-operand-column-not-found', operandIndex, columnIndex, detail: column });
				return;
			}
			const expected = firstTypes[columnIndex];
			if (operandIndex > 0 && expected && source.type && source.type !== expected) {
				issues.push({
					kind: 'set-operand-type-mismatch',
					operandIndex,
					columnIndex,
					detail: column,
					types: [source.type, expected],
					warning: true,
				});
			}
		});
	});

	return issues;
}
