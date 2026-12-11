import { l10n } from './l10n';
import { Issue, OUTPUT_ISSUE_INDEX, RELATION_ISSUE_INDEX } from './table/validation';
import { ProjectIssue } from './project/validation';
import { FileGeneratorIssue } from './filegen/validation';
import { SetDefinition } from './setop/model';
import { SetIssue } from './setop/validation';

/**
 * The texts of the Problems view: the vscode-free checks report a problem as a
 * kind with its details (see table/validation.ts, project/validation.ts), and
 * this is where each kind gets its localized sentence — through the shared
 * translator (src/l10n.ts), so the command line prints the same sentences.
 */

/** Turns a validation {@link Issue} into the localized message shown in the Problems view. */
export function formatTableIssueMessage(issue: Issue): string {
	if (issue.columnIndex === OUTPUT_ISSUE_INDEX) {
		return formatOutputIssueMessage(issue);
	}
	if (issue.columnIndex === RELATION_ISSUE_INDEX) {
		return formatRelationIssueMessage(issue);
	}
	const label = issue.columnName.trim() || l10n.t('column {0}', issue.columnIndex + 1);
	switch (issue.kind) {
		case 'fk-missing-table':
			return l10n.t('Foreign key column "{0}" has no referenced table selected.', label);
		case 'fk-table-not-found':
			return l10n.t(
				'Foreign key column "{0}" references table "{1}", which was not found. It may have been deleted, renamed, or moved.',
				label,
				issue.detail ?? '',
			);
		case 'fk-self-column':
			return l10n.t('Foreign key column "{0}" references itself. For a hierarchy, reference the key column of the table.', label);
		case 'fk-max-depth-invalid':
			return l10n.t('Foreign key column "{0}": the maximum depth "{1}" is not a whole number from 1.', label, issue.detail ?? '');
		case 'fk-missing-column':
			return l10n.t('Foreign key column "{0}" has no referenced column selected.', label);
		case 'fk-column-not-found':
			return l10n.t(
				'Foreign key column "{0}" references column "{1}", which was not found in the referenced table. It may have been renamed or removed.',
				label,
				issue.detail ?? '',
			);
		case 'fk-deferred-self':
			return l10n.t(
				'Foreign key column "{0}": a reference to the table itself is never filled in afterwards — the mark has no effect and can be removed.',
				label,
			);
		case 'gen-missing':
			return l10n.t('Column "{0}" has no generator selected — select and configure one.', label);
		case 'gen-not-found':
			return l10n.t(
				'Column "{0}": generator "{1}" was not found. Its .tdgen file may have been deleted, or the generator was renamed.',
				label,
				issue.detail ?? '',
			);
		case 'gen-fk-only':
			return l10n.t('Column "{0}": the Foreign Key generator can only be used on foreign key columns.', label);
		case 'gen-fk-mismatch':
			return l10n.t('Column "{0}": foreign key columns always use the Foreign Key generator.', label);
		case 'gen-param-missing':
			return l10n.t('Column "{0}": generator parameter "{1}" has no value.', label, issue.paramName ?? '');
		case 'gen-param-invalid':
			return l10n.t(
				'Column "{0}": generator parameter "{1}" has an invalid value ("{2}").',
				label,
				issue.paramName ?? '',
				issue.detail ?? '',
			);
		case 'gen-table-not-found':
			return l10n.t(
				'Column "{0}": generator parameter "{1}" references table "{2}", which was not found. It may have been deleted, renamed, or moved.',
				label,
				issue.paramName ?? '',
				issue.detail ?? '',
			);
		case 'gen-column-not-found':
			return l10n.t(
				'Column "{0}": generator parameter "{1}" references column "{2}", which was not found in the referenced table.',
				label,
				issue.paramName ?? '',
				issue.detail ?? '',
			);
		case 'gen-lookup-not-found':
			return l10n.t(
				'Column "{0}": generator parameter "{1}" references lookup list "{2}", which was not found. It may have been deleted or renamed.',
				label,
				issue.paramName ?? '',
				issue.detail ?? '',
			);
		case 'gen-lookup-column-not-found':
			return l10n.t(
				'Column "{0}": generator parameter "{1}" references column "{2}", which was not found in the lookup list.',
				label,
				issue.paramName ?? '',
				issue.detail ?? '',
			);
		case 'gen-own-column-not-found':
			return l10n.t(
				'Column "{0}": parameter "{1}" references column "{2}" of this table, which does not exist (or is the column itself).',
				label,
				issue.paramName ?? '',
				issue.detail ?? '',
			);
		case 'null-invalid':
			return l10n.t(
				'Column "{0}": invalid share of empty values "{1}" — use a number from 0 to 100.',
				label,
				issue.detail ?? '',
			);
		case 'null-on-pk':
			return l10n.t('Column "{0}" is a primary key and cannot have empty values.', label);
		case 'null-on-driving-fk':
			return l10n.t(
				'Column "{0}" is the foreign key that decides the number of records and cannot have empty values.',
				label,
			);
		default:
			return issue.kind;
	}
}

