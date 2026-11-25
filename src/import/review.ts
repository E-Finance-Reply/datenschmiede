/**
 * What the review may change about a draft, and how the extension host takes
 * it over.
 *
 * The draft itself stays in the extension host. The review (media/import.js)
 * works on a copy and sends it back whole, but only the decisions a user can
 * make there are read from it: what is ticked, what things are called, a
 * handful of column marks. Descriptions, generators, the values of a proposed
 * list and where a foreign key leads come from the source and are never taken
 * from the webview — so what ends up in the files is what the source said,
 * edited in exactly the ways the review offers.
 *
 * Free of any vscode dependency.
 */

import { COLUMN_TYPES, SQL_DIALECTS } from '../table/model';
import { IMPORT_FILE_TYPES, ImportDraft, ImportOptions } from './model';
import { ImportPlan, PlanMessage } from './plan';

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** Names and counts are short; anything longer is not something a user typed into a field. */
const MAX_TEXT = 500;

function text(value: unknown, fallback: string): string {
	return typeof value === 'string' && value.length <= MAX_TEXT ? value : fallback;
}

function flag(value: unknown, fallback: boolean): boolean {
	return typeof value === 'boolean' ? value : fallback;
}

/**
 * The draft with the decisions of the review applied. Tables, columns, lists
 * and rows are matched by position; what the edited copy lacks or has too much
 * of is ignored.
 */
export function applyReview(draft: ImportDraft, edited: unknown): ImportDraft {
	const source = isObject(edited) ? edited : {};
	const editedTables = list(source.tables);
	const editedLookups = list(source.lookups);
	return {
		...draft,
		tables: draft.tables.map((table, tableIndex) => {
			const editedTable = editedTables[tableIndex];
			if (!isObject(editedTable)) {
				return table;
			}
			const editedColumns = list(editedTable.columns);
			return {
				...table,
				include: flag(editedTable.include, table.include),
				overwrite: flag(editedTable.overwrite, table.overwrite),
				schema: text(editedTable.schema, table.schema),
				name: text(editedTable.name, table.name),
				records: text(editedTable.records, table.records),
				recordsPerParent: text(editedTable.recordsPerParent, table.recordsPerParent),
				columns: table.columns.map((column, columnIndex) => {
					const editedColumn = editedColumns[columnIndex];
					if (!isObject(editedColumn)) {
						return column;
					}
					const type = editedColumn.type;
					const editedFk = editedColumn.fk;
					return {
						...column,
						include: flag(editedColumn.include, column.include),
						name: text(editedColumn.name, column.name),
						type: typeof type === 'string' && (COLUMN_TYPES as readonly string[]).includes(type) ? type : column.type,
						pk: flag(editedColumn.pk, column.pk),
						unique: flag(editedColumn.unique, column.unique),
						nullPercent: text(editedColumn.nullPercent, column.nullPercent),
						fk: column.fk ? { ...column.fk, enabled: isObject(editedFk) ? flag(editedFk.enabled, column.fk.enabled) : column.fk.enabled } : null,
					};
				}),
			};
		}),
		lookups: draft.lookups.map((lookup, lookupIndex) => {
			const editedLookup = editedLookups[lookupIndex];
			if (!isObject(editedLookup)) {
				return lookup;
			}
			const editedRows = list(editedLookup.rows);
			return {
				...lookup,
				include: flag(editedLookup.include, lookup.include),
				name: text(editedLookup.name, lookup.name),
				rows: lookup.rows.map((row, rowIndex) => {
					const editedRow = editedRows[rowIndex];
					return isObject(editedRow) ? { ...row, include: flag(editedRow.include, row.include) } : row;
				}),
			};
		}),
	};
}

/** The options of the review, each read on its own; what does not fit keeps its previous value. */
export function readOptions(value: unknown, previous: ImportOptions): ImportOptions {
	if (!isObject(value)) {
		return previous;
	}
	const fileType = value.fileType;
	const sqlDialect = value.sqlDialect;
	return {
		baseFolder: text(value.baseFolder, previous.baseFolder),
		schemaFolders: flag(value.schemaFolders, previous.schemaFolders),
		fileType: typeof fileType === 'string' && (IMPORT_FILE_TYPES as readonly string[]).includes(fileType) ? fileType : previous.fileType,
		sqlDialect: typeof sqlDialect === 'string' && (SQL_DIALECTS as readonly string[]).includes(sqlDialect) ? sqlDialect : previous.sqlDialect,
		nullablePercent: text(value.nullablePercent, previous.nullablePercent),
		createProject: flag(value.createProject, previous.createProject),
		projectName: text(value.projectName, previous.projectName),
	};
}

/** What the review shows of a plan: everything but the contents of the files. */
export interface PlanView {
	tables: ImportPlan['tables'];
	lookups: ImportPlan['lookups'];
	projectPath?: string;
	problems: PlanMessage[];
	warnings: PlanMessage[];
	tableCount: number;
	lookupCount: number;
	/** Existing files the import replaces. */
	replaceCount: number;
}

export function planView(plan: ImportPlan): PlanView {
	return {
		tables: plan.tables,
		lookups: plan.lookups,
		projectPath: plan.projectPath,
		problems: plan.problems,
		warnings: plan.warnings,
		tableCount: plan.files.filter((file) => file.kind === 'table').length,
		lookupCount: plan.files.filter((file) => file.kind === 'lookup').length,
		replaceCount: plan.files.filter((file) => file.overwrite).length,
	};
}

/**
 * A name that is not among the taken ones (compared without case): the wanted
 * one, or that with a number. The name it returns is added to `taken`.
 */
export function freeName(wanted: string, taken: Set<string>): string {
	let name = wanted;
	for (let number = 2; taken.has(name.toLowerCase()); number++) {
		name = `${wanted}_${number}`;
	}
	taken.add(name.toLowerCase());
	return name;
}
