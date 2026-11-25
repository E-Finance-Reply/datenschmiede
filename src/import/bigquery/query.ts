/**
 * The query whose saved result the BigQuery import reads.
 *
 * The extension never talks to BigQuery: it has no credentials and makes no
 * connection. The user runs this query themselves — in the console, with `bq
 * query` — and saves the result as CSV or JSON; the import reads that file
 * (see resultReader.ts).
 *
 * The query asks INFORMATION_SCHEMA.TABLES for one thing per table: its `ddl`,
 * the CREATE TABLE statement BigQuery itself writes for it. That statement has
 * everything a table definition needs — columns with nested types, NOT NULL,
 * descriptions, primary and foreign keys — in one cell that survives a CSV
 * export, and it goes through the same reader as any SQL script.
 *
 * Free of any vscode dependency.
 */

/**
 * What may stand for a dataset: `dataset` or `project.dataset`, in the
 * characters BigQuery allows for either — a project may carry its
 * organisation's domain in front (`example.com:project`). Anything else is
 * refused rather than escaped: the text goes into a query the user is going
 * to run.
 */
const DATASET_PATTERN = /^(?:(?:[A-Za-z0-9][A-Za-z0-9.-]*:)?[A-Za-z0-9][A-Za-z0-9_-]*\.)?[A-Za-z0-9_]+$/;

/** Whether a text names a dataset (see DATASET_PATTERN). */
export function isDatasetName(text: string): boolean {
	return DATASET_PATTERN.test(text.trim());
}

/**
 * The query for a dataset.
 *
 * @param dataset `dataset` or `project.dataset`; has to pass isDatasetName.
 * @param withRowCounts Also asks for the number of rows per table, from the
 *   dataset's `__TABLES__`. Off by default: where that table cannot be read,
 *   the whole query would fail for the sake of a number.
 */
export function bigQuerySchemaQuery(dataset: string, withRowCounts: boolean): string {
	const name = dataset.trim();
	const lines = [
		'-- Datenschmiede: schema of a BigQuery dataset.',
		'-- Run this query, save the result as CSV or JSON, and open the saved file',
		'-- with "Datenschmiede: Import Tables…" > "BigQuery schema export".',
		'SELECT',
		'  t.table_schema,',
		'  t.table_name,',
		'  t.table_type,',
		withRowCounts ? '  s.row_count,' : null,
		'  t.ddl',
		`FROM \`${name}\`.INFORMATION_SCHEMA.TABLES AS t`,
		withRowCounts ? `LEFT JOIN \`${name}.__TABLES__\` AS s ON s.table_id = t.table_name` : null,
		"WHERE t.table_type = 'BASE TABLE'",
		'ORDER BY t.table_name',
	];
	return `${lines.filter((line) => line !== null).join('\n')}\n`;
}
