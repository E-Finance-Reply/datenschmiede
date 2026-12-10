/**
 * Semantic checks for a test data project — the counterpart to
 * table/validation.ts for .tdproject files: every selected table needs a valid
 * record count (a fixed number for primary tables, a number or a range "1..3"
 * for referenced ones), its `.td` file must still exist, and so must every
 * table it needs be part of the project.
 *
 * Deliberately free of any vscode dependency (easy to test); the caller
 * (src/diagnostics.ts) translates the messages for the Problems view via
 * vscode.l10n, while the webview surfaces the same rules inline on the field
 * (see media/project.js).
 */

import { Project, parseReferenceDate, parseSeed } from './model';
import { GeneratorBase } from '../generator/base';
import { parseCardinality, parseCount } from '../table/cardinality';
import { Table, logicalTableName, outgoingFkColumn, uniqueColumns } from '../table/model';
import { buildRequiredEdges } from '../table/references';
import { SetSource, addSetEdges } from '../setop/references';
import { logicalSetName } from '../setop/model';

export type ProjectIssueKind =
	| 'missing-records'
	| 'invalid-records'
	/** Range written with the wrong separator (e.g. "1-3" or "1.3" instead of "1..3") — gets its own, targeted message. */
	| 'invalid-records-range-separator'
	| 'table-missing'
	/** More than one record per parent, although the foreign key that decides the records must be unique. */
	| 'unique-fk-cardinality'
	/** A table the selected one needs (`detail`: its label) is not part of the project, so a run would not generate it. */
	| 'required-table-missing'
	/** The `.tdset` file of a selected set operation is gone (a warning, like `table-missing`). */
	| 'set-missing'
	/** A table a selected set operation reads (`detail`: its label) is not part of the project. */
	| 'set-table-missing'
	| ProjectSettingIssueKind;

/** Problems of the project's own settings rather than of one of its tables. */
export type ProjectSettingIssueKind = 'invalid-seed' | 'invalid-reference-date';

/** A single problem found on one selected table of a project. */
export interface ProjectIssue {
	/** Workspace-relative path of the affected `.td` file (used to map to a line). */
	path: string;
	/** Display name (`schema.name`, or the path as a fallback). */
	label: string;
	kind: ProjectIssueKind;
	/** The rejected value, e.g. "1-3". */
	detail?: string;
	/** `true` -> warning instead of error in the Problems view. */
	warning?: boolean;
	/** TOML key of the affected project setting (settings checks only, see validateProjectSettings). */
	key?: string;
}

/**
 * Checks the settings that make a run repeatable: a seed must be a whole
 * number, a reference date a real date. Both are optional — only a value that
 * is there and cannot be used is reported, because the run would refuse it.
 */
export function validateProjectSettings(project: Project): ProjectIssue[] {
	const issues: ProjectIssue[] = [];
	const seed = project.seed.trim();
	if (seed !== '' && parseSeed(seed) === null) {
		issues.push({ path: '', label: '', kind: 'invalid-seed', detail: seed, key: 'seed' });
	}
	const referenceDate = project.referenceDate.trim();
	if (referenceDate !== '' && parseReferenceDate(referenceDate) === null) {
		issues.push({ path: '', label: '', kind: 'invalid-reference-date', detail: referenceDate, key: 'reference_date' });
	}
	return issues;
}

/** A selected table with what the record check needs to know about it (see buildTableRows). */
export interface ProjectRecordsRow {
	path: string;
	label: string;
	found: boolean;
	secondary: boolean;
	/**
	 * `true` when a lookup list leads the table: its record count follows from
	 * the list (one per row) and is neither entered nor checked here.
	 */
	lookupDriven?: boolean;
	/**
	 * `true` when the foreign key that decides the table's records has to be
	 * unique (marked so, or the only primary key column): every record of the
	 * referenced table can then have one record here at most.
	 */
	drivingUnique?: boolean;
	records?: string;
}

/** Detects a value meant as a range but written with the wrong separator: two numbers joined by "-", "–", ":", "." or "…". */
const WRONG_RANGE_SEPARATOR_PATTERN = /^\s*\d+\s*(?:[-–:…]|\.(?!\.)|\.{3,})\s*\d+\s*$/;

/** Checks the record count of every selected table and reports the problems found. */
export function validateProjectRecords(rows: ProjectRecordsRow[]): ProjectIssue[] {
	const issues: ProjectIssue[] = [];

	for (const row of rows) {
		if (!row.found) {
			// File deleted, renamed or moved — a run could no longer generate
			// this table.
			issues.push({ path: row.path, label: row.label, kind: 'table-missing', warning: true });
			continue;
		}
		if (row.lookupDriven) {
			// One record per row of the leading lookup list — there is nothing
			// to enter, so nothing to validate.
			continue;
		}
		const raw = row.records?.trim() ?? '';
		const cardinality = row.secondary ? parseCardinality(raw) : null;
		if (raw === '') {
			issues.push({ path: row.path, label: row.label, kind: 'missing-records' });
		} else if (row.secondary && !cardinality) {
			issues.push({
				path: row.path,
				label: row.label,
				kind: WRONG_RANGE_SEPARATOR_PATTERN.test(raw) ? 'invalid-records-range-separator' : 'invalid-records',
				detail: raw,
			});
		} else if (row.drivingUnique && cardinality && cardinality.max > 1) {
			// Two records of one parent would carry the same key value — the run
			// refuses that, so it is said here first.
			issues.push({ path: row.path, label: row.label, kind: 'unique-fk-cardinality', detail: raw });
		} else if (!row.secondary && parseCount(raw) === null) {
			issues.push({ path: row.path, label: row.label, kind: 'invalid-records', detail: raw });
		}
	}

	return issues;
}

