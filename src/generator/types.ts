/**
 * Core types of the generator system: every column of a table can be assigned a
 * generator that produces its values during a generator run. There are built-in
 * generators (src/generator/builtins/, one per file) and custom generators as
 * `.tdgen` files in the workspace (see generator/model.ts,
 * generator/custom.ts).
 *
 * Deliberately free of any vscode dependency (easy to test) — like
 * table/model.ts, everything here is used both by the extension host and by the
 * vscode-free checks.
 */

import { COLUMN_TYPES, FkCondition, fkAdditionalRecordsOf, fkConditionsOf, fkDeferredOf } from '../table/model';

/**
 * Data types of a generator parameter: the same as for columns in the table
 * editor, extended by lookup list (`lookup`), referenced table (`table`),
 * referenced column (`column`) and a column of the *own* table (`own_column`).
 * A `column` parameter draws its choices from the nearest preceding `table` or
 * `lookup` parameter (mirroring the fk_table/fk_column pair of table columns);
 * an `own_column` parameter offers the columns of the table the generated
 * column belongs to — `ctx.column(...)` then yields their values for **the same
 * records**, and the referenced column is guaranteed to be generated *before*
 * this one.
 */
export const PARAMETER_TYPES = [...COLUMN_TYPES, 'lookup', 'table', 'column', 'own_column'] as const;

/**
 * One parameter of a generator (name, data type, description — its value is
 * set per column in the table editor, or per table for a file generator). The
 * one definition every kind of generator uses: the built-in ones declare it
 * directly, a `.tdgen`/`.filegen` in its `parameters()` cell (see
 * generator/parameters.ts).
 */
export interface GeneratorParameter {
	name: string;
	type: string;
	description: string;
	/**
	 * Predefined list of values: when set (non-empty) the table editor offers a
	 * picker instead of free input — so every parameter accepts either free
	 * input or values from this list.
	 */
	choices?: string[];
	/** Mandatory parameter: if the value is missing, validation reports a warning. */
	required?: boolean;
	/** Placeholder/example text for the input field in the table editor. */
	placeholder?: string;
	/**
	 * Name of another parameter this one must not be greater than — on `min`,
	 * `atMost: 'max'` says "min is at most max". Checked once both hold a
	 * fixed value of the same kind: two numbers, two dates or two times (see
	 * isOrderedPair in generator/base.ts).
	 */
	atMost?: string;
}

/**
 * The generator configuration stored per column: which generator (`id`, prefixed
 * with `custom:` for custom ones) with which parameter values. All values
 * deliberately stay strings (as `records` does in project/model.ts) so that
 * invalid input is preserved and can be reported by validation instead of being
 * silently dropped.
 */
export interface GeneratorConfig {
	id: string;
	params: Record<string, string>;
}

/** Prefix of the `id` of custom generators (`custom:<name>`, see generator/custom.ts). */
export const CUSTOM_GENERATOR_PREFIX = 'custom:';

/**
 * A table of the workspace as others may reference it — the target of a foreign
 * key or of a generator parameter of type `table`, and an entry of the table
 * editor's pickers.
 */
export interface KnownTableRef {
	/** Logical identity (`schema.name`, or the file path as a fallback when no name is set), as stored in `fk_table`. */
	label: string;
	columns: string[];
	/**
	 * Its foreign key columns with the table each points at (column name ->
	 * `fk_table`) — what tells which tables can be nested as child records of
	 * another (see the `children` nodes of a target structure). Absent where a
	 * caller only knows names.
	 */
	foreignKeys?: Record<string, string>;
	/**
	 * Name of the lookup list leading the table (see Table.drivingLookup): it
	 * then has exactly one record per list row, and nothing can add to them.
	 * Absent where there is none, or where a caller only knows names.
	 */
	drivingLookup?: string;
}

/** A lookup list (.lkp) of the workspace, used to cross-check references. */
export interface KnownLookupRef {
	/** Name of the list (from its `# name:` metadata line). */
	name: string;
	columns: string[];
}

