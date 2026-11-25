/**
 * The draft of an import: what a source (an SQL script, an exported BigQuery
 * schema, the header of a data file, a profile of data files) yields before
 * anything is written — tables with their columns, proposed lookup lists, and
 * what the user decides about them in the review (see import/reviewPanel.ts
 * and media/import.js).
 *
 * This file is the one place where a draft becomes the models the rest of the
 * extension works with (`Table`, `LookupList`, `Project`): every source builds
 * drafts, nothing else builds tables.
 *
 * Free of any vscode dependency.
 */

import type { GeneratorConfig } from '../generator/types';
import { LookupList } from '../lookup/model';
import { Project, createEmptyProject } from '../project/model';
import { Column, OutputConfig, SQL_DIALECTS, Table, createDefaultOutput, logicalTableName } from '../table/model';

/** Where a draft comes from. */
export type ImportSource = 'ddl' | 'bigquery' | 'csv' | 'profile';

/**
 * Something the review should say about a table or a column, as a code the
 * webview translates (see `note.*` in import/webviewStrings.ts) plus the one
 * piece of text that differs from case to case — a name, never a value from
 * a data file.
 */
export interface DraftNote {
	code: string;
	detail?: string;
}

/** A foreign key of a draft column; `enabled` is the user's decision to keep it. */
export interface DraftForeignKey {
	/** Logical name (`schema.name`) of the referenced table. */
	table: string;
	/** Referenced column — empty while the source names none and it could not be resolved. */
	column: string;
	enabled: boolean;
}

export interface DraftColumn {
	include: boolean;
	name: string;
	/** Name in the source where it differs from `name` (a flattened field path, a header that was no usable name). */
	sourceName: string;
	/** One of COLUMN_TYPES. */
	type: string;
	/** Type as the source writes it ("NUMERIC(10, 2)"); empty where the source has none. */
	sourceType: string;
	pk: boolean;
	fk: DraftForeignKey | null;
	/** `false` for NOT NULL, `true` for a column that may be empty, `undefined` where the source does not say. */
	nullable?: boolean;
	/** Null share in percent as text, as in a `.td` file; empty for none. */
	nullPercent: string;
	unique: boolean;
	description: string;
	/** Suggested generator; without one the column gets the default of its type. */
	generator?: GeneratorConfig;
	/** `DraftLookup.id` of the value list proposed for this column — it replaces `generator` if the user accepts it. */
	lookupId?: string;
	notes: DraftNote[];
}

export interface DraftTable {
	include: boolean;
	/**
	 * Replace the workspace file that already defines a table of this name. Off
	 * unless the user says so in the review; a table that collides and is
	 * neither renamed nor allowed to overwrite blocks the import.
	 */
	overwrite: boolean;
	schema: string;
	name: string;
	description: string;
	/** What the table is called in the source: a qualified name, a file name. */
	sourceName: string;
	columns: DraftColumn[];
	/** Number of records in the source, where it is known. */
	rowCount?: number;
	/**
	 * Records for a new project, as text in the project's own notation — one
	 * value for each of the two things the field can mean: a count for a table
	 * that stands alone, and a count or range per parent record for one that
	 * hangs on a foreign key. Which one applies changes with a tick in the
	 * review (see drivingForeignKey), so both are kept.
	 */
	records: string;
	recordsPerParent: string;
	/** Output settings read off the source (the delimiter of the CSV file it came from, the nesting of a BigQuery table). */
	output?: OutputConfig;
	notes: DraftNote[];
}

/** A lookup list proposed from the values of a profiled column. */
export interface DraftLookup {
	id: string;
	/**
	 * Off until the user accepts the list: its rows are the one place where
	 * values of a source file reach the workspace.
	 */
	include: boolean;
	name: string;
	/** Name of the list's value column. */
	column: string;
	rows: { value: string; count: number; include: boolean }[];
	/** Records whose values were too rare to be listed (see python/profile_data.py). */
	otherCount: number;
	/** Position of the table and of the column the list is proposed for. */
	table: number;
	columnIndex: number;
}

export interface ImportDraft {
	source: ImportSource;
	/** SQL dialect of the source, one of SQL_DIALECTS — what "file type as in the source" means for a script. */
	dialect?: string;
	tables: DraftTable[];
	lookups: DraftLookup[];
	warnings: DraftNote[];
}

/** File types the review offers for the new tables; `source` keeps what the source suggests. */
export const IMPORT_FILE_TYPES = ['source', 'csv', 'xlsx', 'json', 'sql', 'parquet'] as const;

/** What the user decides once for the whole import. */
export interface ImportOptions {
	/** Folder the files go to, as a POSIX path below the workspace folder; empty for that folder itself. */
	baseFolder: string;
	/** `tables/<schema>/<name>.td` rather than everything in one folder. */
	schemaFolders: boolean;
	/** One of IMPORT_FILE_TYPES. */
	fileType: string;
	/** Dialect of the scripts if the file type is SQL. */
	sqlDialect: string;
	/** Null share (percent, as text) for columns the source calls nullable; empty for none. */
	nullablePercent: string;
	createProject: boolean;
	projectName: string;
}

/** Records a new project gives a table the source says nothing about. */
export const DEFAULT_RECORDS = '100';
/** The same for a table that hangs on a foreign key: records per parent record. */
export const DEFAULT_RECORDS_PER_PARENT = '1..3';

/** The options a review starts with. */
export function defaultImportOptions(draft: ImportDraft, baseFolder: string): ImportOptions {
	return {
		baseFolder,
		schemaFolders: true,
		fileType: 'source',
		sqlDialect: draft.dialect && (SQL_DIALECTS as readonly string[]).includes(draft.dialect) ? draft.dialect : 'ansi',
		nullablePercent: '',
		createProject: draft.tables.length > 1,
		projectName: '',
	};
}

