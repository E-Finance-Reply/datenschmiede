import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StructureNode } from '../../table/model';
import { parseTableText } from '../../table/toml';
import { defaultImportOptions } from '../model';
import { planImport } from '../plan';
import { EMPTY_WORKSPACE, planIssues } from '../testing';
import { bigQuerySchemaQuery, isDatasetName } from './query';
import { readExport, readExportRows } from './resultReader';
import { bigQueryExportToDraft } from './toDraft';

const DATASETS: [name: string, valid: boolean][] = [
	['sales', true],
	['my-project.sales', true],
	['my-project.sales_2024', true],
	['domain.com:project.sales', true],
	[' sales ', true],
	['', false],
	['a.b.c', false],
	['sales`; DROP TABLE x; --', false],
	['sales data', false],
	['project.sa-les', false],
	['.sales', false],
];

for (const [name, valid] of DATASETS) {
	test(`${JSON.stringify(name)} ${valid ? 'names' : 'does not name'} a dataset`, () => {
		assert.equal(isDatasetName(name), valid);
	});
}

test('the query asks one dataset for its tables and their ddl', () => {
	const query = bigQuerySchemaQuery(' my-project.sales ', false);
	assert.match(query, /FROM `my-project\.sales`\.INFORMATION_SCHEMA\.TABLES AS t/);
	assert.match(query, /t\.ddl/);
	assert.match(query, /WHERE t\.table_type = 'BASE TABLE'/);
	assert.doesNotMatch(query, /__TABLES__|row_count/);
});

test('row counts are an addition to the query, not part of it', () => {
	const query = bigQuerySchemaQuery('sales', true);
	assert.match(query, /s\.row_count,/);
	assert.match(query, /LEFT JOIN `sales\.__TABLES__` AS s ON s\.table_id = t\.table_name/);
});

const CUSTOMERS_DDL = [
	'CREATE TABLE `my-project.sales.customers`',
	'(',
	'  customer_id INT64 NOT NULL OPTIONS(description="Key, counted up"),',
	'  email STRING NOT NULL,',
	'  address STRUCT<street STRING, city STRING, geo STRUCT<lat FLOAT64, lng FLOAT64>>,',
	'  tags ARRAY<STRING>,',
	'  PRIMARY KEY (customer_id) NOT ENFORCED',
	')',
	'OPTIONS(',
	'  description="Who buys"',
	');',
].join('\n');

const ORDERS_DDL = [
	'CREATE TABLE `my-project.sales.orders`',
	'(',
	'  order_id INT64 NOT NULL,',
	'  customer_id INT64 NOT NULL,',
	'  amount NUMERIC(12, 2),',
	'  placed_at TIMESTAMP,',
	'  PRIMARY KEY (order_id) NOT ENFORCED,',
	'  FOREIGN KEY (customer_id) REFERENCES `my-project.sales.customers`(customer_id) NOT ENFORCED',
	')',
	'PARTITION BY DATE(placed_at);',
].join('\n');

const VIEW_DDL = 'CREATE VIEW `my-project.sales.big_orders` AS SELECT * FROM `my-project.sales.orders` WHERE amount > 100;';

/** A CSV cell the way BigQuery's export writes one: quoted, quotes doubled, line breaks kept. */
const quoted = (text: string) => `"${text.replace(/"/g, '""')}"`;

const CSV_EXPORT = [
	'table_schema,table_name,table_type,row_count,ddl',
	`sales,customers,BASE TABLE,2000,${quoted(CUSTOMERS_DDL)}`,
	`sales,orders,BASE TABLE,12500,${quoted(ORDERS_DDL)}`,
	`sales,big_orders,VIEW,,${quoted(VIEW_DDL)}`,
].join('\n');

const JSON_EXPORT = JSON.stringify([
	{ table_schema: 'sales', table_name: 'customers', table_type: 'BASE TABLE', row_count: '2000', ddl: CUSTOMERS_DDL },
	{ table_schema: 'sales', table_name: 'orders', table_type: 'BASE TABLE', row_count: 12500, ddl: ORDERS_DDL },
	{ table_schema: 'sales', table_name: 'big_orders', table_type: 'VIEW', row_count: null, ddl: VIEW_DDL },
]);