/**
 * The environment a generator configuration is validated in: the own
 * column/table plus everything referenceable in the workspace.
 */
export interface GeneratorContext {
	/** Name of the column the configuration belongs to. */
	ownColumnName: string;
	/** Names of all columns of the own table (e.g. for the combine generator). */
	ownColumns: string[];
	/** The column's `fk_table` (only relevant for the foreign key generator). */
	fkTable: string;
	/** The column's `fk_column` (only relevant for the foreign key generator). */
	fkColumn: string;
	/** The conditions of the column's foreign key (see Column.fkConditions); absent where a caller has none to give. */
	fkConditions?: FkCondition[];
	/** How many records that meet the conditions the foreign key adds to the referenced table (see Column.fkAdditionalRecords), as typed; empty or absent for none. */
	fkAdditionalRecords?: string;
	/** `true` for a foreign key that is filled in afterwards (see Column.fkDeferred); absent otherwise, and where a caller does not say. */
	fkDeferred?: boolean;
	/**
	 * The foreign key columns of the own table with the table each points at
	 * (column name -> `fk_table`). A `column` parameter that follows an
	 * `own_column` parameter naming one of them offers the columns of THAT
	 * table (see boundReferenceValue) — the way the "related" generator reads a
	 * value of the record a foreign key points at.
	 */
	ownForeignKeys: Record<string, string>;
	tables: KnownTableRef[];
	lookups: KnownLookupRef[];
}

/** The foreign key columns of a table with their targets, for {@link GeneratorContext.ownForeignKeys}. */
export function ownForeignKeysOf(columns: { name: string; fk: boolean; fkTable: string }[]): Record<string, string> {
	const result: Record<string, string> = {};
	for (const column of columns) {
		const name = column.name.trim();
		const target = (column.fkTable ?? '').trim();
		if (column.fk && name && target) {
			result[name] = target;
		}
	}
	return result;
}

/**
 * The context for asking a generator which references it requires: only the
 * column itself and its neighbours matter for that, not the workspace lists.
 */
export function referenceContext(
	column: { name: string; fk?: boolean; fkTable: string; fkColumn: string; fkConditions?: FkCondition[]; fkAdditionalRecords?: string; fkDeferred?: boolean },
	ownColumns: string[],
	ownForeignKeys: Record<string, string> = {},
): GeneratorContext {
	return {
		ownColumnName: column.name.trim(),
		ownColumns,
		fkTable: column.fkTable,
		fkColumn: column.fkColumn,
		fkConditions: fkConditionsOf({ fk: column.fk === true, fkConditions: column.fkConditions }),
		fkAdditionalRecords: fkAdditionalRecordsOf({ fk: column.fk === true, fkConditions: column.fkConditions, fkAdditionalRecords: column.fkAdditionalRecords }),
		// Only carried where it is set, so that a context without it stays what it was.
		...(fkDeferredOf({ fk: column.fk === true, fkDeferred: column.fkDeferred }) ? { fkDeferred: true } : {}),
		ownForeignKeys,
		tables: [],
		lookups: [],
	};
}

/**
 * Splits a comma-separated parameter value into its entries: `a, b, c`. A comma
 * that belongs to an entry is written `\,`. Empty entries are dropped. The
 * runner reads the same form (see split_list in python/generate.py).
 */
export function splitList(text: string): string[] {
	return (text ?? '')
		.split(/(?<!\\),/)
		.map((entry) => entry.replace(/\\,/g, ',').trim())
		.filter((entry) => entry !== '');
}

/** Kinds of validation result for a generator configuration — the caller (src/diagnostics.ts) translates them via vscode.l10n. */
export type GeneratorIssueKind =
	| 'gen-param-missing'
	| 'gen-param-invalid'
	| 'gen-table-not-found'
	| 'gen-column-not-found'
	| 'gen-lookup-not-found'
	| 'gen-lookup-column-not-found'
	| 'gen-own-column-not-found';

