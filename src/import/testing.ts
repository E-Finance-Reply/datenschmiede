/**
 * What the tests of the import share: building drafts in a line, and the one
 * check every source has to pass — that the files an import plans are files
 * the rest of the extension has nothing to complain about.
 *
 * Only tests import this file.
 */

import { BUILTIN_GENERATORS } from '../generator/builtins';
import { parseLookupText } from '../lookup/csv';
import { parseProjectText } from '../project/toml';
import { logicalTableName } from '../table/model';
import { parseTableText } from '../table/toml';
import { Issue, validateTable } from '../table/validation';
import { DraftColumn, DraftTable, ImportOptions } from './model';
import { ExistingWorkspace, ImportPlan } from './plan';

export function draftColumn(name: string, overrides: Partial<DraftColumn> = {}): DraftColumn {
	return {
		include: true,
		name,
		sourceName: '',
		type: 'string',
		sourceType: '',
		pk: false,
		fk: null,
		nullPercent: '',
		unique: false,
		description: '',
		notes: [],
		...overrides,
	};
}

export function draftTable(schema: string, name: string, columns: DraftColumn[], overrides: Partial<DraftTable> = {}): DraftTable {
	return {
		include: true,
		overwrite: false,
		schema,
		name,
		description: '',
		sourceName: schema ? `${schema}.${name}` : name,
		columns,
		records: '',
		recordsPerParent: '',
		notes: [],
		...overrides,
	};
}

export function importOptions(overrides: Partial<ImportOptions> = {}): ImportOptions {
	return {
		baseFolder: '',
		schemaFolders: true,
		fileType: 'csv',
		sqlDialect: 'ansi',
		nullablePercent: '',
		createProject: false,
		projectName: '',
		...overrides,
	};
}

export const EMPTY_WORKSPACE: ExistingWorkspace = { tables: [], lookups: [], projects: [] };

/**
 * Reads every planned file back and validates the tables against each other,
 * the planned lists and what the workspace already has — the way the Problems
 * view would after the import. Returns what it would report, as
 * `path: kind (column)` lines.
 */
export function planIssues(plan: ImportPlan, existing: ExistingWorkspace = EMPTY_WORKSPACE, existingColumns: Record<string, string[]> = {}): string[] {
	const tables = plan.files.filter((file) => file.kind === 'table').map((file) => ({ file, table: parseTableText(file.text) }));
	const lookups = plan.files.filter((file) => file.kind === 'lookup').map((file) => parseLookupText(file.text));
	for (const file of plan.files) {
		if (file.kind === 'project') {
			parseProjectText(file.text);
		}
	}
	const knownTables = [
		...tables.map(({ table }) => ({ label: logicalTableName(table), columns: table.columns.map((column) => column.name) })),
		...existing.tables.map((item) => ({ label: item.label, columns: existingColumns[item.label] ?? [] })),
	];
	const knownLookups = [
		...lookups.map((list) => ({ name: list.name, columns: list.columns })),
		...existing.lookups.map((item) => ({ name: item.name, columns: [] })),
	];
	const lines: string[] = [];
	for (const { file, table } of tables) {
		const issues: Issue[] = validateTable(table, knownTables, [...BUILTIN_GENERATORS], knownLookups);
		for (const issue of issues) {
			lines.push(`${file.path}: ${issue.kind} (${issue.columnName})`);
		}
	}
	return lines;
}