const JSONL_EXPORT = (JSON.parse(JSON_EXPORT) as unknown[]).map((row) => JSON.stringify(row)).join('\n');

test('rows are read from CSV, a JSON array and JSON Lines alike', () => {
	for (const content of [CSV_EXPORT, JSON_EXPORT, JSONL_EXPORT, `﻿${CSV_EXPORT}`]) {
		const rows = readExportRows(content);
		assert.deepEqual(rows.map((row) => [row.table_name, row.table_type, row.row_count]), [
			['customers', 'BASE TABLE', '2000'],
			['orders', 'BASE TABLE', '12500'],
			['big_orders', 'VIEW', null],
		]);
		assert.equal(rows[0].ddl, CUSTOMERS_DDL);
	}
});

test('column names of a result are matched without regard to case', () => {
	const rows = readExportRows('TABLE_NAME;DDL\nt;x\n');
	assert.deepEqual(rows, [{ table_name: 't', ddl: 'x' }]);
});

test('a file that is no result yields no rows', () => {
	assert.deepEqual(readExportRows(''), []);
	assert.deepEqual(readExportRows('[{"a": 1'), []);
	assert.deepEqual(readExportRows('{"a": 1}\nnot json\n{"a": 2}'), [{ a: '1' }, { a: '2' }]);
});

for (const [format, content] of [
	['CSV', CSV_EXPORT],
	['JSON', JSON_EXPORT],
	['JSON Lines', JSONL_EXPORT],
] as const) {
	test(`a ${format} export with ddl: tables, keys, descriptions, row counts; views are left out`, () => {
		const read = readExport(content);
		assert.equal(read.shape, 'ddl');
		assert.deepEqual(read.script.warnings, []);
		assert.deepEqual(read.script.tables.map((table) => table.nameParts.join('.')), ['my-project.sales.customers', 'my-project.sales.orders']);
		assert.deepEqual([...read.rowCounts], [
			['my-project.sales.customers', 2000],
			['my-project.sales.orders', 12500],
		]);

		const draft = bigQueryExportToDraft(content);
		assert.equal(draft.source, 'bigquery');
		assert.equal(draft.dialect, 'bigquery');
		const [customers, orders] = draft.tables;
		assert.deepEqual([customers.schema, customers.name, customers.description, customers.records], ['sales', 'customers', 'Who buys', '2000']);
		assert.deepEqual([orders.schema, orders.name, orders.records], ['sales', 'orders', '12500']);
		// 12,500 orders of 2,000 customers: about six each.
		assert.deepEqual([customers.recordsPerParent, orders.recordsPerParent], ['', '6']);
		assert.deepEqual(orders.columns[1].fk, { table: 'sales.customers', column: 'customer_id', enabled: true });
		assert.equal(customers.columns[0].description, 'Key, counted up');
	});
}

test('nested and repeated fields become flat columns named by their path', () => {
	const [customers] = bigQueryExportToDraft(CSV_EXPORT).tables;
	assert.deepEqual(
		customers.columns.map((column) => [column.name, column.type, column.pk, column.notes.map((note) => `${note.code}:${note.detail ?? ''}`)]),
		[
			['customer_id', 'integer', true, []],
			['email', 'email', false, []],
			['address_street', 'string', false, ['flattened:address.street']],
			['address_city', 'string', false, ['flattened:address.city']],
			['address_geo_lat', 'float', false, ['flattened:address.geo.lat']],
			['address_geo_lng', 'float', false, ['flattened:address.geo.lng']],
			['tags', 'string', false, ['flattened:tags']],
		],
	);
	assert.deepEqual(customers.notes, [{ code: 'nested-json' }]);
	// What a name says still counts for a nested field.
	assert.equal(customers.columns[3].generator?.params.provider, 'city');
});

/** A structure as `name:kind(source)` with its children indented, for comparing at a glance. */
function outline(nodes: StructureNode[], depth = 0): string[] {
	return nodes.flatMap((node) => [
		`${'  '.repeat(depth)}${node.name}:${node.kind}${node.kind === 'value' ? `(${node.source})` : ''}`,
		...outline(node.children, depth + 1),
	]);
}