/**
 * Message of a problem with a relationship of the table (relationships tab):
 * it names the relationship and, for a problem of one of its entries, the
 * foreign key column that entry is about.
 */
function formatRelationIssueMessage(issue: Issue): string {
	const relation = issue.relationName ?? String((issue.relationIndex ?? 0) + 1);
	const column = issue.columnName.trim();
	const detail = issue.detail ?? '';
	switch (issue.kind) {
		case 'relation-share-invalid':
			return l10n.t(
				'Relationship "{0}": the share "{1}" is not a number — use a number from 0 on, e.g. "70", or leave the shares of all relationships empty to share the records out evenly.',
				relation,
				detail,
			);
		case 'relation-share-missing':
			return l10n.t('Relationship "{0}": the share is missing — once one relationship of the table has a share, all of them need one.', relation);
		case 'relation-share-zero':
			return l10n.t(
				'Relationship "{0}": the shares of all relationships are 0, so none of them would get a record — give at least one a share above 0.',
				relation,
			);
		case 'relation-share-unused':
			return l10n.t(
				'Relationship "{0}": the share "{1}" has no effect — a foreign key decides the number of records of this table, and every relationship gets records for the records that foreign key can point at in it.',
				relation,
				detail,
			);
		case 'relation-key-column-missing':
			return l10n.t('Relationship "{0}": an entry names no foreign key column, so its conditions are not applied.', relation);
		case 'relation-key-column-not-found':
			return l10n.t(
				'Relationship "{0}": "{1}" is no foreign key column of this table, so the conditions set for it are not applied. It may have been renamed or removed, or is no foreign key any more.',
				relation,
				column,
			);
		case 'relation-key-duplicate':
			return l10n.t('Relationship "{0}": foreign key column "{1}" has more than one entry — only the first one counts.', relation, column);
		case 'fk-condition-column-missing':
			return l10n.t('Relationship "{0}", foreign key column "{1}": a condition has no column selected.', relation, column);
		case 'fk-condition-column-not-found':
			return l10n.t(
				'Relationship "{0}", foreign key column "{1}": a condition looks at column "{2}", which was not found in the referenced table. It may have been renamed or removed.',
				relation,
				column,
				detail,
			);
		case 'fk-condition-self-column':
			return l10n.t('Relationship "{0}", foreign key column "{1}": a condition cannot look at the foreign key column itself.', relation, column);
		case 'fk-condition-operator-invalid':
			return l10n.t(
				'Relationship "{0}", foreign key column "{1}": a condition uses the unknown comparison "{2}" — use =, !=, <, <=, >, >= or in.',
				relation,
				column,
				detail,
			);
		case 'fk-condition-connector-invalid':
			return l10n.t('Relationship "{0}", foreign key column "{1}": a condition is joined by "{2}" — use "and" or "or".', relation, column, detail);
		case 'fk-condition-value-missing':
			return l10n.t('Relationship "{0}", foreign key column "{1}": the condition on column "{2}" has no value to compare with.', relation, column, detail);
		case 'fk-create-missing-self':
			return l10n.t(
				'Relationship "{0}", foreign key column "{1}": a reference to the table itself cannot create missing records — untick "Create missing records".',
				relation,
				column,
			);
		case 'fk-create-missing-lookup-led':
			return l10n.t(
				'Relationship "{0}", foreign key column "{1}": the referenced table gets exactly one record per row of lookup list "{2}", so no missing records can be created in it — untick "Create missing records".',
				relation,
				column,
				detail,
			);
		default:
			return issue.kind;
	}
}

