import { Project } from './model';
import type { RunResult } from './runResults';
import { parseCardinality, parseCount } from '../table/cardinality';
import {
	Column,
	Relation,
	Table,
	foreignKeyColumns,
	isTemporaryFormat,
	logicalTableName,
	outgoingFkColumn,
	outputExtension,
	parseAdditionalRecords,
	relationAdditionalRecordsOf,
	relationConditionsOf,
	relationKeyOf,
	relationsOf,
} from '../table/model';
import { customFormatName, isCustomFormat } from '../filegen/model';
import type { FileGeneratorOption, LookupItem, SetItem, TableItem } from '../workspace/items';

/**
 * A row of the output files overview on the overview tab: which file the
 * generator run will produce for a selected table (td file, table name, file
 * name template, record count) — read-only here; the file name is edited in the
 * table editor and the record count on the tables tab.
 */
export interface OutputFileRow {
	/** Workspace-relative path of the `.td` file. */
	path: string;
	/** Logical identity (`schema.name`), or the path as a fallback. */
	label: string;
	/** File name template with `{…}` variables (default `{schema}_{table}` when nothing is configured). */
	fileName: string;
	/**
	 * File extension including the dot, exactly as the run writes it (see
	 * outputExtension in table/model.ts): "fixed" writes ".txt", a custom file
	 * generator whatever it declares — the file type is not the extension.
	 * Empty for the temporary file type, which writes no file at all.
	 */
	ext: string;
	/** Configured record count ("100", or "5"/"1..3" per referenced record). */
	records?: string;
	/**
	 * Record count estimated from the configuration: for referenced tables the
	 * cardinality multiplied along the FK chain up to the primary table (as
	 * min/max for ranges) — rather than merely showing the configured range.
	 * Absent when the chain is not (yet) computable (missing or invalid values).
	 */
	estimatedMin?: number;
	estimatedMax?: number;
	/** Real record count of the last generator run, if this table was part of it. */
	lastRunRecords?: number;
	/** `false` if the `.td` file is no longer readable. */
	found: boolean;
	/** `true` for a referenced (secondary) table — `records` then applies per record of `referencedTable`. */
	secondary: boolean;
	referencedTable?: string;
	/** `true` for the temporary file type: records are generated, but no file is written. */
	temporary?: boolean;
	/**
	 * `true` for the file of a set operation (`.tdset`): it has no configured
	 * record count and none that could be estimated — how many records two
	 * tables share only the run can tell.
	 */
	set?: boolean;
}

/**
 * The extension a table's file type really writes, including the leading dot —
 * `.txt` for fixed length, the declared one for a custom file generator, and
 * nothing at all for the temporary type. Mirrors what python/generate.py does
 * with the same configuration.
 */
function outputRowExtension(format: string, customExtensions: Map<string, string>): string {
	const value = (format || 'csv').trim();
	if (isCustomFormat(value)) {
		// An unresolvable generator (renamed, deleted) has no known extension —
		// showing none is honest, the reference itself is reported separately.
		const extension = customExtensions.get(customFormatName(value));
		return extension !== undefined ? `.${extension}` : '';
	}
	const extension = outputExtension(value);
	return extension ? `.${extension}` : '';
}

/** Logical identity of a table, falling back to its path while it has no name (see tableLabel in table/repository.ts). */
function labelOf(table: Table, fallbackPath: string): string {
	return logicalTableName(table) || fallbackPath;
}

