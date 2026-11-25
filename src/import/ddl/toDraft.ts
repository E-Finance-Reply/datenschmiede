/**
 * From a parsed SQL script (see parser.ts) to the draft of an import: one
 * draft table per CREATE TABLE, its columns typed as a table definition types
 * them (see import/typeMap.ts), keys and foreign keys taken over, and a
 * generator wherever the script says how a column is filled — a counter, the
 * values of an ENUM.
 *
 * Free of any vscode dependency.
 */

import type { GeneratorConfig } from '../../generator/types';
import { DraftColumn, DraftNote, DraftTable, ImportDraft, draftLabel } from '../model';
import { applyNameSuggestion } from '../suggest';
import { mapSqlType } from '../typeMap';
import { ParsedForeignKey, ParsedScript, ParsedTable, SqlFlavor } from './parser';

/** A table of the workspace a foreign key of the script may point at. */
export interface KnownTable {
	/** Logical name (`schema.name`). */
	label: string;
	/** Its primary key columns, for a reference that names no column. */
	primaryKey: string[];
}

/** Values an ENUM column may list before it is no longer a handful (the `choice` generator is for few). */
const MAX_ENUM_VALUES = 50;

/**
 * Schema and name of a table from its name parts: the last part is the table,
 * the one before it the schema. Whatever stands further left — a database, a
 * BigQuery project — names where the table lives, not what it is, and is left
 * out: a table definition is not bound to one server.
 */
export function schemaAndName(nameParts: string[]): { schema: string; name: string } {
	const parts = nameParts.map((part) => part.trim()).filter((part) => part !== '');
	return { schema: parts.length > 1 ? parts[parts.length - 2] : '', name: parts[parts.length - 1] ?? '' };
}

/** A logical name without regard to case: SQL identifiers are compared that way. */
const key = (label: string) => label.toLowerCase();

/**
 * Finds the tables a reference can mean, by the last parts of its name: with a
 * schema both have to match, without one the table name alone.
 */
function matching<T>(candidates: { schema: string; name: string; item: T }[], reference: string[]): T[] {
	const wanted = schemaAndName(reference);
	return candidates
		.filter((candidate) => key(candidate.name) === key(wanted.name) && (wanted.schema === '' || key(candidate.schema) === key(wanted.schema)))
		.map((candidate) => candidate.item);
}

/** The values of an ENUM as the `values` parameter of the choice generator writes them, or `null` if they are no handful. */
function choiceValues(values: string[]): string | null {
	const entries = values.map((value) => value.trim()).filter((value) => value !== '');
	if (entries.length === 0 || entries.length !== values.length || entries.length > MAX_ENUM_VALUES) {
		return null;
	}
	return entries.map((value) => value.replace(/,/g, '\\,')).join(', ');
}

function draftColumnOf(table: ParsedTable, columnIndex: number, flavor: SqlFlavor): DraftColumn {
	const column = table.columns[columnIndex];
	const mapped = mapSqlType(column.type, flavor);
	const notes: DraftNote[] = [];
	if (mapped.note) {
		notes.push({ code: `type-${mapped.note}`, detail: column.type.text });
	}
	let generator: GeneratorConfig | undefined;
	if (column.identity && mapped.type === 'integer') {
		generator = { id: 'sequence', params: { start: '1', step: '1' } };
		notes.push({ code: 'identity' });
	} else if (column.enumValues && !column.type.array) {
		const values = choiceValues(column.enumValues);
		if (values !== null) {
			generator = { id: 'choice', params: { values } };
			notes.push({ code: 'enum' });
		}
	}
	return {
		include: true,
		name: column.name,
		sourceName: '',
		type: mapped.type,
		sourceType: column.type.text,
		pk: column.primaryKey,
		fk: null,
		// A key is never empty, whether the script says NOT NULL or leaves it to the database.
		nullable: !(column.notNull || column.primaryKey || column.identity),
		nullPercent: '',
		unique: column.unique,
		description: column.comment ?? '',
		generator,
		notes,
	};
}

/**
 * Builds the draft of an import from a parsed script.
 *
 * @param known Tables of the workspace, for foreign keys that point outside the script.
 */
