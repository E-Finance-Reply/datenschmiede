import { SetDefinition, SetOperand, createEmptySet, setOperationOf } from './model';
import { serializeOutput, toOutput } from '../table/toml';
import { parseToml, subTable, toStr, tomlString } from '../tomlUtil';

/**
 * A `.tdset` file as TOML text — the counterpart to table/toml.ts:
 *
 * ```toml
 * # Datenschmiede Mengenoperation
 * schema = "shop.export"
 * name = "alle_partner"
 * description = ""
 *
 * [output]            # exactly as in a .td file
 *
 * [[columns]]         # one per result column
 * name = "partner_nr"
 *
 * [[operands]]        # the tables, combined from the first to the last
 * table = "shop.core.kunden"
 * columns = ["kunden_nr"]
 *
 * [[operands]]
 * operation = "union"
 * table = "shop.core.lieferanten"
 * columns = ["lieferant_nr"]
 * ```
 */

/** Parses the TOML text of a `.tdset` file into our model. */
export function parseSetText(text: string): SetDefinition {
	if (!text.trim()) {
		return createEmptySet();
	}
	const data = parseToml(text);
	const rawColumns = Array.isArray(data.columns) ? data.columns : [];
	const rawOperands = Array.isArray(data.operands) ? data.operands : [];
	return {
		schema: toStr(data.schema),
		name: toStr(data.name),
		description: toStr(data.description),
		// A column is a block rather than a bare string, like a table's: its
		// line is where the Problems view reports it.
		columns: rawColumns.map((raw) => (typeof raw === 'string' ? raw : toStr(subTable(raw).name))),
		operands: rawOperands.map((raw, index) => toOperand(raw, index)),
		output: toOutput(data.output),
	};
}

/** Reads one `[[operands]]` block. */
function toOperand(raw: unknown, index: number): SetOperand {
	const o = subTable(raw);
	const columns = Array.isArray(o.columns) ? o.columns.map((column) => toStr(column)) : [];
	return {
		// The first operand is what the others are combined with — whatever a
		// hand-written file says there is not carried along.
		operation: index === 0 ? '' : toStr(o.operation).trim(),
		table: toStr(o.table),
		columns,
	};
}

/**
 * Writes our model as TOML text — a lean, fixed format like serializeTable.
 * The `[output]` block precedes the array tables: after them TOML would read it
 * as another key of the last block.
 */
export function serializeSet(set: SetDefinition): string {
	const lines: string[] = [];
	lines.push('# Datenschmiede Mengenoperation');
	lines.push(`schema = ${tomlString(set.schema)}`);
	lines.push(`name = ${tomlString(set.name)}`);
	lines.push(`description = ${tomlString(set.description)}`);

	lines.push(...serializeOutput(set.output));

	for (const column of set.columns) {
		lines.push('');
		lines.push('[[columns]]');
		lines.push(`name = ${tomlString(column)}`);
	}

	set.operands.forEach((operand, index) => {
		lines.push('');
		lines.push('[[operands]]');
		if (index > 0) {
			// As one of the known names where it is one; anything else as written,
			// so that the Problems view can still say what is wrong with it.
			lines.push(`operation = ${tomlString(setOperationOf(operand) ?? operand.operation.trim())}`);
		}
		lines.push(`table = ${tomlString(operand.table)}`);
		// One entry per result column, on one line: an inline array has to stay
		// there, hence JSON.stringify for the strings (TOML's escapes are JSON's).
		const columns = set.columns.map((_name, position) => JSON.stringify(operand.columns[position] ?? ''));
		lines.push(`columns = [${columns.join(', ')}]`);
	});

	lines.push('');
	return lines.join('\n');
}

/** Line positions of an `[[operands]]` block in the raw text, used for diagnostics and renaming. */
export interface OperandLineInfo {
	/** 0-based line of the `[[operands]]` marker itself. */
	operandLine: number;
	/** 0-based lines of its entries, where present. */
	operationLine: number | null;
	tableLine: number | null;
	columnsLine: number | null;
}

/**
 * Determines the line positions of every `[[operands]]` block in the raw text,
 * in document order (matching SetDefinition.operands) — a line-based scan like
 * findColumnLineInfo in table/toml.ts, whose result places the result columns.
 */
export function findOperandLineInfo(text: string): OperandLineInfo[] {
	const lines = text.split('\n');
	const result: OperandLineInfo[] = [];
	let current: OperandLineInfo | null = null;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (/^\s*\[\[operands\]\]/.test(line)) {
			current = { operandLine: i, operationLine: null, tableLine: null, columnsLine: null };
			result.push(current);
			continue;
		}
		if (/^\s*\[/.test(line)) {
			// Any other section ends the block.
			current = null;
			continue;
		}
		if (!current) {
			continue;
		}
		if (current.operationLine === null && /^\s*operation\s*=/.test(line)) {
			current.operationLine = i;
		} else if (current.tableLine === null && /^\s*table\s*=/.test(line)) {
			current.tableLine = i;
		} else if (current.columnsLine === null && /^\s*columns\s*=/.test(line)) {
			current.columnsLine = i;
		}
	}
	return result;
}
