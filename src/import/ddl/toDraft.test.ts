import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultImportOptions } from '../model';
import { planImport } from '../plan';
import { EMPTY_WORKSPACE, importOptions, planIssues } from '../testing';
import { parseDdl } from './parser';
import { ddlToDraft, schemaAndName } from './toDraft';

const NAMES: [parts: string[], schema: string, name: string][] = [
	[['orders'], '', 'orders'],
	[['shop', 'orders'], 'shop', 'orders'],
	[['my-project', 'shop', 'orders'], 'shop', 'orders'],
	[['srv', 'db', 'dbo', 'Orders'], 'dbo', 'Orders'],
	[[], '', ''],
];

for (const [parts, schema, name] of NAMES) {
	test(`schemaAndName(${JSON.stringify(parts)})`, () => {
		assert.deepEqual(schemaAndName(parts), { schema, name });
	});
}

const POSTGRES = `
CREATE TABLE shop.customers (
	customer_id SERIAL PRIMARY KEY,
	email VARCHAR(120) NOT NULL UNIQUE,
	first_name VARCHAR(60),
	status VARCHAR(10) NOT NULL DEFAULT 'new',
	balance NUMERIC(12, 2),
	created_at TIMESTAMP WITH TIME ZONE NOT NULL,
	payload JSONB
);
COMMENT ON TABLE shop.customers IS 'People who buy';
COMMENT ON COLUMN shop.customers.email IS 'Login name';

CREATE TABLE shop.orders (
	order_id BIGINT PRIMARY KEY,
	customer_id INT NOT NULL REFERENCES shop.customers (customer_id),
	placed_on DATE NOT NULL,
	note TEXT
);
CREATE INDEX ix_orders_customer ON shop.orders (customer_id);
`;

test('PostgreSQL: tables, keys, comments and a counter', () => {
	const draft = ddlToDraft(parseDdl(POSTGRES));
	assert.equal(draft.dialect, 'postgres');
	assert.deepEqual(draft.tables.map((table) => [table.schema, table.name, table.description]), [
		['shop', 'customers', 'People who buy'],
		['shop', 'orders', ''],
	]);
	const [customers, orders] = draft.tables;
	assert.deepEqual(
		customers.columns.map((column) => [column.name, column.type, column.pk, column.unique, column.nullable, column.generator?.id]),
		[
			['customer_id', 'integer', true, false, false, 'sequence'],
			['email', 'email', false, true, false, undefined],
			['first_name', 'string', false, false, true, 'faker'],
			['status', 'string', false, false, false, undefined],
			['balance', 'decimal', false, false, true, undefined],
			['created_at', 'datetime', false, false, false, undefined],
			['payload', 'json', false, false, true, undefined],
		],
	);
	assert.equal(customers.columns[1].description, 'Login name');
	assert.equal(customers.columns[4].sourceType.replace(/\s+/g, ''), 'NUMERIC(12,2)');
	assert.deepEqual(orders.columns[1].fk, { table: 'shop.customers', column: 'customer_id', enabled: true });
	// One statement of the script defines no table.
	assert.deepEqual(draft.warnings, [{ code: 'skipped-statements', detail: '1' }]);
});

test('an imported script plans files that have nothing to complain about', () => {
	const draft = ddlToDraft(parseDdl(POSTGRES));
	const options = { ...defaultImportOptions(draft, ''), projectName: 'shop' };
	const plan = planImport(draft, options, EMPTY_WORKSPACE);
	assert.deepEqual(plan.problems, []);
	assert.deepEqual(plan.warnings, []);
	assert.deepEqual(
		plan.files.map((file) => file.path),
		['tables/shop/customers.td', 'tables/shop/orders.td', 'shop.tdproject'],
	);
	assert.deepEqual(planIssues(plan), []);
	// It goes back to the database it came from.
	assert.match(plan.files[0].text, /format = "sql"/);
	assert.match(plan.files[0].text, /dialect = "postgres"/);
});