/** Message of a problem in the JSON/XML target structure (schema/mapping tabs). */
function formatOutputIssueMessage(issue: Issue): string {
	const path = issue.nodePath?.trim() || l10n.t('(unnamed)');
	switch (issue.kind) {
		case 'output-node-unnamed':
			return l10n.t('Structure node "{0}" has no name — it cannot be written without one.', path);
		case 'output-mapping-missing':
			return l10n.t('Structure node "{0}" has no column mapped to it.', path);
		case 'output-mapping-column-not-found':
			return l10n.t(
				'Structure node "{0}" is mapped to column "{1}", which does not exist in this table. It may have been renamed or removed.',
				path,
				issue.detail ?? '',
			);
		case 'output-children-table-missing':
			return l10n.t('Structure node "{0}" nests child records, but no table is selected for them.', path);
		case 'output-children-table-not-found':
			return l10n.t(
				'Structure node "{0}" nests the records of table "{1}", which was not found. It may have been deleted or renamed.',
				path,
				issue.detail ?? '',
			);
		case 'output-children-via-invalid':
			return l10n.t(
				'Structure node "{0}": "{1}" is no foreign key to the table the records are nested in, so nothing tells which record they belong to.',
				path,
				issue.detail ?? '',
			);
		case 'output-field-width':
			return l10n.t('Fixed-length field "{0}" has no width — every field needs at least one character.', path);
		case 'output-field-column-missing':
			return l10n.t('Fixed-length field "{0}" has no column selected.', path);
		case 'driving-lookup-not-found':
			return l10n.t(
				'This table is led by lookup list "{0}", which was not found. It may have been deleted or renamed.',
				issue.detail ?? '',
			);
		case 'output-filegen-not-found':
			return l10n.t(
				'This table is written by file generator "{0}", which was not found. Its .filegen file may have been deleted, or the generator was renamed.',
				issue.detail ?? '',
			);
		// The values a table sets for the parameters of its file generator are
		// checked like those of a column generator, hence the same kinds.
		case 'gen-param-missing':
			return l10n.t('File generator parameter "{0}" has no value.', issue.paramName ?? '');
		case 'gen-param-invalid':
			return l10n.t('File generator parameter "{0}" has an invalid value ("{1}").', issue.paramName ?? '', issue.detail ?? '');
		case 'gen-table-not-found':
			return l10n.t(
				'File generator parameter "{0}" references table "{1}", which was not found. It may have been deleted, renamed, or moved.',
				issue.paramName ?? '',
				issue.detail ?? '',
			);
		case 'gen-column-not-found':
			return l10n.t(
				'File generator parameter "{0}" references column "{1}", which was not found in the referenced table.',
				issue.paramName ?? '',
				issue.detail ?? '',
			);
		case 'gen-lookup-not-found':
			return l10n.t(
				'File generator parameter "{0}" references lookup list "{1}", which was not found. It may have been deleted or renamed.',
				issue.paramName ?? '',
				issue.detail ?? '',
			);
		case 'gen-lookup-column-not-found':
			return l10n.t(
				'File generator parameter "{0}" references column "{1}", which was not found in the lookup list.',
				issue.paramName ?? '',
				issue.detail ?? '',
			);
		case 'gen-own-column-not-found':
			return l10n.t(
				'File generator parameter "{0}" references column "{1}" of this table, which does not exist or is not written to the file.',
				issue.paramName ?? '',
				issue.detail ?? '',
			);
		case 'output-format-unknown':
			return l10n.t('Unknown file type "{0}" — a run cannot write this table.', issue.detail ?? '');
		case 'output-parquet-scale':
			return l10n.t(
				'Invalid number of decimal places "{0}" for Parquet — use a whole number from 0 to 38, or leave it empty.',
				issue.detail ?? '',
			);
		case 'output-field-column-not-found':
			return l10n.t(
				'Fixed-length field "{0}" uses column "{1}", which does not exist in this table. It may have been renamed or removed.',
				path,
				issue.detail ?? '',
			);
		default:
			return issue.kind;
	}
}

/** Turns a {@link FileGeneratorIssue} into the localized message shown in the Problems view. */
export function formatFileGeneratorIssueMessage(issue: FileGeneratorIssue): string {
	switch (issue.kind) {
		case 'filegen-missing-name':
			return l10n.t('This file generator has no name — no table can select it as its file type without one.');
		case 'filegen-structure-invalid':
			return l10n.t('Unknown structure "{0}" — use "none", "json" or "xml". It is treated as "none".', issue.detail ?? '');
		case 'filegen-extension-invalid':
			return l10n.t(
				'The file extension "{0}" holds characters a file name cannot have — a run replaces them.',
				issue.detail ?? '',
			);
		case 'filegen-empty-write':
			return l10n.t('The write method has no code — every table using this file generator gets an empty file.');
		default:
			return issue.kind;
	}
}

/**
 * The message for a problem with the output settings of a set operation: the
 * one a table gets (see formatTableIssueMessage), except where that would call
 * the set operation a table.
 */
export function formatSetOutputIssueMessage(issue: Issue): string {
	switch (issue.kind) {
		case 'output-filegen-not-found':
			return l10n.t(
				'This set operation is written by file generator "{0}", which was not found. Its .filegen file may have been deleted, or the generator was renamed.',
				issue.detail ?? '',
			);
		case 'output-format-unknown':
			return l10n.t('Unknown file type "{0}" — a run cannot write this set operation.', issue.detail ?? '');
		default:
			return formatTableIssueMessage(issue);
	}
}

