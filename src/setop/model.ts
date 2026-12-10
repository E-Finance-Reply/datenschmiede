/**
 * Data model of a `.tdset` set operation: two or more generated tables
 * combined after the run — UNION, UNION ALL, INTERSECT, MINUS — into a result
 * that is written as a file of its own, with the same output settings a table
 * has.
 *
 * As with table/model.ts this is what the editor works with; the extension
 * host builds it from the document's TOML text (see setop/toml.ts) and
 * serializes it back after every change. Deliberately free of any vscode
 * dependency.
 */

import { Column, OutputConfig, Table, createDefaultOutput } from '../table/model';

/**
 * How a table is combined with the result so far (see Runner.combine_set in
 * python/generate.py for what each does):
 *
 * - `union`: the records of both, each distinct record once.
 * - `union_all`: the records of both as they are, duplicates kept.
 * - `intersect`: the distinct records that both hold.
 * - `minus`: the distinct records of the result so far that the table does not hold.
 */
export const SET_OPERATIONS = ['union', 'union_all', 'intersect', 'minus'] as const;

export type SetOperationKind = (typeof SET_OPERATIONS)[number];

/** The operation of an operand that names none (or the first one, which has nothing to be combined with). */
export const DEFAULT_SET_OPERATION: SetOperationKind = 'union';

/** One table of a set operation. */
export interface SetOperand {
	/**
	 * How this table is combined with the result of the operands before it —
	 * one of {@link SET_OPERATIONS}, kept as written so that validation can
	 * report what is none. Means nothing for the first operand, which is what
	 * the others are combined with.
	 */
	operation: string;
	/** Logical identity (`schema.name`) of the table. */
	table: string;
	/**
	 * The column of this table that supplies each result column, by position
	 * (see SetDefinition.columns). Empty where none is chosen yet.
	 */
	columns: string[];
}

/** A complete `.tdset` set operation. */
export interface SetDefinition {
	schema: string;
	name: string;
	description: string;
	/**
	 * Names of the result columns, in the order they are written. Two records
	 * are the same when they agree in all of them.
	 */
	columns: string[];
	/** The tables, combined from the first to the last. */
	operands: SetOperand[];
	/** Where and how the result is written — the same settings a table has. */
	output: OutputConfig;
}

/** Creates a blank set operation, used when a new `.tdset` file is created. */
export function createEmptySet(name = ''): SetDefinition {
	return { schema: '', name, description: '', columns: [], operands: [], output: createDefaultOutput() };
}

/** The operation of an operand as one of {@link SET_OPERATIONS}, or `null` for one nobody knows. */
export function setOperationOf(operand: Pick<SetOperand, 'operation'>): SetOperationKind | null {
	const raw = (operand.operation ?? '').trim().toLowerCase();
	if (raw === '') {
		return DEFAULT_SET_OPERATION;
	}
	// EXCEPT is what MINUS is called elsewhere; a file written by hand may say either.
	const name = raw === 'except' ? 'minus' : raw.replace(/[\s-]+/g, '_');
	return (SET_OPERATIONS as readonly string[]).includes(name) ? (name as SetOperationKind) : null;
}

/**
 * Logical identity `schema.name` of a set operation (or just `name` without a
 * schema) — empty while it has no name yet. Formed like a table's (see
 * logicalTableName): a project and a run name both the same way.
 */
export function logicalSetName(set: Pick<SetDefinition, 'schema' | 'name'>): string {
	const name = set.name.trim();
	if (!name) {
		return '';
	}
	const schema = set.schema.trim();
	return schema ? `${schema}.${name}` : name;
}

/** The source column an operand names for the result column at `index` (empty for none). */
export function operandColumn(operand: SetOperand, index: number): string {
	return (operand.columns[index] ?? '').trim();
}

/** What a set operation needs to know of a table to tell the type of a result column. */
export interface SetSourceTable {
	label: string;
	columns: { name: string; type: string }[];
}

/**
 * The data type of every result column: the one of the column the FIRST
 * operand supplies it from, as in SQL — and `string` where that cannot be told
 * (no operand, no column chosen, table not found).
 */
export function resultColumnTypes(set: SetDefinition, tables: readonly SetSourceTable[]): string[] {
	const first = set.operands[0];
	const source = first ? tables.find((table) => table.label === first.table.trim()) : undefined;
	return set.columns.map((_name, index) => {
		const column = first ? operandColumn(first, index) : '';
		return source?.columns.find((c) => c.name.trim() === column)?.type || 'string';
	});
}

/** A result column as a table column: nothing but a name and a type. */
export function resultColumn(name: string, type = 'string'): Column {
	return {
		name,
		type: type || 'string',
		pk: false,
		fk: false,
		fkTable: '',
		fkColumn: '',
		description: '',
		hidden: false,
		unique: false,
		nullPercent: '',
	};
}

/**
 * The result of a set operation as a table: its result columns with their
 * types, and its output settings. This is what everything that works on a
 * table's output — the file type card of the editor, the checks of the output
 * settings, the output part of a plan — is handed for a set operation.
 */
export function setAsTable(set: SetDefinition, tables: readonly SetSourceTable[] = []): Table {
	const types = resultColumnTypes(set, tables);
	return {
		schema: set.schema,
		name: set.name,
		description: set.description,
		drivingLookup: '',
		columns: set.columns.map((name, index) => resultColumn(name, types[index])),
		output: set.output,
	};
}

/**
 * A set operation as the editor's form holds it: the table the output cards
 * work on (see setAsTable), with the operands next to it.
 */
export interface SetForm extends Table {
	operands: SetOperand[];
}

/** The form state of a set operation (see {@link SetForm}). */
export function toSetForm(set: SetDefinition, tables: readonly SetSourceTable[] = []): SetForm {
	return {
		...setAsTable(set, tables),
		operands: set.operands.map((operand) => ({
			operation: operand.operation,
			table: operand.table,
			// One entry per result column, so the form can edit them by position.
			columns: set.columns.map((_name, index) => operand.columns[index] ?? ''),
		})),
	};
}

/**
 * The set operation a form state stands for. Tolerant of what a webview may
 * send: anything missing is read as empty.
 */
export function fromSetForm(form: Partial<SetForm>): SetDefinition {
	const columns = Array.isArray(form.columns) ? form.columns.map((column) => String(column?.name ?? '')) : [];
	const operands = Array.isArray(form.operands) ? form.operands : [];
	return {
		schema: String(form.schema ?? ''),
		name: String(form.name ?? ''),
		description: String(form.description ?? ''),
		columns,
		operands: operands.map((operand) => ({
			operation: String(operand?.operation ?? ''),
			table: String(operand?.table ?? ''),
			columns: columns.map((_name, index) => String((Array.isArray(operand?.columns) ? operand.columns[index] : '') ?? '')),
		})),
		output: form.output ?? createDefaultOutput(),
	};
}

/** Labels of the tables a set operation reads, each once, in the order of its operands. */
export function operandTableLabels(set: SetDefinition): string[] {
	const labels: string[] = [];
	for (const operand of set.operands) {
		const label = operand.table.trim();
		if (label && !labels.includes(label)) {
			labels.push(label);
		}
	}
	return labels;
}