/** Structural subset of a TableEntry (see table/repository.ts) — without its vscode dependency. */
interface ProjectTableSource {
	relativePath: string;
	table: Table | null;
}

/** What validateRequiredTables needs of a table file: its logical identity as well (see TableItem). */
export interface RequiredTableSource extends ProjectTableSource {
	label: string;
}

/**
 * Tables a selected table needs — for a foreign key, for a generator
 * parameter, or because its file nests their records — but the project does
 * not list. Selecting a table in the project editor adds everything it needs;
 * a table goes missing when a table of the project gains such a reference
 * later, or when the file is edited by hand. A run generates only what the
 * project lists, so the table that needs the missing one would fail. Reported
 * once per missing table, on the table that needs it.
 */
export function validateRequiredTables(project: Project, entries: RequiredTableSource[], generators: GeneratorBase[]): ProjectIssue[] {
	const listed = new Set(project.tables.map((table) => table.path));
	const byPath = new Map(entries.map((entry) => [entry.relativePath, entry] as const));
	const edges = buildRequiredEdges(entries, generators);
	const issues: ProjectIssue[] = [];
	for (const path of listed) {
		const entry = byPath.get(path);
		if (!entry?.table) {
			// A file that is gone is reported as such (table-missing).
			continue;
		}
		for (const target of edges.get(path) ?? []) {
			if (!listed.has(target)) {
				issues.push({ path, label: entry.label, kind: 'required-table-missing', detail: byPath.get(target)?.label ?? target });
			}
		}
	}
	return issues;
}

/**
 * Checks the set operations a project selects: the `.tdset` file of each must
 * still exist, and every table it reads has to be part of the project — a run
 * generates only what the project lists, and the set operation would find
 * nothing to combine. Selecting a set operation in the project editor adds its
 * tables; one goes missing when the set operation gains a table later.
 */
export function validateProjectSets(
	project: Project,
	sets: SetSource[],
	entries: RequiredTableSource[],
	generators: GeneratorBase[],
): ProjectIssue[] {
	const selected = project.sets ?? [];
	if (selected.length === 0) {
		return [];
	}
	const listed = new Set(project.tables.map((table) => table.path));
	const tablesByPath = new Map(entries.map((entry) => [entry.relativePath, entry] as const));
	const setsByPath = new Map(sets.map((entry) => [entry.relativePath, entry] as const));
	const edges = addSetEdges(new Map(), sets, entries, generators);
	const issues: ProjectIssue[] = [];
	for (const { path } of selected) {
		const entry = setsByPath.get(path);
		if (!entry?.set) {
			issues.push({ path, label: path, kind: 'set-missing', warning: true });
			continue;
		}
		const label = logicalSetName(entry.set) || path;
		for (const target of edges.get(path) ?? []) {
			if (!listed.has(target)) {
				issues.push({ path, label, kind: 'set-table-missing', detail: tablesByPath.get(target)?.label ?? target });
			}
		}
	}
	return issues;
}

/**
 * Computes, for every table belonging to the project, the display info the
 * Problems diagnostics need (see checkProject in src/diagnostics.ts): whether the file was
 * still found, and whether it is a referenced (secondary) table — i.e. one with
 * a valid `fk_table` column not pointing at itself, whose record count applies
 * per referenced record and may also be a range.
 */
export function buildTableRows(project: Project, entries: ProjectTableSource[]): ProjectRecordsRow[] {
	const byPath = new Map(entries.map((entry) => [entry.relativePath, entry] as const));

	return project.tables.map((table): ProjectRecordsRow => {
		const entry = byPath.get(table.path);
		if (!entry || !entry.table) {
			return {
				path: table.path,
				label: table.path,
				found: false,
				secondary: false,
				lookupDriven: false,
				records: table.records,
			};
		}

		const label = logicalTableName(entry.table) || entry.relativePath;
		const outgoing = outgoingFkColumn(entry.table, label);
		const lookupDriven = entry.table.drivingLookup.trim() !== '';
		// A table led by a lookup list has neither a fixed count nor a
		// cardinality — the list length decides (see Table.drivingLookup).
		const secondary = !lookupDriven && !!outgoing;
		return {
			path: table.path,
			label,
			found: true,
			secondary,
			lookupDriven,
			drivingUnique: secondary && !!outgoing && uniqueColumns(entry.table).single.includes(outgoing),
			records: table.records,
		};
	});
}