/** Logical name of a draft table (`schema.name`), as other tables reference it. */
export function draftLabel(table: Pick<DraftTable, 'schema' | 'name'>): string {
	return logicalTableName({ schema: table.schema, name: table.name } as Table);
}

/** The columns of a draft table that are imported, with a name. */
function importedColumns(table: DraftTable): DraftColumn[] {
	return table.columns.filter((column) => column.include && column.name.trim() !== '');
}

/**
 * The first foreign key column of a draft table that leads to another table —
 * the one a run takes the number of records from (see outgoingFkColumn in
 * table/model.ts).
 */
export function drivingForeignKey(table: DraftTable): DraftColumn | undefined {
	const own = draftLabel(table);
	return importedColumns(table).find((column) => column.fk?.enabled && column.fk.table.trim() !== '' && column.fk.table.trim() !== own);
}

/** The lookup list a column draws from, if one was proposed, accepted and has rows left. */
function acceptedLookup(draft: ImportDraft, column: DraftColumn): DraftLookup | undefined {
	if (!column.lookupId) {
		return undefined;
	}
	const lookup = draft.lookups.find((item) => item.id === column.lookupId);
	return lookup && lookup.include && lookup.name.trim() !== '' && lookup.rows.some((row) => row.include) ? lookup : undefined;
}

/** Output settings of an imported table, by the file type chosen in the review. */
function outputOf(draft: ImportDraft, table: DraftTable, options: ImportOptions): OutputConfig {
	const output = createDefaultOutput();
	switch (options.fileType) {
		case 'source':
			if (table.output) {
				return table.output;
			}
			// A table that comes from a database goes back there as a script.
			if (draft.dialect && (SQL_DIALECTS as readonly string[]).includes(draft.dialect)) {
				output.format = 'sql';
				output.sql.dialect = draft.dialect;
			}
			return output;
		case 'sql':
			output.format = 'sql';
			output.sql.dialect = options.sqlDialect;
			return output;
		case 'xlsx':
		case 'json':
		case 'parquet':
			output.format = options.fileType;
			return output;
		default:
			return output;
	}
}

/**
 * The table definition of a draft table.
 *
 * A column always gets a generator — the one suggested, the accepted lookup
 * list, the foreign key generator, or the default of its type — so that an
 * imported table can run as it is.
 */
export function draftToTable(draft: ImportDraft, table: DraftTable, options: ImportOptions): Table {
	const imported = importedColumns(table);
	const keys = imported.filter((column) => column.pk);
	const driving = drivingForeignKey(table);
	const nullablePercent = options.nullablePercent.trim();

	const columns = imported.map((column): Column => {
		const fk = column.fk?.enabled && column.fk.table.trim() !== '' ? column.fk : null;
		const lookup = fk ? undefined : acceptedLookup(draft, column);
		let generator: GeneratorConfig = column.generator ?? { id: 'default', params: {} };
		if (fk) {
			generator = { id: 'foreign-key', params: {} };
		} else if (lookup) {
			generator = { id: 'lookup', params: { list: lookup.name.trim(), column: lookup.column } };
		}
		// A key cannot be empty, and neither can the foreign key the number of
		// records hangs on: there would be no parent to count them for.
		const mayBeEmpty = !column.pk && column !== driving;
		const nullPercent = mayBeEmpty ? column.nullPercent.trim() || (column.nullable ? nullablePercent : '') : '';
		return {
			name: column.name.trim(),
			type: column.type,
			pk: column.pk,
			fk: fk !== null,
			fkTable: fk ? fk.table.trim() : '',
			fkColumn: fk ? fk.column.trim() : '',
			description: column.description,
			hidden: false,
			// The only key column is unique as it is; of a boolean there are two values.
			unique: column.unique && !(keys.length === 1 && column.pk) && column.type !== 'boolean',
			nullPercent: nullPercent === '0' ? '' : nullPercent,
			generator,
		};
	});

	return {
		schema: table.schema.trim(),
		name: table.name.trim(),
		description: table.description,
		drivingLookup: '',
		columns,
		output: outputOf(draft, table, options),
	};
}

/**
 * The lookup list of a draft: the accepted rows, each weighted by its share of
 * the accepted rows' occurrences, in percent with two decimals — the notation
 * of a list written by hand. A share too small for two decimals keeps the
 * smallest weight there is rather than none: a value with weight 0 would never
 * be drawn.
 */
export function draftToLookup(lookup: DraftLookup, description: string): LookupList {
	const rows = lookup.rows.filter((row) => row.include);
	const total = rows.reduce((sum, row) => sum + Math.max(0, row.count), 0);
	return {
		name: lookup.name.trim(),
		description,
		columns: [lookup.column],
		rows: rows.map((row) => {
			const share = total > 0 ? Math.max(0.01, Math.round((Math.max(0, row.count) / total) * 10000) / 100) : 0;
			return { values: [row.value], weight: String(share) };
		}),
	};
}

/**
 * A project of the imported tables, each with the records of its draft — or,
 * where the draft has none, a default that depends on whether the table hangs
 * on a foreign key.
 *
 * @param paths Workspace-relative path of every table's `.td` file, by position in `tables`.
 */
export function draftToProject(name: string, tables: DraftTable[], paths: string[]): Project {
	const project = createEmptyProject(name);
	project.tables = tables.map((table, index) => ({
		path: paths[index],
		records: drivingForeignKey(table)
			? table.recordsPerParent.trim() || DEFAULT_RECORDS_PER_PARENT
			: table.records.trim() || DEFAULT_RECORDS,
	}));
	return project;
}