/** A warning about a column's current generator configuration (surfaces in VS Code's Problems view). */
export interface GeneratorIssue {
	kind: GeneratorIssueKind;
	/** Name of the affected parameter. */
	paramName: string;
	/** Extra detail for the message, e.g. the value that could not be found. */
	detail?: string;
}

/**
 * References required by a generator configuration — the basis for the
 * generation order (column by column) and for automatic table inclusion in the
 * project editor (see computeRequiredClosure in table/repository.ts).
 */
export interface RequiredRefs {
	/** Logical identities (`schema.name`) of required tables. */
	tables: string[];
	/** Required columns of foreign tables (`{ table, column }`). */
	columns: { table: string; column: string }[];
	/** Required columns of the own table (e.g. the combine generator's placeholders). */
	ownColumns: string[];
	/** Names of required lookup lists (.lkp). */
	lookups: string[];
}

/**
 * One place of a generator configuration that names something else (see
 * GeneratorBase.referenceSlots).
 */
export type ReferenceSlot =
	/** A `table` or `lookup` parameter: `value` is the table's logical name or the list's name. */
	| { param: string; kind: 'table' | 'lookup'; value: string }
	/** A `column` parameter: `value` is a column of the table (`column`) or of the lookup list (`lookupColumn`) named by `owner`. */
	| { param: string; kind: 'column' | 'lookupColumn'; value: string; owner: string }
	/** A column of the own table: an `own_column` parameter, or one `{column}` placeholder inside a free-text parameter. */
	| { param: string; kind: 'ownColumn' | 'placeholder'; value: string };

/** An empty {@link RequiredRefs} set — the default for generators without references. */
export function emptyRequiredRefs(): RequiredRefs {
	return { tables: [], columns: [], ownColumns: [], lookups: [] };
}

/**
 * Display text of a generator configuration built from a template with
 * `{param}` placeholders (e.g. `"{min} … {max}"`). Empty parameters render as
 * `?`. Used by GeneratorBase.displayString and duplicated as a small, standalone
 * counterpart in media/table.js (webviews work without module bundling).
 */
export function fillDisplayTemplate(template: string, params: Record<string, string>): string {
	return template.replace(/\{([^}]+)\}/g, (_m, name: string) => {
		const value = (params[name] ?? '').trim();
		return value === '' ? '?' : value;
	});
}

/**
 * Parameter types that do NOT take free text: the reference types pick an
 * existing name from a list (table, lookup list, column), and `boolean` only
 * knows true/false. Everything else is typed into a field and may therefore
 * carry `{column}` placeholders (see paramTemplateColumns).
 */
const NON_TEMPLATABLE_PARAMETER_TYPES = new Set(['table', 'lookup', 'column', 'own_column', 'boolean']);

/** `true` if a parameter of this type may contain `{column}` placeholders. */
export function isTemplatableParameterType(type: string): boolean {
	return !NON_TEMPLATABLE_PARAMETER_TYPES.has(type);
}

/** Placeholder `{column_name}` inside a parameter value. */
const PARAM_TEMPLATE_PATTERN = /\{([^{}]+)\}/g;

/**
 * `true` if a parameter value is a per-record template rather than one fixed
 * value — i.e. it contains at least one `{column}` placeholder.
 */
export function hasParamTemplate(value: string): boolean {
	return /\{[^{}]+\}/.test(value);
}

/**
 * Names of the columns a parameter value references through `{column}`
 * placeholders, in order of first appearance and without duplicates.
 *
 * A parameter value may name other columns of the SAME table instead of a
 * fixed value (e.g. locale `de_{country}`, or max `{limit}`): during the run
 * the placeholders are replaced per record by that column's value, so the
 * parameter effectively differs from record to record (see
 * Runner.generate_column in python/generate.py). The referenced columns
 * therefore have to be generated before this one — which is what listing them
 * in RequiredRefs.ownColumns achieves.
 */
export function paramTemplateColumns(value: string): string[] {
	const names: string[] = [];
	for (const match of value.matchAll(PARAM_TEMPLATE_PATTERN)) {
		const name = match[1].trim();
		if (name && !names.includes(name)) {
			names.push(name);
		}
	}
	return names;
}
