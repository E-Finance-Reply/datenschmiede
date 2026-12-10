import { l10n } from './l10n';
import { Issue, OUTPUT_ISSUE_INDEX } from './table/validation';
import { ProjectIssue } from './project/validation';
import { ChainIssue } from './chain/validation';
import { ProjectChainIssue } from './project/chains';
import { FileGeneratorIssue } from './filegen/validation';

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
		case 'fk-condition-column-missing':
			return l10n.t('Foreign key column "{0}": a condition has no column selected.', label);
		case 'fk-condition-column-not-found':
			return l10n.t(
				'Foreign key column "{0}": a condition looks at column "{1}", which was not found in the referenced table. It may have been renamed or removed.',
				label,
				issue.detail ?? '',
			);
		case 'fk-condition-self-column':
			return l10n.t('Foreign key column "{0}": a condition cannot look at the foreign key column itself.', label);
		case 'fk-condition-operator-invalid':
			return l10n.t(
				'Foreign key column "{0}": a condition uses the unknown comparison "{1}" — use =, !=, <, <=, >, >= or in.',
				label,
				issue.detail ?? '',
			);
		case 'fk-condition-value-missing':
			return l10n.t('Foreign key column "{0}": the condition on column "{1}" has no value to compare with.', label, issue.detail ?? '');
		case 'fk-additional-invalid':
			return l10n.t(
				'Foreign key column "{0}": "{1}" is not a number of additional records — use a whole number from 1 on, or leave the field empty.',
				label,
				issue.detail ?? '',
			);
		case 'fk-additional-self':
			return l10n.t('Foreign key column "{0}": a reference to the table itself cannot create additional records — remove their number.', label);
		case 'fk-additional-lookup-led':
			return l10n.t(
				'Foreign key column "{0}": the referenced table gets exactly one record per row of lookup list "{1}", so no additional records can be created in it — remove their number.',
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

/**
 * Turns a {@link ChainIssue} into the localized message shown in the Problems
 * view and under the step in the chain editor.
 *
 * @param title What the chain is called (see chainNameOf in chain/model.ts).
 */
export function formatChainIssueMessage(issue: ChainIssue, title: string): string {
	const step = (issue.step ?? 0) + 1;
	const detail = issue.detail ?? '';
	switch (issue.kind) {
		case 'chain-no-steps':
			return l10n.t('Chain "{0}" has no steps yet.', title);
		case 'chain-table-missing':
			return l10n.t('Chain "{0}", step {1}: no table is selected.', title, step);
		case 'chain-table-not-found':
			return l10n.t('Chain "{0}", step {1}: table "{2}" was not found. It may have been deleted, renamed, or moved.', title, step, detail);
		case 'chain-table-lookup-led':
			return l10n.t(
				'Chain "{0}", step {1}: table "{2}" gets exactly one record per row of lookup list "{3}", so no record can be created in it for a chain.',
				title,
				step,
				detail,
				issue.detail2 ?? '',
			);
		case 'chain-link-missing':
			return l10n.t('Chain "{0}", step {1}: choose the foreign key that joins this step to the one before.', title, step);
		case 'chain-link-not-found':
			return l10n.t('Chain "{0}", step {1}: "{2}" is not a foreign key column. It may have been renamed or removed.', title, step, detail);
		case 'chain-link-unrelated':
			return l10n.t('Chain "{0}", step {1}: foreign key "{2}" does not join the table of this step to the one of the step before.', title, step, detail);
		case 'chain-link-self':
			return l10n.t(
				'Chain "{0}", step {1}: this step and the one before both use table "{2}" — a reference of a table to itself cannot be part of a chain.',
				title,
				step,
				detail,
			);
		case 'chain-link-twice':
			return l10n.t(
				'Chain "{0}", step {1}: foreign key "{2}" already joins the step before to the one before that — one column cannot point at two records.',
				title,
				step,
				detail,
			);
		case 'chain-condition-column-missing':
			return l10n.t('Chain "{0}", step {1}: a condition has no column selected.', title, step);
		case 'chain-condition-column-not-found':
			return l10n.t(
				'Chain "{0}", step {1}: a condition looks at column "{2}", which table "{3}" does not have. It may have been renamed or removed.',
				title,
				step,
				detail,
				issue.detail2 ?? '',
			);
		case 'chain-condition-operator-invalid':
			return l10n.t('Chain "{0}", step {1}: a condition uses the unknown comparison "{2}" — use =, !=, <, <=, >, >= or in.', title, step, detail);
		case 'chain-condition-value-missing':
			return l10n.t('Chain "{0}", step {1}: the condition on column "{2}" has no value to compare with.', title, step, detail);
		default:
			return issue.kind;
	}
}

/**
 * Turns a {@link ProjectChainIssue} into the localized message shown in the
 * Problems view and under the chain in the project editor.
 *
 * @param title What the chain is called (see chainTitle in project/chains.ts).
 */
export function formatProjectChainIssueMessage(issue: ProjectChainIssue, title: string): string {
	const detail = issue.detail ?? '';
	switch (issue.kind) {
		case 'chain-name-missing':
			return l10n.t('Chain {0} of this project has no name, so it is not known which chain is meant.', title);
		case 'chain-not-found':
			return l10n.t('Chain "{0}" was not found. It may have been deleted or renamed.', title);
		case 'chain-inline':
			return l10n.t(
				'Chain "{0}" is still written into the project. Chains are files of their own now — open the project in its editor to move it into one.',
				title,
			);
		case 'chain-records-missing':
			return l10n.t('Chain "{0}" has no number of chains to create.', title);
		case 'chain-records-invalid':
			return l10n.t('Chain "{0}": "{1}" is not a number of chains — use a whole number from 1 on.', title, detail);
		case 'chain-table-not-in-project':
			return l10n.t(
				'Chain "{0}", step {1}: table "{2}" is not part of this project, so a run would not generate it. Select it on the Tables tab.',
				title,
				(issue.step ?? 0) + 1,
				detail,
			);
		case 'chain-invalid':
			return l10n.t('Chain "{0}" cannot be created: its definition has problems (see {1}).', title, detail);
		default:
			return issue.kind;
	}
}

/**
 * The messages of a problem as a run reports them: a chain whose definition
 * has problems is named with each of them, instead of the pointer to its file
 * the Problems view shows (which lists them there).
 */
export function projectChainIssueRunMessages(issue: ProjectChainIssue, title: string): string[] {
	if (issue.kind === 'chain-invalid' && issue.issues && issue.issues.length > 0) {
		return issue.issues.map((own) => formatChainIssueMessage(own, title));
	}
	return [formatProjectChainIssueMessage(issue, title)];
}