const SQLSERVER = `
CREATE TABLE [dbo].[Customers] (
	[CustomerId] INT IDENTITY(1,1) NOT NULL,
	[Name] NVARCHAR(100) NOT NULL,
	[Notes] NVARCHAR(MAX) NULL,
	[RowVer] ROWVERSION,
	[Id] UNIQUEIDENTIFIER NOT NULL,
	CONSTRAINT [PK_Customers] PRIMARY KEY CLUSTERED ([CustomerId] ASC)
)
GO
CREATE TABLE [dbo].[Orders] (
	[OrderId] INT NOT NULL PRIMARY KEY,
	[CustomerId] INT NOT NULL,
	[Total] MONEY NULL
)
GO
ALTER TABLE [dbo].[Orders] ADD CONSTRAINT [FK_Orders_Customers] FOREIGN KEY ([CustomerId]) REFERENCES [dbo].[Customers] ([CustomerId])
GO
`;

test('SQL Server: bracket names, identity, a foreign key added later', () => {
	const draft = ddlToDraft(parseDdl(SQLSERVER));
	assert.equal(draft.dialect, 'sqlserver');
	const [customers, orders] = draft.tables;
	assert.deepEqual([customers.schema, customers.name], ['dbo', 'Customers']);
	assert.deepEqual(
		customers.columns.map((column) => [column.name, column.type, column.pk, column.generator?.id]),
		[
			['CustomerId', 'integer', true, 'sequence'],
			['Name', 'string', false, undefined],
			['Notes', 'text', false, undefined],
			['RowVer', 'string', false, undefined],
			['Id', 'uuid', false, undefined],
		],
	);
	assert.deepEqual(customers.columns[3].notes[0]?.code, 'type-rowversion');
	assert.deepEqual(orders.columns[1].fk, { table: 'dbo.Customers', column: 'CustomerId', enabled: true });
	assert.deepEqual(planIssues(planImport(draft, importOptions(), EMPTY_WORKSPACE)), []);
});

const MYSQL = `
# Shop
CREATE TABLE \`products\` (
	\`sku\` VARCHAR(20) NOT NULL COMMENT 'Stock keeping unit',
	\`size\` ENUM('S','M','L','X,L') NOT NULL DEFAULT 'M',
	\`active\` TINYINT(1) NOT NULL DEFAULT 1,
	\`stock\` INT UNSIGNED NOT NULL,
	\`key\` VARCHAR(10),
	PRIMARY KEY (\`sku\`),
	KEY \`ix_size\` (\`size\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='Things for sale';
`;

test('MySQL: backticks, ENUM values, comments', () => {
	const draft = ddlToDraft(parseDdl(MYSQL));
	assert.equal(draft.dialect, 'mysql');
	const [products] = draft.tables;
	assert.deepEqual([products.schema, products.name], ['', 'products']);
	assert.deepEqual(
		products.columns.map((column) => [column.name, column.type, column.pk]),
		[
			['sku', 'string', true],
			['size', 'string', false],
			['active', 'boolean', false],
			['stock', 'integer', false],
			['key', 'string', false],
		],
	);
	assert.equal(products.columns[0].description, 'Stock keeping unit');
	// A comma inside a value is escaped the way the choice generator reads it.
	assert.deepEqual(products.columns[1].generator, { id: 'choice', params: { values: 'S, M, L, X\\,L' } });
	assert.deepEqual(planIssues(planImport(draft, importOptions(), EMPTY_WORKSPACE)), []);
});

const BIGQUERY = `
CREATE TABLE \`my-project.sales.orders\` (
	order_id INT64 NOT NULL,
	customer STRUCT<id INT64, name STRING>,
	tags ARRAY<STRING>,
	amount NUMERIC(10, 2) OPTIONS(description="Net amount"),
	placed_at TIMESTAMP,
	PRIMARY KEY (order_id) NOT ENFORCED
)
PARTITION BY DATE(placed_at)
OPTIONS(description="All orders");
`;

test('BigQuery: the dataset is the schema, the project is left out', () => {
	const draft = ddlToDraft(parseDdl(BIGQUERY));
	assert.equal(draft.dialect, 'bigquery');
	const [orders] = draft.tables;
	assert.deepEqual([orders.schema, orders.name, orders.sourceName, orders.description], ['sales', 'orders', 'my-project.sales.orders', 'All orders']);
	assert.deepEqual(
		orders.columns.map((column) => [column.name, column.type, column.pk, column.notes.map((note) => note.code)]),
		[
			['order_id', 'integer', true, []],
			['customer', 'json', false, ['type-struct']],
			['tags', 'json', false, ['type-array']],
			['amount', 'decimal', false, []],
			['placed_at', 'datetime', false, []],
		],
	);
	assert.equal(orders.columns[3].description, 'Net amount');
	assert.deepEqual(planIssues(planImport(draft, importOptions(), EMPTY_WORKSPACE)), []);
});