/** Builds the overview tab's output files list (one row per selected table, then one per selected set operation). */
export function buildOutputFiles(
	project: Project,
	entries: TableItem[],
	lookups: LookupItem[] = [],
	lastRun?: RunResult | null,
	fileGenerators: FileGeneratorOption[] = [],
	sets: SetItem[] = [],
): OutputFileRow[] {
	// Row count per referenceable list name — a leading lookup list decides the
	// record count of the table it leads (see Table.drivingLookup).
	const lookupRows = new Map<string, number>();
	for (const lookup of lookups) {
		if (lookup.lookup) {
			lookupRows.set(lookup.name, lookup.lookup.rows.length);
		}
	}
	const byPath = new Map(entries.map((entry) => [entry.relativePath, entry] as const));
	/** Extension per file generator name, as each `.filegen` declares it. */
	const customExtensions = new Map(fileGenerators.map((option) => [option.name, option.extension] as const));

	// Selected tables keyed by logical identity, so a referenced table's FK
	// chain can be traced back to the primary table.
	const byLabel = new Map<string, { entry: TableItem; records?: string }>();
	for (const projectTable of project.tables) {
		const entry = byPath.get(projectTable.path);
		if (entry?.table) {
			byLabel.set(labelOf(entry.table, entry.relativePath), { entry, records: projectTable.records });
		}
	}

	/**
	 * The number of additional records a relationship of table `ownLabel`
	 * really adds to the table one of its foreign key columns points at: none
	 * where the number is none, for a reference to the table itself or to one
	 * a lookup list leads (see attachAdditionalRecords in project/plan.ts).
	 */
	function additionalOf(relation: Relation, column: Column, ownLabel: string): number {
		const target = column.fkTable.trim();
		const count = parseAdditionalRecords(relationAdditionalRecordsOf(relationKeyOf(relation, column.name)));
		if (count === null || target === ownLabel || byLabel.get(target)?.entry.table?.drivingLookup.trim()) {
			return 0;
		}
		return byLabel.has(target) ? count : 0;
	}

	/** Per table, what the relationships of the selected tables add to it. */
	const additionalByLabel = new Map<string, number>();
	for (const [label, selected] of byLabel) {
		const table = selected.entry.table;
		for (const relation of table ? relationsOf(table) : []) {
			for (const column of table ? foreignKeyColumns(table) : []) {
				const count = additionalOf(relation, column, label);
				if (count > 0) {
					additionalByLabel.set(column.fkTable.trim(), (additionalByLabel.get(column.fkTable.trim()) ?? 0) + count);
				}
			}
		}
	}

	/** First outgoing FK reference (the same rule as the run's driving FK column, see project/run.ts). */
	function outgoingLabel(entry: TableItem): string | undefined {
		if (!entry.table) {
			return undefined;
		}
		const label = labelOf(entry.table, entry.relativePath);
		return outgoingFkColumn(entry.table, label)?.fkTable.trim();
	}

	/**
	 * Estimated record count of a table as a min/max range: primary tables
	 * straight from their fixed count, referenced ones from the cardinality
	 * multiplied by the (recursively estimated) count of the referenced table.
	 * `null` as soon as a link in the chain is missing or invalid; `visiting`
	 * breaks cycles (which hand-written TOML can produce).
	 */
	function effectiveRange(label: string, visiting: Set<string>): { min: number; max: number } | null {
		const selected = byLabel.get(label);
		if (!selected || visiting.has(label)) {
			return null;
		}
		// A leading lookup list wins over everything else: the table gets exactly
		// one record per list row, so neither the configured count nor an
		// outgoing FK has any say (see run_table in python/generate.py).
		const driving = selected.entry.table?.drivingLookup.trim();
		if (driving) {
			const rows = lookupRows.get(driving);
			return rows === undefined ? null : { min: rows, max: rows };
		}
		const raw = (selected.records ?? '').trim();
		const parentLabel = outgoingLabel(selected.entry);
		// What relationships of the other selected tables add to this one (see
		// RelationKey.additionalRecords) comes on top of its own count.
		const added = additionalByLabel.get(label) ?? 0;
		if (!parentLabel || !byLabel.has(parentLabel)) {
			const count = parseCount(raw);
			return count === null ? null : { min: count + added, max: count + added };
		}
		const cardinality = parseCardinality(raw);
		if (!cardinality) {
			return null;
		}
		visiting.add(label);
		const parent = effectiveRange(parentLabel, visiting);
		visiting.delete(label);
		if (!parent) {
			return null;
		}
		const table = selected.entry.table;
		const relations = table ? relationsOf(table) : [];
		if (relations.length === 0) {
			return { min: parent.min * cardinality.min + added, max: parent.max * cardinality.max + added };
		}
		// Every relationship creates records of its own for the records the
		// foreign key can point at in it (see Runner.run_table in python/generate.py).
		const drivingColumn = table ? outgoingFkColumn(table, label) : undefined;
		let min = added;
		let max = added;
		for (const relation of relations) {
			// Its own number of records per referenced record, or the project's.
			const ownRecords = (relation.records ?? '').trim();
			const perRecord = ownRecords === '' ? cardinality : parseCardinality(ownRecords);
			if (!perRecord) {
				return null;
			}
			// Conditions on the foreign key leave out the referenced records that do
			// not meet them: how many remain only the run can tell, at most all…
			const narrowed = drivingColumn !== undefined && relationConditionsOf(relation, drivingColumn.name).length > 0;
			// …at least the ones this very relationship has created to meet them.
			const certain = narrowed ? (drivingColumn ? additionalOf(relation, drivingColumn, label) : 0) : parent.min;
			min += certain * perRecord.min;
			max += parent.max * perRecord.max;
		}
		return { min, max };
	}

	const setsByPath = new Map(sets.map((entry) => [entry.relativePath, entry] as const));
	const setRows = (project.sets ?? []).map(({ path }): OutputFileRow => {
		const entry = setsByPath.get(path);
		if (!entry?.set) {
			return { path, label: path, fileName: '', ext: '.csv', found: false, secondary: false, set: true };
		}
		return {
			path,
			label: entry.label,
			fileName: entry.set.output.fileName.trim() || '{schema}_{table}',
			ext: outputRowExtension(entry.set.output.format, customExtensions),
			temporary: isTemporaryFormat(entry.set.output.format),
			...(lastRun?.counts[entry.label] !== undefined ? { lastRunRecords: lastRun.counts[entry.label] } : {}),
			found: true,
			secondary: false,
			set: true,
		};
	});

	const tableRows = project.tables.map((table): OutputFileRow => {
		const entry = byPath.get(table.path);
		if (!entry?.table) {
			return {
				path: table.path,
				label: table.path,
				fileName: '',
				ext: '.csv',
				records: table.records,
				found: false,
				secondary: false,
			};
		}
		const label = labelOf(entry.table, entry.relativePath);
		const referencedTable = outgoingLabel(entry);
		const estimated = effectiveRange(label, new Set());
		return {
			path: table.path,
			label,
			// Without a configured file name the default `{schema}_{table}`
			// applies (see python/generate.py) — shown as a template so the
			// overview displays the same variable tags as the table editor.
			fileName: entry.table.output.fileName.trim() || '{schema}_{table}',
			ext: outputRowExtension(entry.table.output.format, customExtensions),
			temporary: isTemporaryFormat(entry.table.output.format),
			records: table.records,
			estimatedMin: estimated?.min,
			estimatedMax: estimated?.max,
			...(lastRun?.counts[label] !== undefined ? { lastRunRecords: lastRun.counts[label] } : {}),
			found: true,
			secondary: !!referencedTable,
			referencedTable,
		};
	});
	return [...tableRows, ...setRows];
}