/**
 * Turns a {@link SetIssue} into the localized message shown in the Problems
 * view. The set operation itself supplies the names the message uses: a result
 * column and a table are named, not numbered, wherever they have a name.
 */
export function formatSetIssueMessage(issue: SetIssue, set: SetDefinition): string {
	const columnIndex = issue.columnIndex ?? 0;
	const operandIndex = issue.operandIndex ?? 0;
	const column = (set.columns[columnIndex] ?? '').trim() || l10n.t('column {0}', columnIndex + 1);
	const table = (set.operands[operandIndex]?.table ?? '').trim() || l10n.t('table {0}', operandIndex + 1);
	switch (issue.kind) {
		case 'set-operands-missing':
			return l10n.t('A set operation combines two or more tables — add the tables to combine.');
		case 'set-columns-missing':
			return l10n.t('This set operation has no result columns — its file would hold no values.');
		case 'set-column-unnamed':
			return l10n.t('Result column {0} has no name.', columnIndex + 1);
		case 'set-column-duplicate':
			return l10n.t('Result column name "{0}" is used more than once.', issue.detail ?? '');
		case 'set-operand-table-missing':
			return l10n.t('Table {0} of the set operation is not selected yet.', operandIndex + 1);
		case 'set-operand-table-not-found':
			return l10n.t(
				'The set operation reads table "{0}", which was not found. It may have been deleted, renamed, or moved.',
				issue.detail ?? '',
			);
		case 'set-operand-operation-invalid':
			return l10n.t('Table "{0}": unknown operation "{1}" — use union, union_all, intersect or minus.', table, issue.detail ?? '');
		case 'set-operand-column-missing':
			return l10n.t('Table "{0}" has no column selected for result column "{1}".', table, column);
		case 'set-operand-column-not-found':
			return l10n.t(
				'Result column "{0}": column "{1}" was not found in table "{2}". It may have been renamed or removed.',
				column,
				issue.detail ?? '',
				table,
			);
		case 'set-operand-type-mismatch':
			return l10n.t(
				'Result column "{0}": column "{1}" of table "{2}" has the data type {3}, the first table supplies {4} — two records only count as the same where their values are equal as generated.',
				column,
				issue.detail ?? '',
				table,
				issue.types?.[0] ?? '',
				issue.types?.[1] ?? '',
			);
		default:
			return issue.kind;
	}
}

/** Turns a {@link ProjectIssue} into the localized message shown in the Problems view. */
export function formatProjectIssueMessage(issue: ProjectIssue): string {
	switch (issue.kind) {
		case 'missing-records':
			return l10n.t('Table "{0}" has no number of records to generate.', issue.label);
		case 'invalid-records-range-separator':
			return l10n.t(
				'Table "{0}": invalid range "{1}" — write ranges with two dots, e.g. "1..3".',
				issue.label,
				issue.detail ?? '',
			);
		case 'invalid-records':
			return l10n.t(
				'Table "{0}": invalid number of records "{1}" (use e.g. "100", or "5"/"1..3" for referenced tables).',
				issue.label,
				issue.detail ?? '',
			);
		case 'table-missing':
			return l10n.t('Table file "{0}" was not found. It may have been deleted, renamed, or moved.', issue.path);
		case 'required-table-missing':
			return l10n.t(
				'Table "{0}" needs table "{1}" for a foreign key, a generator or the records nested in its file, but "{1}" is not part of this project, so a run would not generate it. Select it on the Tables tab.',
				issue.label,
				issue.detail ?? '',
			);
		case 'set-missing':
			return l10n.t('Set operation file "{0}" was not found. It may have been deleted, renamed, or moved.', issue.path);
		case 'set-table-missing':
			return l10n.t(
				'Set operation "{0}" reads table "{1}", but "{1}" is not part of this project, so a run would not generate it. Select it on the Tables tab.',
				issue.label,
				issue.detail ?? '',
			);
		case 'unique-fk-cardinality':
			return l10n.t(
				'Table "{0}": the foreign key that decides its records must be unique, so every referenced record can have one record here at most — use "1" or "0..1" instead of "{1}".',
				issue.label,
				issue.detail ?? '',
			);
		case 'invalid-seed':
			return l10n.t('Invalid seed "{0}" — use a whole number, e.g. "42".', issue.detail ?? '');
		case 'invalid-reference-date':
			return l10n.t(
				'Invalid reference date "{0}" — use a date such as "2026-01-31", optionally with a time ("2026-01-31 14:30").',
				issue.detail ?? '',
			);
		default:
			return issue.kind;
	}
}