const COMPOSITE = `
CREATE TABLE order_lines (
	order_id INT NOT NULL,
	line_no INT NOT NULL,
	PRIMARY KEY (order_id, line_no)
);
CREATE TABLE shipments (
	shipment_id INT PRIMARY KEY,
	order_id INT NOT NULL,
	line_no INT NOT NULL,
	FOREIGN KEY (order_id, line_no) REFERENCES order_lines (order_id, line_no)
);
`;

test('a foreign key over several columns: one real reference, the rest follows it', () => {
	const draft = ddlToDraft(parseDdl(COMPOSITE));
	const [lines, shipments] = draft.tables;
	assert.deepEqual(lines.columns.map((column) => column.pk), [true, true]);
	const [, orderId, lineNo] = shipments.columns;
	assert.deepEqual(orderId.fk, { table: 'order_lines', column: 'order_id', enabled: true });
	assert.equal(lineNo.fk, null);
	assert.deepEqual(lineNo.generator, { id: 'related', params: { fk: 'order_id', column: 'line_no' } });
	assert.deepEqual(lineNo.notes, [{ code: 'composite-fk', detail: 'order_id, line_no' }]);
	assert.deepEqual(planIssues(planImport(draft, importOptions(), EMPTY_WORKSPACE)), []);
});

test('a reference without a column means the primary key of the target', () => {
	const draft = ddlToDraft(parseDdl('CREATE TABLE a (id INT PRIMARY KEY); CREATE TABLE b (a_id INT REFERENCES a);'));
	assert.deepEqual(draft.tables[1].columns[0].fk, { table: 'a', column: 'id', enabled: true });
});

test('a reference to a table of the workspace is resolved there, without regard to case', () => {
	const script = parseDdl('CREATE TABLE orders (id INT PRIMARY KEY, customer INT REFERENCES CUSTOMERS, region INT REFERENCES geo.regions (code), x INT REFERENCES nowhere);');
	const draft = ddlToDraft(script, [
		{ label: 'shop.customers', primaryKey: ['customer_nr'] },
		{ label: 'geo.regions', primaryKey: ['id'] },
	]);
	const [, customer, region, lost] = draft.tables[0].columns;
	assert.deepEqual(customer.fk, { table: 'shop.customers', column: 'customer_nr', enabled: true });
	assert.deepEqual(region.fk, { table: 'geo.regions', column: 'code', enabled: true });
	assert.deepEqual(lost.fk, { table: 'nowhere', column: '', enabled: true });
	assert.deepEqual(lost.notes, [{ code: 'fk-no-column', detail: 'nowhere' }]);
});

test('a table that refers to itself is a hierarchy, and stands alone in a project', () => {
	const draft = ddlToDraft(parseDdl('CREATE TABLE employees (id INT PRIMARY KEY, boss_id INT REFERENCES employees (id));'));
	const boss = draft.tables[0].columns[1];
	assert.deepEqual(boss.fk, { table: 'employees', column: 'id', enabled: true });
	assert.deepEqual(boss.notes, [{ code: 'self-reference' }]);
	const plan = planImport(draft, importOptions({ createProject: true, projectName: 'p', nullablePercent: '10' }), EMPTY_WORKSPACE);
	assert.deepEqual(planIssues(plan), []);
	// The reference does not make it a child table: it has a count of its own…
	assert.match(plan.files[plan.files.length - 1].text, /records = 100/);
	// …and the share of empty references is the share of records at the top.
	assert.match(plan.files[0].text, /name = "boss_id"[^[]*null_percent = 10/);
});

test('a script without a table says so', () => {
	assert.deepEqual(ddlToDraft(parseDdl('')).warnings, [{ code: 'no-tables' }]);
	const draft = ddlToDraft(parseDdl('CREATE TABLE copy AS SELECT * FROM original;'));
	assert.deepEqual(draft.tables, []);
	assert.deepEqual(draft.warnings.map((warning) => warning.code), ['table-from-query']);
});