export function ddlToDraft(script: ParsedScript, known: KnownTable[] = []): ImportDraft {
	const draft: ImportDraft = { source: 'ddl', dialect: script.flavor, tables: [], lookups: [], warnings: [] };
	for (const warning of script.warnings) {
		draft.warnings.push({ code: warning.kind, detail: warning.kind === 'skipped-statements' ? String(warning.count ?? 0) : warning.detail });
	}

	const parsed = script.tables.filter((table) => table.columns.length > 0 && schemaAndName(table.nameParts).name !== '');
	const tables = parsed.map((table): DraftTable => {
		const { schema, name } = schemaAndName(table.nameParts);
		return {
			include: true,
			overwrite: false,
			schema,
			name,
			description: table.comment ?? '',
			sourceName: table.nameParts.join('.'),
			columns: table.columns.map((_column, index) => draftColumnOf(table, index, script.flavor)),
			records: '',
			recordsPerParent: '',
			notes: [],
		};
	});

	// --- Foreign keys: resolved against the script first, then the workspace ---
	const ownCandidates = tables.map((table, index) => ({ schema: table.schema, name: table.name, item: index }));
	const knownCandidates = known.map((table) => {
		const cut = table.label.lastIndexOf('.');
		return { schema: cut < 0 ? '' : table.label.slice(0, cut).split('.').pop() ?? '', name: table.label.slice(cut + 1), item: table };
	});
	/** The referenced table as foreign keys name it, and its primary key if it is known. */
	const resolve = (reference: string[]): { label: string; primaryKey: string[] } => {
		const own = matching(ownCandidates, reference);
		if (own.length === 1) {
			return { label: draftLabel(tables[own[0]]), primaryKey: parsed[own[0]].primaryKey };
		}
		const outside = matching(knownCandidates, reference);
		if (own.length === 0 && outside.length === 1) {
			return { label: outside[0].label, primaryKey: outside[0].primaryKey };
		}
		// Not found, or not found unambiguously: as the script writes it.
		const written = schemaAndName(reference);
		return { label: written.schema ? `${written.schema}.${written.name}` : written.name, primaryKey: [] };
	};

	parsed.forEach((source, tableIndex) => {
		const table = tables[tableIndex];
		const columnOf = (name: string) => table.columns.find((column) => key(column.name) === key(name));
		const ownLabel = draftLabel(table);
		const seen = new Set<string>();
		const apply = (foreignKey: ParsedForeignKey) => {
			const first = columnOf(foreignKey.columns[0] ?? '');
			if (!first || first.fk || seen.has(key(first.name))) {
				return;
			}
			seen.add(key(first.name));
			const target = resolve(foreignKey.table);
			const targetColumns = foreignKey.referencedColumns.length > 0 ? foreignKey.referencedColumns : target.primaryKey;
			// A table that refers to itself is a hierarchy: the reference is kept
			// like any other, and its nullable column says how many records stand
			// at the top (see Runner.self_reference in python/generate.py).
			first.fk = { table: target.label, column: targetColumns[0] ?? '', enabled: true };
			first.generator = undefined;
			if (first.fk.column === '') {
				first.notes.push({ code: 'fk-no-column', detail: target.label });
			}
			if (key(target.label) === key(ownLabel)) {
				first.notes.push({ code: 'self-reference' });
			}
			// The other columns of a key over several columns: drawn independently
			// they would name parents that do not exist. They take the values of
			// the record the first column points at.
			foreignKey.columns.slice(1).forEach((name, offset) => {
				const column = columnOf(name);
				const targetColumn = targetColumns[offset + 1];
				if (!column || column.fk) {
					return;
				}
				column.notes.push({ code: 'composite-fk', detail: foreignKey.columns.join(', ') });
				if (targetColumn && first.fk?.enabled) {
					column.generator = { id: 'related', params: { fk: first.name, column: targetColumn } };
				}
			});
		};
		for (const foreignKey of source.foreignKeys) {
			apply(foreignKey);
		}
		// A column-level REFERENCES the parser did not also list as a foreign key.
		for (const column of source.columns) {
			if (column.references) {
				apply({ columns: [column.name], table: column.references.table, referencedColumns: column.references.column ? [column.references.column] : [] });
			}
		}
		for (const column of table.columns) {
			if (!column.fk && !column.pk) {
				applyNameSuggestion(column);
			}
		}
	});

	draft.tables = tables;
	if (tables.length === 0 && draft.warnings.length === 0) {
		draft.warnings.push({ code: 'no-tables' });
	}
	return draft;
}
