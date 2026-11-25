import type { LookupEntry } from '../lookup/repository';
import { Project } from './model';
import type { RunResult } from './runResults';
import type { TableEntry } from '../table/repository';
import { parseCardinality, parseCount } from '../table/cardinality';
import { Table, isTemporaryFormat, logicalTableName, outgoingFkColumn, outputExtension } from '../table/model';
import { customFormatName, isCustomFormat } from '../filegen/model';
import type { FileGeneratorOption } from '../filegen/repository';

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

/** Builds the overview tab's output files list (one row per selected table). */
export function buildOutputFiles(
	project: Project,
	entries: TableEntry[],
	lookups: LookupEntry[] = [],
	lastRun?: RunResult | null,
	fileGenerators: FileGeneratorOption[] = [],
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
	const byLabel = new Map<string, { entry: TableEntry; records?: string }>();
	for (const projectTable of project.tables) {
		const entry = byPath.get(projectTable.path);
		if (entry?.table) {
			byLabel.set(labelOf(entry.table, entry.relativePath), { entry, records: projectTable.records });
		}
	}

	/** First outgoing FK reference (the same rule as the run's driving FK column, see project/run.ts). */
	function outgoingLabel(entry: TableEntry): string | undefined {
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
		if (!parentLabel || !byLabel.has(parentLabel)) {
			const count = parseCount(raw);
			return count === null ? null : { min: count, max: count };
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
		return { min: parent.min * cardinality.min, max: parent.max * cardinality.max };
	}

	return project.tables.map((table): OutputFileRow => {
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
}