test('the nesting is written down as the JSON structure of the table', () => {
	const draft = bigQueryExportToDraft(CSV_EXPORT);
	const plan = planImport(draft, { ...defaultImportOptions(draft, ''), projectName: 'sales' }, EMPTY_WORKSPACE);
	assert.deepEqual(plan.problems, []);
	assert.deepEqual(planIssues(plan), []);

	const customers = parseTableText(plan.files[0].text);
	assert.equal(customers.output.format, 'json');
	assert.equal(customers.output.json.jsonLines, true);
	assert.deepEqual(outline(customers.output.json.nodes), [
		'customer_id:value(customer_id)',
		'email:value(email)',
		'address:object',
		'  street:value(address_street)',
		'  city:value(address_city)',
		'  geo:object',
		'    lat:value(address_geo_lat)',
		'    lng:value(address_geo_lng)',
		'tags:array',
		'  tags:value(tags)',
	]);
	// A flat table of the same dataset goes back as a script.
	const orders = parseTableText(plan.files[1].text);
	assert.equal(orders.output.format, 'sql');
	assert.equal(orders.output.sql.dialect, 'bigquery');
});

test('a repeated record is an array of objects, and a path never takes the name of a real column', () => {
	const ddl = 'CREATE TABLE `p.d.t` (id INT64, items ARRAY<STRUCT<sku STRING, qty INT64>>, items_sku STRING);';
	const draft = bigQueryExportToDraft(JSON.stringify([{ table_name: 't', ddl }]));
	const [table] = draft.tables;
	assert.deepEqual(table.columns.map((column) => column.name), ['id', 'items_sku_2', 'items_qty', 'items_sku']);
	assert.deepEqual(outline(table.output?.json.nodes ?? []), [
		'id:value(id)',
		'items:array',
		'  items:object',
		'    sku:value(items_sku_2)',
		'    qty:value(items_qty)',
		'items_sku:value(items_sku)',
	]);
});

const COLUMNS_EXPORT = [
	'table_catalog,table_schema,table_name,column_name,ordinal_position,is_nullable,data_type',
	'my-project,sales,orders,amount,3,YES,"NUMERIC(12, 2)"',
	'my-project,sales,orders,order_id,1,NO,INT64',
	'my-project,sales,orders,customer,2,YES,"STRUCT<id INT64, name STRING>"',
	'my-project,sales,regions,code,1,NO,STRING',
].join('\n');

test('an export of COLUMNS gives tables without keys, and says so', () => {
	const draft = bigQueryExportToDraft(COLUMNS_EXPORT);
	assert.deepEqual(draft.tables.map((table) => `${table.schema}.${table.name}`), ['sales.orders', 'sales.regions']);
	assert.deepEqual(
		draft.tables[0].columns.map((column) => [column.name, column.type, column.nullable, column.pk]),
		[
			['order_id', 'integer', false, false],
			['customer_id', 'integer', true, false],
			['customer_name', 'string', true, false],
			['amount', 'decimal', true, false],
		],
	);
	assert.deepEqual(draft.warnings, [{ code: 'export-no-keys' }]);
});

test('an export of COLUMN_FIELD_PATHS counts each column once and keeps its description', () => {
	const content = JSON.stringify([
		{ table_schema: 'sales', table_name: 'orders', column_name: 'customer', field_path: 'customer', data_type: 'STRUCT<id INT64>', description: 'Who ordered' },
		{ table_schema: 'sales', table_name: 'orders', column_name: 'customer', field_path: 'customer.id', data_type: 'INT64', description: null },
		{ table_schema: 'sales', table_name: 'orders', column_name: 'order_id', field_path: 'order_id', data_type: 'INT64', description: 'Key' },
	]);
	const [orders] = bigQueryExportToDraft(content).tables;
	assert.deepEqual(orders.columns.map((column) => [column.name, column.description]), [
		['customer_id', ''],
		['order_id', 'Key'],
	]);
});

test('a file that is no schema export is told apart from an empty one', () => {
	const other = bigQueryExportToDraft('name,amount\nx,1\n');
	assert.deepEqual(other.tables, []);
	assert.deepEqual(other.warnings, [{ code: 'export-unknown', detail: 'name, amount' }]);
	assert.deepEqual(bigQueryExportToDraft('').warnings, [{ code: 'export-unknown', detail: '' }]);
});
