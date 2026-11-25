import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	DdlWarning,
	MAX_DDL_LENGTH,
	ParsedColumn,
	ParsedTable,
	ParsedType,
	SqlFlavor,
	decodeSqlString,
	detectFlavor,
	parseDdl,
	parseTypeText,
	structFields,
} from './parser';

/** A column in one line — name, type as written, then whatever else the script says about it. */
function describe(column: ParsedColumn): string {
	const reference = column.references;
	const facts = [
		column.notNull ? 'not-null' : '',
		column.primaryKey ? 'pk' : '',
		column.unique ? 'unique' : '',
		column.identity ? 'identity' : '',
		reference ? `-> ${reference.table.join('.')}${reference.column === undefined ? '' : `(${reference.column})`}` : '',
		column.defaultText === undefined ? '' : `default ${column.defaultText}`,
		column.enumValues ? `one of ${column.enumValues.join('|')}` : '',
		column.comment === undefined ? '' : `-- ${column.comment}`,
	].filter((fact) => fact !== '');
	return `${column.name}: ${column.type.text || '?'}${facts.length > 0 ? ` [${facts.join(', ')}]` : ''}`;
}

/** The columns of a table, each in one line. */
function columnsOf(table: ParsedTable): string[] {
	return table.columns.map(describe);
}

/** The keys of a table, each in one line: `pk a, b`, `unique a`, `fk a -> t(id)`. */
function keysOf(table: ParsedTable): string[] {
	return [
		...(table.primaryKey.length > 0 ? [`pk ${table.primaryKey.join(', ')}`] : []),
		...table.uniques.map((columns) => `unique ${columns.join(', ')}`),
		...table.foreignKeys.map((key) => {
			const target = key.referencedColumns.length > 0 ? `(${key.referencedColumns.join(', ')})` : '';
			return `fk ${key.columns.join(', ')} -> ${key.table.join('.')}${target}`;
		}),
	];
}

/** The tables of a script by their full names. */
function namesOf(sql: string, flavor?: SqlFlavor): string[] {
	return parseDdl(sql, flavor).tables.map((table) => table.nameParts.join('.'));
}

/** The only table of a script. */
function onlyTable(sql: string, flavor?: SqlFlavor): ParsedTable {
	const { tables } = parseDdl(sql, flavor);
	assert.equal(tables.length, 1, `one table expected in: ${sql}`);
	return tables[0];
}

function skipped(detail: string, count: number): DdlWarning {
	return { kind: 'skipped-statements', detail, count };
}

// ---------------------------------------------------------------------------
// One realistic script per dialect
// ---------------------------------------------------------------------------

const POSTGRES = `
-- Shop schema; exported (by hand)
SET search_path = public;

CREATE TABLE public.customers (
    id serial PRIMARY KEY,
    email character varying(255) NOT NULL UNIQUE,
    name text DEFAULT 'n/a; (unknown)',
    tags text[],
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.orders (
    id bigserial,
    customer_id integer NOT NULL REFERENCES public.customers (id) ON DELETE CASCADE,
    total numeric(10,2) DEFAULT 0 CHECK (total >= 0),
    status varchar(20) DEFAULT 'new'::character varying NOT NULL,
    reference uuid,
    data jsonb,
    CONSTRAINT orders_pkey PRIMARY KEY (id)
);

COMMENT ON TABLE public.orders IS 'All orders; one per checkout';
COMMENT ON COLUMN public.orders.total IS 'Gross amount (EUR)';
CREATE UNIQUE INDEX orders_reference_idx ON public.orders USING btree (reference);
CREATE INDEX orders_status_idx ON public.orders (status);

CREATE FUNCTION touch() RETURNS trigger AS $body$
BEGIN
    CREATE TABLE ghost (id int);
    RETURN NEW;
END
$body$ LANGUAGE plpgsql;
`;

test('a PostgreSQL script: SERIAL, REFERENCES, COMMENT ON, a unique index and a function body', () => {
	const script = parseDdl(POSTGRES);
	assert.equal(script.flavor, 'postgres');
	assert.deepEqual(
		script.tables.map((table) => table.nameParts),
		[
			['public', 'customers'],
			['public', 'orders'],
		],
	);
	const [customers, orders] = script.tables;
	assert.deepEqual(columnsOf(customers), [
		'id: serial [pk, identity]',
		'email: character varying(255) [not-null, unique]',
		"name: text [default 'n/a; (unknown)']",
		'tags: text[]',
		'created_at: timestamp with time zone [not-null, default now()]',
	]);
	assert.deepEqual(keysOf(customers), ['pk id', 'unique email']);
	assert.equal(customers.comment, undefined);
	assert.deepEqual(columnsOf(orders), [
		'id: bigserial [pk, identity]',
		'customer_id: integer [not-null, -> public.customers(id)]',
		'total: numeric(10, 2) [default 0, -- Gross amount (EUR)]',
		"status: varchar(20) [not-null, default 'new'::character varying]",
		'reference: uuid [unique]',
		'data: jsonb',
	]);
	assert.deepEqual(keysOf(orders), ['pk id', 'unique reference', 'fk customer_id -> public.customers(id)']);
	assert.equal(orders.comment, 'All orders; one per checkout');
	assert.equal(customers.columns[3].type.array, true);
	// The table inside the function body is text of a string, not a statement.
	assert.deepEqual(script.warnings, [skipped('SET, CREATE INDEX, CREATE FUNCTION', 3)]);
});

const SQLSERVER = `
USE [Shop]
GO
SET ANSI_NULLS ON
GO
CREATE TABLE [dbo].[Customers](
	[Id] [int] IDENTITY(1,1) NOT NULL,
	[Name] [nvarchar](100) NOT NULL,
	[Notes] [nvarchar](max) NULL,
	[Export Path] [varchar](260) NOT NULL DEFAULT 'C:\\',
	[RowVer] [timestamp] NOT NULL,
 CONSTRAINT [PK_Customers] PRIMARY KEY CLUSTERED
(
	[Id] ASC
)WITH (PAD_INDEX = OFF, IGNORE_DUP_KEY = OFF) ON [PRIMARY]
) ON [PRIMARY] TEXTIMAGE_ON [PRIMARY]
GO
CREATE TABLE [dbo].[Orders](
	[Id] [int] IDENTITY(1,1) NOT NULL PRIMARY KEY,
	[CustomerId] [int] NOT NULL,
	[Price] [decimal](18, 2) NULL,
	[Qty] [smallint] NOT NULL,
	[Total] AS ([Price]*[Qty]) PERSISTED
)
GO
ALTER TABLE [dbo].[Orders]  WITH CHECK ADD  CONSTRAINT [FK_Orders_Customers] FOREIGN KEY([CustomerId])
REFERENCES [dbo].[Customers] ([Id])
GO
ALTER TABLE [dbo].[Orders] CHECK CONSTRAINT [FK_Orders_Customers]
GO
ALTER TABLE [dbo].[Orders] ADD  CONSTRAINT [DF_Orders_Price]  DEFAULT ((0)) FOR [Price]
GO
EXEC sys.sp_addextendedproperty @name=N'MS_Description', @value=N'The customer''s orders' , @level0type=N'SCHEMA',@level0name=N'dbo', @level1type=N'TABLE',@level1name=N'Orders'
GO
EXEC sp_addextendedproperty 'MS_Description', 'Net price', 'SCHEMA', 'dbo', 'TABLE', 'Orders', 'COLUMN', 'Price'
GO
`;

test('a SQL Server script: [names], IDENTITY, NVARCHAR(MAX), GO, ALTER TABLE … FOREIGN KEY and MS_Description', () => {
	const script = parseDdl(SQLSERVER);
	assert.equal(script.flavor, 'sqlserver');
	assert.deepEqual(
		script.tables.map((table) => table.nameParts),
		[
			['dbo', 'Customers'],
			['dbo', 'Orders'],
		],
	);
	const [customers, orders] = script.tables;
	assert.deepEqual(columnsOf(customers), [
		'Id: int [not-null, pk, identity]',
		'Name: nvarchar(100) [not-null]',
		'Notes: nvarchar(max)',
		// A backslash is no escape here: the string ends at its quote.
		"Export Path: varchar(260) [not-null, default 'C:\\']",
		'RowVer: timestamp [not-null]',
	]);
	assert.deepEqual(keysOf(customers), ['pk Id']);
	assert.deepEqual(customers.columns[2].type, { name: 'NVARCHAR', text: 'nvarchar(max)', args: ['max'], array: false });
	assert.deepEqual(columnsOf(orders), [
		'Id: int [not-null, pk, identity]',
		'CustomerId: int [not-null, -> dbo.Customers(Id)]',
		'Price: decimal(18, 2) [default ((0)), -- Net price]',
		'Qty: smallint [not-null]',
		'Total: ?',
	]);
	assert.deepEqual(keysOf(orders), ['pk Id', 'fk CustomerId -> dbo.Customers(Id)']);
	assert.equal(orders.comment, "The customer's orders");
	// USE, SET and ALTER TABLE … CHECK CONSTRAINT.
	assert.deepEqual(script.warnings, [skipped('USE, SET, ALTER TABLE', 3)]);
});

const MYSQL = `
# Dump of the shop database; (structure only)
/*!40101 SET NAMES utf8mb4 */;
DROP TABLE IF EXISTS \`customers\`;
CREATE TABLE \`customers\` (
  \`id\` int(11) unsigned NOT NULL AUTO_INCREMENT COMMENT 'Surrogate key',
  \`email\` varchar(255) NOT NULL,
  \`status\` enum('new','active','it''s over') NOT NULL DEFAULT 'new', # one of three
  \`vip\` tinyint(1) NOT NULL DEFAULT '0',
  \`note\` text COMMENT 'Customer\\'s wish; (free text)',
  \`updated\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`uk_email\` (\`email\`),
  KEY \`idx_status\` (\`status\`),
  INDEX \`idx_vip\` (\`vip\`, \`status\`)
) ENGINE=InnoDB AUTO_INCREMENT=42 DEFAULT CHARSET=utf8mb4 COMMENT='Our customers';

CREATE TABLE \`orders\` (
  \`id\` bigint NOT NULL,
  \`customer_id\` int unsigned NOT NULL,
  \`placed.at\` datetime NOT NULL,
  CONSTRAINT \`fk_customer\` FOREIGN KEY (\`customer_id\`) REFERENCES \`customers\` (\`id\`) ON DELETE CASCADE
) ENGINE=InnoDB;

ALTER TABLE \`orders\`
  ADD PRIMARY KEY (\`id\`),
  ADD KEY \`idx_placed\` (\`placed.at\`);
ALTER TABLE \`orders\`
  MODIFY \`id\` bigint NOT NULL AUTO_INCREMENT, AUTO_INCREMENT=7;
INSERT INTO \`customers\` VALUES (1, 'a;b', 'new', 0, NULL, NOW());
`;

test('a MySQL script: backticks, AUTO_INCREMENT, ENUM, COMMENT, ENGINE=, KEY lines and # comments', () => {
	const script = parseDdl(MYSQL);
	assert.equal(script.flavor, 'mysql');
	assert.deepEqual(
		script.tables.map((table) => table.nameParts),
		[['customers'], ['orders']],
	);
	const [customers, orders] = script.tables;
	assert.deepEqual(columnsOf(customers), [
		'id: int(11) unsigned [not-null, pk, identity, -- Surrogate key]',
		'email: varchar(255) [not-null, unique]',
		"status: enum('new', 'active', 'it''s over') [not-null, default 'new', one of new|active|it's over]",
		"vip: tinyint(1) [not-null, default '0']",
		"note: text [-- Customer's wish; (free text)]",
		'updated: timestamp [not-null, default CURRENT_TIMESTAMP]',
	]);
	assert.deepEqual(keysOf(customers), ['pk id', 'unique email']);
	assert.equal(customers.comment, 'Our customers');
	assert.deepEqual(customers.columns[0].type, { name: 'INT', text: 'int(11) unsigned', args: ['11'], array: false });
	assert.deepEqual(columnsOf(orders), [
		// The primary key and the AUTO_INCREMENT follow in ALTER TABLE, as phpMyAdmin writes them.
		'id: bigint [not-null, pk, identity]',
		'customer_id: int unsigned [not-null, -> customers(id)]',
		// In MySQL a dot inside backticks is part of the name.
		'placed.at: datetime [not-null]',
	]);
	assert.deepEqual(keysOf(orders), ['pk id', 'fk customer_id -> customers(id)']);
	assert.deepEqual(script.warnings, [skipped('DROP TABLE, INSERT', 2)]);
});

const BIGQUERY = `
CREATE OR REPLACE TABLE \`proj.ds.orders\` (
  id INT64 NOT NULL OPTIONS(description="Order id"),
  customer_id INT64,
  amount NUMERIC(10, 2),
  note STRING,
  tags ARRAY<STRING>,
  address STRUCT<street STRING, city STRING, geo STRUCT<lat FLOAT64, lng FLOAT64>>,
  items ARRAY<STRUCT<sku STRING, qty INT64>> OPTIONS(description="""One entry per "position"; never empty"""),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP(),
  PRIMARY KEY (id) NOT ENFORCED,
  FOREIGN KEY (customer_id) REFERENCES \`proj.ds.customers\`(id) NOT ENFORCED
)
PARTITION BY DATE(created_at)
CLUSTER BY customer_id
OPTIONS(description="All \\"orders\\"; (raw)", labels=[("team", "shop")]);

CREATE TABLE \`proj.ds.order_copy\` AS SELECT * FROM \`proj.ds.orders\`;
`;

test('a BigQuery script: a path in backticks, STRUCT and ARRAY columns, NOT ENFORCED keys, OPTIONS and PARTITION BY', () => {
	const script = parseDdl(BIGQUERY);
	assert.equal(script.flavor, 'bigquery');
	const orders = script.tables[0];
	assert.equal(script.tables.length, 1);
	assert.deepEqual(orders.nameParts, ['proj', 'ds', 'orders']);
	assert.deepEqual(columnsOf(orders), [
		'id: INT64 [not-null, pk, -- Order id]',
		'customer_id: INT64 [-> proj.ds.customers(id)]',
		'amount: NUMERIC(10, 2)',
		'note: STRING',
		'tags: ARRAY<STRING>',
		'address: STRUCT<street STRING, city STRING, geo STRUCT<lat FLOAT64, lng FLOAT64>>',
		'items: ARRAY<STRUCT<sku STRING, qty INT64>> [-- One entry per "position"; never empty]',
		'created_at: TIMESTAMP [default CURRENT_TIMESTAMP()]',
	]);
	assert.deepEqual(keysOf(orders), ['pk id', 'fk customer_id -> proj.ds.customers(id)']);
	assert.equal(orders.comment, 'All "orders"; (raw)');
	assert.deepEqual(
		orders.columns.map((column) => `${column.type.name}${column.type.array ? '[]' : ''}`),
		['INT64', 'INT64', 'NUMERIC', 'STRING', 'ARRAY[]', 'STRUCT', 'ARRAY[]', 'TIMESTAMP'],
	);
	assert.deepEqual(
		structFields(orders.columns[5].type).map((field) => `${field.name} ${field.type.text}`),
		['street STRING', 'city STRING', 'geo STRUCT<lat FLOAT64, lng FLOAT64>'],
	);
	assert.deepEqual(
		structFields(orders.columns[6].type).map((field) => `${field.name} ${field.type.text}`),
		['sku STRING', 'qty INT64'],
	);
	assert.deepEqual(script.warnings, [{ kind: 'table-from-query', detail: 'proj.ds.order_copy' }]);
});

const ANSI = `
CREATE TABLE department (
    dept_no INTEGER NOT NULL,
    name VARCHAR(40) NOT NULL,
    budget DECIMAL(12, 2),
    PRIMARY KEY (dept_no),
    UNIQUE (name)
);

CREATE TABLE employee (
    emp_no INTEGER GENERATED ALWAYS AS IDENTITY,
    dept_no INTEGER REFERENCES department,
    hired DATE DEFAULT CURRENT_DATE,
    salary DOUBLE PRECISION,
    active BOOLEAN DEFAULT TRUE NOT NULL,
    CONSTRAINT employee_pk PRIMARY KEY (emp_no)
);
`;

test('a standard SQL script: table constraints, an identity column, a reference without a column', () => {
	const script = parseDdl(ANSI);
	assert.equal(script.flavor, 'ansi');
	const [department, employee] = script.tables;
	assert.deepEqual(columnsOf(department), ['dept_no: INTEGER [not-null, pk]', 'name: VARCHAR(40) [not-null, unique]', 'budget: DECIMAL(12, 2)']);
	assert.deepEqual(keysOf(department), ['pk dept_no', 'unique name']);
	assert.deepEqual(columnsOf(employee), [
		'emp_no: INTEGER [pk, identity]',
		'dept_no: INTEGER [-> department]',
		'hired: DATE [default CURRENT_DATE]',
		'salary: DOUBLE PRECISION',
		'active: BOOLEAN [not-null, default TRUE]',
	]);
	assert.deepEqual(keysOf(employee), ['pk emp_no', 'fk dept_no -> department']);
	assert.deepEqual(script.warnings, []);
});

test('a table is returned in exactly the shape of the contract, without keys for what the script does not say', () => {
	assert.deepEqual(parseDdl("CREATE TABLE shop.item (id INT PRIMARY KEY, label VARCHAR(40) NOT NULL DEFAULT 'x', owner INT REFERENCES shop.owner);"), {
		flavor: 'ansi',
		tables: [
			{
				nameParts: ['shop', 'item'],
				columns: [
					{ name: 'id', type: { name: 'INT', text: 'INT', args: [], array: false }, notNull: false, primaryKey: true, unique: false, identity: false },
					{
						name: 'label',
						type: { name: 'VARCHAR', text: 'VARCHAR(40)', args: ['40'], array: false },
						notNull: true,
						primaryKey: false,
						unique: false,
						identity: false,
						defaultText: "'x'",
					},
					{
						name: 'owner',
						type: { name: 'INT', text: 'INT', args: [], array: false },
						notNull: false,
						primaryKey: false,
						unique: false,
						identity: false,
						references: { table: ['shop', 'owner'] },
					},
				],
				primaryKey: ['id'],
				uniques: [],
				foreignKeys: [{ columns: ['owner'], table: ['shop', 'owner'], referencedColumns: [] }],
			},
		],
		warnings: [],
	});
});

// ---------------------------------------------------------------------------
// Column definitions
// ---------------------------------------------------------------------------

const COLUMNS: [definition: string, expected: string, flavor?: SqlFlavor][] = [
	['a INT', 'a: INT'],
	['a INT NOT NULL', 'a: INT [not-null]'],
	['a INT NULL', 'a: INT'],
	['a INT NOT NULL PRIMARY KEY', 'a: INT [not-null, pk]'],
	['a INT PRIMARY KEY NOT ENFORCED', 'a: INT [pk]'],
	['a INT UNIQUE', 'a: INT [unique]'],
	['a INT CONSTRAINT nn NOT NULL CONSTRAINT uq UNIQUE', 'a: INT [not-null, unique]'],
	['a INT REFERENCES p', 'a: INT [-> p]'],
	['a INT REFERENCES s.p (id) ON DELETE SET NULL ON UPDATE NO ACTION', 'a: INT [-> s.p(id)]'],
	// The NULL of SET NULL is no attribute of the column.
	['a INT NOT NULL REFERENCES p (id) ON DELETE SET NULL', 'a: INT [not-null, -> p(id)]'],
	['a INT REFERENCES p (id) NOT ENFORCED', 'a: INT [-> p(id)]'],
	['a INT CONSTRAINT fk REFERENCES p (id) DEFERRABLE INITIALLY DEFERRED NOT NULL', 'a: INT [not-null, -> p(id)]'],
	['a INT DEFAULT 0', 'a: INT [default 0]'],
	['a INT DEFAULT -1 NOT NULL', 'a: INT [not-null, default -1]'],
	['a INT DEFAULT NULL', 'a: INT [default NULL]'],
	["a VARCHAR(9) DEFAULT 'x, y' NOT NULL", "a: VARCHAR(9) [not-null, default 'x, y']"],
	['a TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP', 'a: TIMESTAMP [default CURRENT_TIMESTAMP]'],
	['a DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)', 'a: DATETIME(6) [not-null, default CURRENT_TIMESTAMP(6)]'],
	['a DATE DEFAULT (getdate()) NOT NULL', 'a: DATE [not-null, default (getdate())]'],
	["a text DEFAULT 'x'::character varying NOT NULL", "a: text [not-null, default 'x'::character varying]"],
	["a jsonb DEFAULT '{}'::jsonb", "a: jsonb [default '{}'::jsonb]"],
	['a INT[] DEFAULT ARRAY[1, 2] NOT NULL', 'a: INT[] [not-null, default ARRAY[1, 2]]'],
	['a NUMERIC(5, 2) DEFAULT (1 + 2) * 3 PRIMARY KEY', 'a: NUMERIC(5, 2) [pk, default (1 + 2) * 3]'],
	['a INT CHECK (a > 0 AND a < 10) NOT NULL', 'a: INT [not-null]'],
	['a INT CONSTRAINT positive CHECK (a > 0)', 'a: INT'],
	['a INT GENERATED ALWAYS AS IDENTITY', 'a: INT [identity]'],
	['a INT GENERATED BY DEFAULT AS IDENTITY (START WITH 10 INCREMENT BY 5) NOT NULL', 'a: INT [not-null, identity]'],
	['a NUMBER GENERATED BY DEFAULT ON NULL AS IDENTITY', 'a: NUMBER [identity]'],
	['a INT IDENTITY(1,1) NOT NULL', 'a: INT [not-null, identity]'],
	['a INT IDENTITY', 'a: INT [identity]'],
	['a INT AUTO_INCREMENT', 'a: INT [identity]'],
	['a INTEGER PRIMARY KEY AUTOINCREMENT', 'a: INTEGER [pk, identity]'],
	['a SERIAL', 'a: SERIAL [identity]'],
	['a BIGSERIAL NOT NULL', 'a: BIGSERIAL [not-null, identity]'],
	['a smallserial', 'a: smallserial [identity]'],
	// What SERIAL stands for, written out as pg_dump does.
	["a integer DEFAULT nextval('t_a_seq'::regclass) NOT NULL", "a: integer [not-null, identity, default nextval('t_a_seq'::regclass)]"],
	['a AS (b * 2) PERSISTED', 'a: ?'],
	['a AS (b * 2) PERSISTED NOT NULL', 'a: ? [not-null]'],
	['a INT GENERATED ALWAYS AS (b * 2) STORED', 'a: INT'],
	['a INT AS (b + 1) VIRTUAL NOT NULL', 'a: INT [not-null]'],
	['a DATETIME2 GENERATED ALWAYS AS ROW START NOT NULL', 'a: DATETIME2 [not-null]'],
	['a VARCHAR(10) COLLATE "de_DE" NOT NULL', 'a: VARCHAR(10) [not-null]'],
	['a VARCHAR(10) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL', 'a: VARCHAR(10) [not-null]'],
	['a text COLLATE pg_catalog."default" DEFAULT \'x\' COLLATE "C"', "a: text [default 'x']"],
	["a INT COMMENT 'it''s here'", "a: INT [-- it's here]"],
	['a INT COMMENT "double; quoted)"', 'a: INT [-- double; quoted)]', 'mysql'],
	['a INT64 OPTIONS(description="An \\"id\\"")', 'a: INT64 [-- An "id"]', 'bigquery'],
	["a INT64 NOT NULL OPTIONS(labels=[('x', 'y')], description='''It's one''')", "a: INT64 [not-null, -- It's one]", 'bigquery'],
	["a ENUM('new', 'it''s') NOT NULL", "a: ENUM('new', 'it''s') [not-null, one of new|it's]"],
	["a SET('x','y')", "a: SET('x', 'y') [one of x|y]"],
	['a', 'a: ?'],
	['a NOT NULL', 'a: ? [not-null]'],
	['a INT SPARSE NULL', 'a: INT'],
	['a INT ENCODE zstd NOT NULL', 'a: INT [not-null]'],
	['a INT NOT NULL WITH (FILLFACTOR = 90) ROWGUIDCOL', 'a: INT [not-null]'],
	['[a b] [int] NOT NULL', 'a b: int [not-null]'],
	['[a] [decimal](18, 2) NULL', 'a: decimal(18, 2)'],
	['`a` int', 'a: int'],
	['"a" int', 'a: int'],
	['"a ""b""" int', 'a "b": int'],
	['größe NUMERIC(5,2)', 'größe: NUMERIC(5, 2)'],
];

for (const [definition, expected, flavor] of COLUMNS) {
	test(`the column ${definition} is ${expected}`, () => {
		const table = onlyTable(`CREATE TABLE t (${definition}, z INT)`, flavor);
		// The column behind it shows that the definition ended where it should.
		assert.deepEqual(columnsOf(table), [expected, 'z: INT']);
	});
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

const TYPES: [text: string, expected: ParsedType][] = [
	['INT', { name: 'INT', text: 'INT', args: [], array: false }],
	['numeric(10,2)', { name: 'NUMERIC', text: 'numeric(10, 2)', args: ['10', '2'], array: false }],
	['NUMERIC ( 10 , 2 )', { name: 'NUMERIC', text: 'NUMERIC(10, 2)', args: ['10', '2'], array: false }],
	['NVARCHAR(MAX)', { name: 'NVARCHAR', text: 'NVARCHAR(MAX)', args: ['MAX'], array: false }],
	['character   varying(20)', { name: 'CHARACTER VARYING', text: 'character varying(20)', args: ['20'], array: false }],
	['DOUBLE PRECISION', { name: 'DOUBLE PRECISION', text: 'DOUBLE PRECISION', args: [], array: false }],
	['TIMESTAMP WITH TIME ZONE', { name: 'TIMESTAMP WITH TIME ZONE', text: 'TIMESTAMP WITH TIME ZONE', args: [], array: false }],
	['timestamp(6) without time zone', { name: 'TIMESTAMP WITHOUT TIME ZONE', text: 'timestamp(6) without time zone', args: ['6'], array: false }],
	['time with time zone', { name: 'TIME WITH TIME ZONE', text: 'time with time zone', args: [], array: false }],
	['NATIONAL CHARACTER VARYING(30)', { name: 'NATIONAL CHARACTER VARYING', text: 'NATIONAL CHARACTER VARYING(30)', args: ['30'], array: false }],
	['INT UNSIGNED', { name: 'INT', text: 'INT UNSIGNED', args: [], array: false }],
	['int(11) unsigned zerofill', { name: 'INT', text: 'int(11) unsigned zerofill', args: ['11'], array: false }],
	['int[]', { name: 'INT', text: 'int[]', args: [], array: true }],
	['text[][]', { name: 'TEXT', text: 'text[][]', args: [], array: true }],
	['integer[3]', { name: 'INTEGER', text: 'integer[3]', args: [], array: true }],
	['numeric(10,2)[]', { name: 'NUMERIC', text: 'numeric(10, 2)[]', args: ['10', '2'], array: true }],
	['INT ARRAY', { name: 'INT', text: 'INT ARRAY', args: [], array: true }],
	["ENUM('a','b')", { name: 'ENUM', text: "ENUM('a', 'b')", args: ["'a'", "'b'"], array: false }],
	["enum('x,y', 'it''s', ')')", { name: 'ENUM', text: "enum('x,y', 'it''s', ')')", args: ["'x,y'", "'it''s'", "')'"], array: false }],
	['VARCHAR2(40 CHAR)', { name: 'VARCHAR2', text: 'VARCHAR2(40 CHAR)', args: ['40 CHAR'], array: false }],
	['ARRAY<STRING>', { name: 'ARRAY', text: 'ARRAY<STRING>', args: [], array: true }],
	['STRUCT<a INT64, b ARRAY<STRING>>', { name: 'STRUCT', text: 'STRUCT<a INT64, b ARRAY<STRING>>', args: [], array: false }],
	['array < struct < a int64 ,b string > >', { name: 'ARRAY', text: 'array<struct<a int64, b string>>', args: [], array: true }],
	['RANGE<DATE>', { name: 'RANGE', text: 'RANGE<DATE>', args: [], array: false }],
	['REPEATED RECORD', { name: 'RECORD', text: 'REPEATED RECORD', args: [], array: true }],
	['STRING REPEATED', { name: 'STRING', text: 'STRING REPEATED', args: [], array: true }],
	['interval day(2) to second(6)', { name: 'INTERVAL', text: 'interval day(2) to second(6)', args: [], array: false }],
	['INTERVAL YEAR TO MONTH', { name: 'INTERVAL', text: 'INTERVAL YEAR TO MONTH', args: [], array: false }],
	['public.citext', { name: 'CITEXT', text: 'public.citext', args: [], array: false }],
	['[dbo].[Money]', { name: 'MONEY', text: 'dbo.Money', args: [], array: false }],
	['[nvarchar](50)', { name: 'NVARCHAR', text: 'nvarchar(50)', args: ['50'], array: false }],
	['"char"', { name: 'CHAR', text: 'char', args: [], array: false }],
	// Whatever follows the type is not part of it.
	['INT64 NOT NULL', { name: 'INT64', text: 'INT64', args: [], array: false }],
	['', { name: '', text: '', args: [], array: false }],
	[' 42  apples ', { name: '', text: '42 apples', args: [], array: false }],
];

for (const [text, expected] of TYPES) {
	test(`parseTypeText(${JSON.stringify(text)}) is ${expected.name || 'no type'}${expected.array ? ' (array)' : ''}, written ${JSON.stringify(expected.text)}`, () => {
		assert.deepEqual(parseTypeText(text), expected);
	});
}

test('structFields follows nested STRUCT and ARRAY types field by field', () => {
	const type = parseTypeText('ARRAY<STRUCT<id INT64, tags ARRAY<STRING>, price NUMERIC(10, 2), `ship to` STRUCT<city STRING, geo STRUCT<lat FLOAT64, lng FLOAT64>>, lines ARRAY<STRUCT<sku STRING>>>>');
	const fields = structFields(type);
	assert.deepEqual(fields, [
		{ name: 'id', type: { name: 'INT64', text: 'INT64', args: [], array: false } },
		{ name: 'tags', type: { name: 'ARRAY', text: 'ARRAY<STRING>', args: [], array: true } },
		{ name: 'price', type: { name: 'NUMERIC', text: 'NUMERIC(10, 2)', args: ['10', '2'], array: false } },
		{ name: 'ship to', type: { name: 'STRUCT', text: 'STRUCT<city STRING, geo STRUCT<lat FLOAT64, lng FLOAT64>>', args: [], array: false } },
		{ name: 'lines', type: { name: 'ARRAY', text: 'ARRAY<STRUCT<sku STRING>>', args: [], array: true } },
	]);
	const shipTo = structFields(fields[3].type);
	assert.deepEqual(
		shipTo.map((field) => field.name),
		['city', 'geo'],
	);
	assert.deepEqual(structFields(shipTo[1].type), [
		{ name: 'lat', type: { name: 'FLOAT64', text: 'FLOAT64', args: [], array: false } },
		{ name: 'lng', type: { name: 'FLOAT64', text: 'FLOAT64', args: [], array: false } },
	]);
	assert.deepEqual(structFields(fields[4].type), [{ name: 'sku', type: { name: 'STRING', text: 'STRING', args: [], array: false } }]);
});

const STRUCTS: [text: string, expected: string[]][] = [
	['STRUCT<a INT64, b STRING>', ['a INT64', 'b STRING']],
	['STRUCT<a INT64 NOT NULL OPTIONS(description="x, y"), b STRING>', ['a INT64', 'b STRING']],
	// Fields without a name, as a type expression may have them.
	['STRUCT<INT64, ARRAY<STRING>, NUMERIC(10, 2)>', [' INT64', ' ARRAY<STRING>', ' NUMERIC(10, 2)']],
	// Hive and Spark write a colon between name and type.
	['struct<a:int,b:array<string>>', ['a int', 'b array<string>']],
	['STRUCT<>', []],
	['ARRAY<STRING>', []],
	['INT64', []],
	['NUMERIC(10, 2)', []],
	['', []],
];

for (const [text, expected] of STRUCTS) {
	test(`structFields of ${text || 'no type'} are ${JSON.stringify(expected)}`, () => {
		assert.deepEqual(
			structFields(parseTypeText(text)).map((field) => `${field.name} ${field.type.text}`),
			expected,
		);
	});
}

test('a type nested deeper than any real one is kept as text instead of followed', () => {
	const depth = 5000;
	const text = `${'STRUCT<a '.repeat(depth)}INT64${'>'.repeat(depth)}`;
	const type = parseTypeText(text);
	assert.equal(type.name, 'STRUCT');
	assert.equal(type.text, text);
	assert.equal(structFields(type).length, 1);
});

// ---------------------------------------------------------------------------
// Table-level elements, keys and names
// ---------------------------------------------------------------------------

test('composite primary and foreign keys mark the table, not the single column', () => {
	const table = onlyTable(`
		CREATE TABLE order_line (
			order_id INT NOT NULL,
			line_no INT NOT NULL,
			product_id INT,
			variant_id INT,
			PRIMARY KEY (order_id, line_no),
			UNIQUE (product_id, variant_id, order_id),
			CONSTRAINT fk_variant FOREIGN KEY (product_id, variant_id) REFERENCES catalog.variant (product_id, id),
			FOREIGN KEY (order_id) REFERENCES orders
		);
	`);
	assert.deepEqual(columnsOf(table), ['order_id: INT [not-null, pk, -> orders]', 'line_no: INT [not-null, pk]', 'product_id: INT', 'variant_id: INT']);
	assert.deepEqual(table.primaryKey, ['order_id', 'line_no']);
	assert.deepEqual(table.uniques, [['product_id', 'variant_id', 'order_id']]);
	assert.deepEqual(table.foreignKeys, [
		{ columns: ['product_id', 'variant_id'], table: ['catalog', 'variant'], referencedColumns: ['product_id', 'id'] },
		{ columns: ['order_id'], table: ['orders'], referencedColumns: [] },
	]);
});

test('a key keeps the order of its constraint and the spelling of the columns', () => {
	const table = onlyTable('CREATE TABLE t (PRIMARY KEY (B, a), a INT, b INT, c INT, UNIQUE (C), FOREIGN KEY (C) REFERENCES p (ID))');
	assert.deepEqual(keysOf(table), ['pk b, a', 'unique c', 'fk c -> p(ID)']);
	assert.deepEqual(columnsOf(table), ['a: INT [pk]', 'b: INT [pk]', 'c: INT [unique, -> p(ID)]']);
});

test('a constraint stated by the column and again by the table counts once', () => {
	const table = onlyTable('CREATE TABLE t (a INT UNIQUE REFERENCES p (id), UNIQUE (a), FOREIGN KEY (a) REFERENCES p (id))');
	assert.deepEqual(keysOf(table), ['unique a', 'fk a -> p(id)']);
});

test('a quoted name is always a column, whatever keyword it spells', () => {
	const table = onlyTable('CREATE TABLE settings ("key" VARCHAR(50) PRIMARY KEY, "primary" BOOLEAN, `index` INT, [check] INT, "unique" INT, value TEXT)');
	assert.deepEqual(columnsOf(table), ['key: VARCHAR(50) [pk]', 'primary: BOOLEAN', 'index: INT', 'check: INT', 'unique: INT', 'value: TEXT']);
});

const ELEMENTS: [element: string, expected: string[]][] = [
	// Index definitions and constraints that say nothing about the data's shape.
	['KEY idx_a (a)', []],
	['KEY (a)', []],
	['KEY `idx_a` (`a`(10), `b`)', []],
	['INDEX idx_a USING BTREE (a)', []],
	['INDEX [IX_a] NONCLUSTERED ([a] ASC)', []],
	['INDEX idx_expr ((lower(a)))', []],
	['FULLTEXT KEY ft_a (a)', []],
	['FULLTEXT ft_a (a)', []],
	['SPATIAL INDEX sp_a (a)', []],
	['CHECK (a > 0 AND b < 10)', []],
	['CONSTRAINT ck CHECK (a > 0)', []],
	['PERIOD FOR SYSTEM_TIME (a, b)', []],
	['EXCLUDE USING gist (a WITH =)', []],
	// The same words as names of columns, where the dialect allows them unquoted.
	['key text NOT NULL', ['key: text [not-null]']],
	['key varchar(64)', ['key: varchar(64)']],
	["key enum('x', 'y')", ["key: enum('x', 'y') [one of x|y]"]],
	['index integer', ['index: integer']],
	['period varchar(7)', ['period: varchar(7)']],
	['spatial numeric(9, 6)', ['spatial: numeric(9, 6)']],
];

for (const [element, expected] of ELEMENTS) {
	test(`the element ${element} is ${expected.length > 0 ? 'a column' : 'no column'}`, () => {
		const table = onlyTable(`CREATE TABLE t (a INT, b INT, ${element})`);
		assert.deepEqual(columnsOf(table), ['a: INT', 'b: INT', ...expected]);
		assert.deepEqual(keysOf(table), []);
	});
}

const NAMES: [sql: string, flavor: SqlFlavor | undefined, expected: string[]][] = [
	['CREATE TABLE t (a INT)', undefined, ['t']],
	['create table If Not Exists Shop.Orders (a INT)', undefined, ['Shop', 'Orders']],
	['CREATE OR REPLACE TABLE t (a INT)', undefined, ['t']],
	['CREATE TEMP TABLE t (a INT)', undefined, ['t']],
	['CREATE TEMPORARY TABLE t (a INT)', undefined, ['t']],
	['CREATE GLOBAL TEMPORARY TABLE t (a INT) ON COMMIT DELETE ROWS', undefined, ['t']],
	['CREATE LOCAL TEMP TABLE t (a INT)', undefined, ['t']],
	['CREATE UNLOGGED TABLE t (a INT)', undefined, ['t']],
	['CREATE EXTERNAL TABLE ds.t (a INT64) OPTIONS(format="CSV")', undefined, ['ds', 't']],
	['CREATE TABLE "My Schema"."My Table" (a INT)', undefined, ['My Schema', 'My Table']],
	['CREATE TABLE [Shop DB].[dbo].[Order Details] (a INT)', undefined, ['Shop DB', 'dbo', 'Order Details']],
	['CREATE TABLE Shop..Orders (a INT)', undefined, ['Shop', 'Orders']],
	['CREATE TABLE #staging (a INT)', 'sqlserver', ['#staging']],
	['CREATE TABLE `proj.ds.t` (a INT)', undefined, ['proj', 'ds', 't']],
	['CREATE TABLE `proj.ds`.t (a INT)', 'bigquery', ['proj', 'ds', 't']],
	['CREATE TABLE `proj`.`ds`.`t` (a INT)', 'bigquery', ['proj', 'ds', 't']],
	['CREATE TABLE my-project-1.ds.t (a INT)', 'bigquery', ['my-project-1', 'ds', 't']],
	// MySQL has no paths in backticks: there the dots are part of the name.
	['CREATE TABLE `proj.ds.t` (a INT)', 'mysql', ['proj.ds.t']],
	['CREATE TABLE `db`.`t` (a INT)', 'mysql', ['db', 't']],
	['CREATE TABLE function (a INT)', undefined, ['function']],
];

for (const [sql, flavor, expected] of NAMES) {
	test(`${sql}${flavor ? ` read as ${flavor}` : ''} creates ${expected.join(' / ')}`, () => {
		const script = parseDdl(sql, flavor);
		assert.deepEqual(
			script.tables.map((table) => table.nameParts),
			[expected],
		);
		assert.deepEqual(script.warnings, []);
	});
}

// ---------------------------------------------------------------------------
// What is not imported, and what is tolerated
// ---------------------------------------------------------------------------

const FROM_QUERY: [sql: string, table: string][] = [
	['CREATE TABLE t2 AS SELECT * FROM t1', 't2'],
	['CREATE TABLE s.t2 AS (SELECT 1 AS a)', 's.t2'],
	['CREATE TABLE t2 (a, b) AS SELECT x, y FROM t1', 't2'],
	['CREATE TEMPORARY TABLE t2 AS WITH x AS (SELECT 1 AS a) SELECT * FROM x', 't2'],
	['CREATE TABLE t2 SELECT * FROM t1', 't2'],
	['CREATE TABLE t2 (SELECT * FROM t1)', 't2'],
	['CREATE TABLE t2 LIKE t1', 't2'],
	['CREATE TABLE t2 (LIKE t1 INCLUDING ALL)', 't2'],
	['CREATE TABLE ds.t2 CLONE ds.t1', 'ds.t2'],
	['CREATE TABLE ds.t2 COPY ds.t1', 'ds.t2'],
	['CREATE TABLE ds.t2 PARTITION BY d OPTIONS(description="x") AS SELECT CURRENT_DATE() AS d', 'ds.t2'],
	['CREATE TABLE p2020 PARTITION OF measurements FOR VALUES FROM (2020) TO (2021)', 'p2020'],
];

for (const [sql, table] of FROM_QUERY) {
	test(`${sql} gives no table but a warning`, () => {
		const script = parseDdl(`${sql};\nCREATE TABLE after (id INT);`);
		assert.deepEqual(script.tables.map((parsed) => parsed.nameParts.join('.')), ['after']);
		assert.deepEqual(script.warnings, [{ kind: 'table-from-query', detail: table }]);
	});
}

test('a table with typed columns is imported even if a query fills it', () => {
	const script = parseDdl('CREATE TABLE t2 (a INT, b VARCHAR(10)) AS SELECT x, y FROM t1');
	assert.deepEqual(script.tables.map(columnsOf), [['a: INT', 'b: VARCHAR(10)']]);
	assert.deepEqual(script.warnings, []);
});

const NOT_TABLES: [sql: string, keyword: string][] = [
	['CREATE VIEW v AS SELECT 1', 'CREATE VIEW'],
	['CREATE OR REPLACE VIEW v AS SELECT 1', 'CREATE VIEW'],
	['CREATE MATERIALIZED VIEW v AS SELECT 1', 'CREATE MATERIALIZED'],
	['CREATE TABLE FUNCTION ds.f(x INT64) AS SELECT x', 'CREATE TABLE'],
	['CREATE INDEX i ON t (a)', 'CREATE INDEX'],
	['CREATE SEQUENCE s START 1', 'CREATE SEQUENCE'],
	['DROP TABLE IF EXISTS t', 'DROP TABLE'],
	['INSERT INTO t (a) VALUES (1)', 'INSERT'],
	['select * from t', 'SELECT'],
	['CREATE TABLE', 'CREATE TABLE'],
];

for (const [sql, keyword] of NOT_TABLES) {
	test(`${sql} is skipped as ${keyword}`, () => {
		const script = parseDdl(sql);
		assert.deepEqual(script.tables, []);
		assert.deepEqual(script.warnings, [skipped(keyword, 1)]);
	});
}

test('strings, names and comments may contain ; and ) without ending anything', () => {
	const script = parseDdl(`
		CREATE TABLE notes ( -- the list; of notes :-)
			id INT, /* a closing ) and a ; in a comment */
			body VARCHAR(100) DEFAULT 'a); DROP TABLE notes; --',
			"odd;name)" INT
		);
		CREATE TABLE after_notes (id INT);
	`);
	assert.deepEqual(script.tables.map(columnsOf), [['id: INT', "body: VARCHAR(100) [default 'a); DROP TABLE notes; --']", 'odd;name): INT'], ['id: INT']]);
	assert.deepEqual(script.warnings, []);
});

test('the rows of a pg_dump with data are stepped over, whatever they contain', () => {
	const script = parseDdl(
		[
			'CREATE TABLE public.users (id integer NOT NULL, name text);',
			'COPY public.users (id, name) FROM stdin;',
			"1\tIt's; me (really",
			'2\t\\N',
			'\\.',
			'',
			'ALTER TABLE ONLY public.users ADD CONSTRAINT users_pkey PRIMARY KEY (id);',
		].join('\n'),
	);
	assert.deepEqual(script.tables.map(columnsOf), [['id: integer [not-null, pk]', 'name: text']]);
	assert.deepEqual(script.warnings, [skipped('COPY', 1)]);
});

test('garbage between statements is skipped and counted, the tables around it are read', () => {
	const script = parseDdl(`
		CREATE TABLE a (id INT);
		this is ( not SQL at all;
		%%% 123 'x';
		INSERT INTO a VALUES (1), (2);
		CREATE TABLE b (id INT);
		GRANT SELECT ON b TO PUBLIC;
		;;
	`);
	assert.deepEqual(
		script.tables.map((table) => table.nameParts),
		[['a'], ['b']],
	);
	// Four statements, three of which begin with a word that names them.
	assert.deepEqual(script.warnings, [skipped('THIS, INSERT, GRANT', 4)]);
});

test('the warning for skipped statements names a handful of keywords, not all of them', () => {
	const script = parseDdl('SET a = 1; USE b; GRANT c; REVOKE d; DROP TABLE e; DROP VIEW f; TRUNCATE g; SET h = 2; ANALYZE i;');
	assert.deepEqual(script.warnings, [skipped('SET, USE, GRANT, REVOKE, DROP TABLE, …', 9)]);
});

const UNTERMINATED: [name: string, rest: string, expected: string[]][] = [
	['a statement without its semicolon', 'CREATE TABLE b (id INT NOT NULL, name VARCHAR(20))', ['id: INT [not-null]', 'name: VARCHAR(20)']],
	['a column list that is never closed', 'CREATE TABLE b (\n id INT NOT NULL,\n name VARCHAR(20)', ['id: INT [not-null]', 'name: VARCHAR(20)']],
	['a type whose bracket is never closed', 'CREATE TABLE b (id INT NOT NULL, name VARCHAR(20', ['id: INT [not-null]', 'name: VARCHAR(20']],
	['a string that is never closed', "CREATE TABLE b (id INT NOT NULL, name TEXT DEFAULT 'open", ['id: INT [not-null]', "name: TEXT [default 'open]"]],
	['a column list that ends with a comma', 'CREATE TABLE b (id INT NOT NULL,', ['id: INT [not-null]']],
];

for (const [name, rest, expected] of UNTERMINATED) {
	test(`${name} at the end of the input is read as far as it goes`, () => {
		const script = parseDdl(`CREATE TABLE a (id INT);\n${rest}`);
		assert.deepEqual(script.tables.map(columnsOf), [['id: INT'], expected]);
		assert.deepEqual(script.warnings, []);
	});
}

test('a column list that is never closed costs only its own table', () => {
	const script = parseDdl(`
		CREATE TABLE a (
			id INT,
			name TEXT
		CREATE TABLE b (id INT);
		ALTER TABLE a ADD PRIMARY KEY (id
		ALTER TABLE b ADD PRIMARY KEY (id);
	`);
	assert.deepEqual(script.tables.map(columnsOf), [['id: INT [pk]', 'name: TEXT'], ['id: INT [pk]']]);
	assert.deepEqual(script.warnings, []);
});

const WARNINGS: [name: string, sql: string, tables: string[], warnings: DdlWarning[]][] = [
	['an empty column list', 'CREATE TABLE empty ()', [], [{ kind: 'no-columns', detail: 'empty' }]],
	['a table without a column list', 'CREATE TABLE s.bare', [], [{ kind: 'no-columns', detail: 's.bare' }]],
	['a column list of constraints only', 'CREATE TABLE t (CHECK (1 = 1))', [], [{ kind: 'no-columns', detail: 't' }]],
	['an element that is no column', 'CREATE TABLE s.t (id INT, 123 oops, (x), name TEXT)', ['s.t'], [{ kind: 'unparsed-column', detail: 's.t' }]],
	['a comma too many', 'CREATE TABLE t (id INT,, name TEXT,)', ['t'], []],
	[
		'statements about tables the script does not create',
		"ALTER TABLE ghost ADD PRIMARY KEY (id); COMMENT ON TABLE ghost IS 'x'; COMMENT ON COLUMN s.other.a IS 'y'; CREATE UNIQUE INDEX i ON third (a);",
		[],
		[
			{ kind: 'unknown-table', detail: 'ghost' },
			{ kind: 'unknown-table', detail: 's.other' },
			{ kind: 'unknown-table', detail: 'third' },
		],
	],
];

for (const [name, sql, tables, warnings] of WARNINGS) {
	test(`${name} is reported as ${JSON.stringify(warnings.map((warning) => warning.kind))}`, () => {
		assert.deepEqual(namesOf(sql), tables);
		assert.deepEqual(parseDdl(sql).warnings, warnings);
	});
}

test('a script beyond the size limit is not read at all', () => {
	assert.deepEqual(parseDdl('x'.repeat(MAX_DDL_LENGTH + 1), 'mysql'), { flavor: 'mysql', tables: [], warnings: [{ kind: 'too-large', detail: '20 MB' }] });
	assert.deepEqual(parseDdl(`CREATE TABLE t (a INT);${' '.repeat(MAX_DDL_LENGTH + 1)}`), { flavor: 'ansi', tables: [], warnings: [{ kind: 'too-large', detail: '20 MB' }] });
	const padded = 'CREATE TABLE t (a INT);';
	assert.deepEqual(namesOf(padded + ' '.repeat(MAX_DDL_LENGTH - padded.length)), ['t']);
});

// ---------------------------------------------------------------------------
// Statements that complete a table
// ---------------------------------------------------------------------------

const BASE = 'CREATE TABLE s.t (a INT, b INT, c INT); CREATE TABLE s.p (id INT);';

const ALTERS: [statement: string, keys: string[], columns: string[]][] = [
	['ALTER TABLE s.t ADD PRIMARY KEY (a)', ['pk a'], ['a: INT [pk]', 'b: INT', 'c: INT']],
	['ALTER TABLE s.t ADD CONSTRAINT pk PRIMARY KEY (b, a)', ['pk b, a'], ['a: INT [pk]', 'b: INT [pk]', 'c: INT']],
	['ALTER TABLE ONLY s.t ADD CONSTRAINT t_pkey PRIMARY KEY (a)', ['pk a'], ['a: INT [pk]', 'b: INT', 'c: INT']],
	['ALTER TABLE IF EXISTS s.t ADD CONSTRAINT uq UNIQUE (b)', ['unique b'], ['a: INT', 'b: INT [unique]', 'c: INT']],
	['ALTER TABLE s.t ADD PRIMARY KEY (a) NOT ENFORCED', ['pk a'], ['a: INT [pk]', 'b: INT', 'c: INT']],
	['ALTER TABLE s.t ADD CONSTRAINT fk FOREIGN KEY (b) REFERENCES s.p (id) NOT ENFORCED', ['fk b -> s.p(id)'], ['a: INT', 'b: INT [-> s.p(id)]', 'c: INT']],
	['ALTER TABLE s.t ADD FOREIGN KEY (b, c) REFERENCES s.p (id, id2) ON DELETE CASCADE', ['fk b, c -> s.p(id, id2)'], ['a: INT', 'b: INT', 'c: INT']],
	[
		'ALTER TABLE s.t ADD PRIMARY KEY (a), ADD UNIQUE (b), ADD FOREIGN KEY (c) REFERENCES s.p',
		['pk a', 'unique b', 'fk c -> s.p'],
		['a: INT [pk]', 'b: INT [unique]', 'c: INT [-> s.p]'],
	],
	// SQL Server lists further constraints without repeating ADD.
	['ALTER TABLE s.t ADD CONSTRAINT pk PRIMARY KEY (a), CONSTRAINT uq UNIQUE (b, c)', ['pk a', 'unique b, c'], ['a: INT [pk]', 'b: INT', 'c: INT']],
	['ALTER TABLE [s].[t] WITH NOCHECK ADD CONSTRAINT [fk] FOREIGN KEY([b]) REFERENCES [s].[p] ([id])', ['fk b -> s.p(id)'], ['a: INT', 'b: INT [-> s.p(id)]', 'c: INT']],
	['ALTER TABLE s.t ADD UNIQUE KEY uk (b), ADD KEY idx (c), ADD COLUMN d INT', ['unique b'], ['a: INT', 'b: INT [unique]', 'c: INT']],
	['ALTER TABLE s.t ADD CONSTRAINT df DEFAULT ((0)) FOR b', [], ['a: INT', 'b: INT [default ((0))]', 'c: INT']],
	// The forms in which pg_dump and phpMyAdmin state an identity column behind the table.
	["ALTER TABLE ONLY s.t ALTER COLUMN a SET DEFAULT nextval('s.t_a_seq'::regclass)", [], ['a: INT [identity]', 'b: INT', 'c: INT']],
	['ALTER TABLE s.t ALTER COLUMN a ADD GENERATED ALWAYS AS IDENTITY (SEQUENCE NAME s.t_a_seq START WITH 1, INCREMENT BY 1)', [], ['a: INT [identity]', 'b: INT', 'c: INT']],
	['ALTER TABLE s.t MODIFY a bigint NOT NULL AUTO_INCREMENT, AUTO_INCREMENT=5', [], ['a: bigint [not-null, identity]', 'b: INT', 'c: INT']],
	['ALTER TABLE s.t MODIFY b NOT NULL', [], ['a: INT', 'b: INT [not-null]', 'c: INT']],
];

for (const [statement, keys, columns] of ALTERS) {
	test(`${statement} gives ${JSON.stringify(keys)}`, () => {
		const script = parseDdl(`${BASE} ${statement};`);
		assert.deepEqual(keysOf(script.tables[0]), keys);
		assert.deepEqual(columnsOf(script.tables[0]), columns);
		assert.deepEqual(script.warnings, []);
	});
}

const UNAPPLIED: string[] = [
	'ALTER TABLE s.t ADD COLUMN d INT',
	'ALTER TABLE s.t ADD d INT NOT NULL',
	'ALTER TABLE s.t DROP COLUMN c',
	'ALTER TABLE s.t OWNER TO admin',
	'ALTER TABLE s.t ADD CONSTRAINT ck CHECK (a > 0)',
	'ALTER TABLE s.t ALTER COLUMN a SET DEFAULT 5',
	'ALTER TABLE s.t ENABLE ROW LEVEL SECURITY',
	'ALTER TABLE s.t RENAME TO u',
];

for (const statement of UNAPPLIED) {
	test(`${statement} is not replayed`, () => {
		const script = parseDdl(`${BASE} ${statement};`);
		assert.deepEqual(columnsOf(script.tables[0]), ['a: INT', 'b: INT', 'c: INT']);
		assert.deepEqual(keysOf(script.tables[0]), []);
		assert.deepEqual(script.warnings, [skipped('ALTER TABLE', 1)]);
	});
}

const INDEXES: [statement: string, keys: string[], warnings: DdlWarning[]][] = [
	['CREATE UNIQUE INDEX i ON s.t (a)', ['unique a'], []],
	['CREATE UNIQUE INDEX IF NOT EXISTS i ON ONLY s.t USING btree (a DESC NULLS LAST)', ['unique a'], []],
	['CREATE UNIQUE INDEX CONCURRENTLY ON s.t (a)', ['unique a'], []],
	['CREATE UNIQUE NONCLUSTERED INDEX [i] ON [s].[t] ([a] ASC, [b] DESC) WITH (FILLFACTOR = 90)', ['unique a, b'], []],
	// MySQL's prefix length is still the column.
	['CREATE UNIQUE INDEX i ON s.t (a(10))', ['unique a'], []],
	// An index on an expression says nothing about a column.
	['CREATE UNIQUE INDEX i ON s.t (lower(a))', [], [skipped('CREATE UNIQUE', 1)]],
	['CREATE INDEX i ON s.t (a)', [], [skipped('CREATE INDEX', 1)]],
];

for (const [statement, keys, warnings] of INDEXES) {
	test(`${statement} gives ${JSON.stringify(keys)}`, () => {
		const script = parseDdl(`${BASE} ${statement};`);
		assert.deepEqual(keysOf(script.tables[0]), keys);
		// Only a single column is unique on its own.
		assert.deepEqual(
			script.tables[0].columns.filter((column) => column.unique).map((column) => column.name),
			keys.length === 1 && !keys[0].includes(',') ? ['a'] : [],
		);
		assert.deepEqual(script.warnings, warnings);
	});
}

test('COMMENT ON sets and removes descriptions of tables and columns', () => {
	const script = parseDdl(`
		${BASE}
		COMMENT ON TABLE s.t IS 'The table';
		COMMENT ON COLUMN s.t.a IS E'First\\nline';
		COMMENT ON COLUMN t.b IS $$it's b$$;
		COMMENT ON COLUMN s.t.c IS 'gone';
		COMMENT ON COLUMN s.t.c IS NULL;
		COMMENT ON COLUMN s.t.missing IS 'no such column';
		COMMENT ON INDEX s.i IS 'not a table';
	`);
	assert.equal(script.tables[0].comment, 'The table');
	assert.deepEqual(columnsOf(script.tables[0]), ['a: INT [-- First\nline]', "b: INT [-- it's b]", 'c: INT']);
	assert.deepEqual(script.warnings, [skipped('COMMENT', 1)]);
});

const PROPERTIES: [statement: string, table: string | undefined, column: string | undefined, warnings: DdlWarning[]][] = [
	["EXEC sp_addextendedproperty 'MS_Description', 'About t', 'SCHEMA', 's', 'TABLE', 't'", 'About t', undefined, []],
	["EXECUTE sys.sp_addextendedproperty @name = N'MS_Description', @value = N'About a', @level0type = N'SCHEMA', @level0name = [s], @level1type = N'TABLE', @level1name = [t], @level2type = N'COLUMN', @level2name = [a]", undefined, 'About a', []],
	["EXEC sp_updateextendedproperty @level1name = 't', @level1type = 'table', @value = 'Any order', @name = 'ms_description'", 'Any order', undefined, []],
	["EXEC sp_addextendedproperty 'Caption', 'Not a description', 'SCHEMA', 's', 'TABLE', 't'", undefined, undefined, [skipped('EXEC', 1)]],
	["EXEC sp_addextendedproperty 'MS_Description', 'About a view', 'SCHEMA', 's', 'VIEW', 't'", undefined, undefined, [skipped('EXEC', 1)]],
	["EXEC sp_addextendedproperty 'MS_Description', 'x', 'SCHEMA', 's', 'TABLE', 'ghost'", undefined, undefined, [{ kind: 'unknown-table', detail: 's.ghost' }]],
	["EXEC sp_rename @objname = N's.t', @newname = N'u'", undefined, undefined, [skipped('EXEC', 1)]],
];

for (const [statement, table, column, warnings] of PROPERTIES) {
	test(`${statement.slice(0, 70)}… describes ${table !== undefined ? 'the table' : column !== undefined ? 'the column' : 'nothing'}`, () => {
		const script = parseDdl(`${BASE} ${statement};`, 'sqlserver');
		assert.equal(script.tables[0].comment, table);
		assert.equal(script.tables[0].columns[0].comment, column);
		assert.deepEqual(script.warnings, warnings);
	});
}

const LOOKUPS: [name: string, created: string[], reference: string, found: string | undefined][] = [
	['whatever its case', ['dbo.Orders'], 'DBO.ORDERS', 'dbo.Orders'],
	['by its last part', ['dbo.Orders'], 'orders', 'dbo.Orders'],
	['by more parts than it was created with', ['Orders'], 'dbo.orders', 'Orders'],
	['by fewer parts than it was created with', ['db.dbo.Orders'], 'dbo.Orders', 'db.dbo.Orders'],
	['by its full name among namesakes', ['a.orders', 'b.orders'], 'b.orders', 'b.orders'],
	['by its exact name before a longer namesake', ['a.orders', 'orders'], 'orders', 'orders'],
	['not by a last part that several tables share', ['a.orders', 'b.orders'], 'orders', undefined],
	['not in another schema', ['a.orders'], 'b.orders', undefined],
	['not by a part in the middle', ['a.orders'], 'a', undefined],
];

for (const [name, created, reference, found] of LOOKUPS) {
	test(`a later statement finds its table ${name}`, () => {
		const script = parseDdl(`${created.map((table) => `CREATE TABLE ${table} (id INT);`).join('\n')}\nCOMMENT ON TABLE ${reference} IS 'found';`);
		assert.deepEqual(
			script.tables.filter((table) => table.comment === 'found').map((table) => table.nameParts.join('.')),
			found === undefined ? [] : [found],
		);
		assert.deepEqual(script.warnings, found === undefined ? [{ kind: 'unknown-table', detail: reference }] : []);
	});
}

test('a statement may stand in front of the table it completes', () => {
	const script = parseDdl("COMMENT ON TABLE t IS 'early'; ALTER TABLE t ADD PRIMARY KEY (id); CREATE TABLE t (id INT);");
	assert.equal(script.tables[0].comment, 'early');
	assert.deepEqual(script.tables[0].primaryKey, ['id']);
	assert.deepEqual(script.warnings, []);
});

// ---------------------------------------------------------------------------
// Statements
// ---------------------------------------------------------------------------

test('statements without semicolons are told apart by their first words', () => {
	const script = parseDdl(`
		IF NOT EXISTS (SELECT * FROM sys.tables WHERE name = 'a')
		CREATE TABLE a (id INT)
		CREATE TABLE b (id INT)
		ALTER TABLE b ADD CONSTRAINT pk PRIMARY KEY (id)
		EXEC sp_addextendedproperty 'MS_Description', 'B', 'SCHEMA', 'dbo', 'TABLE', 'b'
		COMMENT ON TABLE a IS 'A'
	`);
	assert.deepEqual(
		script.tables.map((table) => `${table.nameParts.join('.')}: ${table.comment} ${keysOf(table).join()}`),
		['a: A ', 'b: B pk id'],
	);
	assert.deepEqual(script.warnings, [skipped('IF', 1)]);
});

test('a keyword at the start of a line inside a statement does not cut it', () => {
	const table = onlyTable(`
		CREATE TABLE t (
			comment VARCHAR(10),
			create_date DATE,
			a INT
				COMMENT 'on its own line',
			b INT
		)
		COMMENT = 'The table';
	`);
	assert.deepEqual(columnsOf(table), ['comment: VARCHAR(10)', 'create_date: DATE', 'a: INT [-- on its own line]', 'b: INT']);
	assert.equal(table.comment, 'The table');
});

const BATCHES: [name: string, sql: string, expected: string[]][] = [
	['GO on its own line', 'CREATE TABLE a (id INT)\nGO\nCREATE TABLE b (id INT)\nGO\n', ['a', 'b']],
	['go in lower case with a repeat count', 'CREATE TABLE a (id INT)\n  go 2\nCREATE TABLE b (id INT)', ['a', 'b']],
	['GO behind a comment', 'CREATE TABLE a (id INT)\n/* batch */ GO -- next\nCREATE TABLE b (id INT)', ['a', 'b']],
	['GO at the very end', 'CREATE TABLE a (id INT)\nGO', ['a']],
];

for (const [name, sql, expected] of BATCHES) {
	test(`${name} separates statements`, () => {
		assert.deepEqual(namesOf(sql), expected);
		assert.deepEqual(parseDdl(sql).warnings, []);
	});
}

test('a column named go is no batch separator', () => {
	assert.deepEqual(columnsOf(onlyTable('CREATE TABLE t (\n  go INT,\n  a INT\n)')), ['go: INT', 'a: INT']);
});

// ---------------------------------------------------------------------------
// Dialects
// ---------------------------------------------------------------------------

const FLAVORS: [sql: string, expected: SqlFlavor][] = [
	['CREATE TABLE t (a INT, b VARCHAR(10))', 'ansi'],
	['', 'ansi'],
	['CREATE TABLE t (a INT64)', 'bigquery'],
	['CREATE TABLE t (a STRUCT<x INT>)', 'bigquery'],
	['CREATE TABLE t (a INT, PRIMARY KEY (a) NOT ENFORCED)', 'bigquery'],
	['CREATE TABLE t (a INT) OPTIONS(description="x")', 'bigquery'],
	['CREATE TABLE `p.d.t` (a INT)', 'bigquery'],
	['CREATE TABLE ds.t (name STRING, born DATE)', 'bigquery'],
	['CREATE TABLE [dbo].[t] (a INT)', 'sqlserver'],
	['CREATE TABLE t (a INT)\nGO\n', 'sqlserver'],
	['CREATE TABLE t (a NVARCHAR(10))', 'sqlserver'],
	['CREATE TABLE t (a INT IDENTITY(1,1))', 'sqlserver'],
	['CREATE TABLE t (a INT AUTO_INCREMENT)', 'mysql'],
	['CREATE TABLE t (a INT) ENGINE=InnoDB', 'mysql'],
	['CREATE TABLE t (a INT) engine = MyISAM', 'mysql'],
	// Backticks alone: MySQL and BigQuery both write them, MySQL far more often.
	['CREATE TABLE `t` (`a` INT)', 'mysql'],
	['CREATE TABLE t (a SERIAL)', 'postgres'],
	['CREATE TABLE t (a bigserial)', 'postgres'],
	["CREATE TABLE t (a TEXT DEFAULT 'x'::text)", 'postgres'],
	['CREATE FUNCTION f() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql', 'postgres'],
	['CREATE TABLE t (a CHARACTER VARYING(10))', 'postgres'],
	// Markers inside comments and strings say nothing.
	["CREATE TABLE t (a INT DEFAULT 0) -- SERIAL, INT64\n; SELECT 'AUTO_INCREMENT [x] ::'", 'ansi'],
	// A marker behind a string whose end depends on the dialect it marks.
	["CREATE TABLE t (a INT COMMENT 'it\\'s') ENGINE=InnoDB", 'mysql'],
	["CREATE TABLE [t] ([a] [varchar](9) DEFAULT 'C:\\', [b] [int])", 'sqlserver'],
	["CREATE TABLE t (a SERIAL, b TEXT DEFAULT E'it\\'s `quoted`', c INT)", 'postgres'],
	["CREATE TABLE t (a VARCHAR(9) DEFAULT 'C:\\', b VARCHAR(9) DEFAULT '`x`')", 'ansi'],
	// A column named like a type, an array type, a column named go.
	['CREATE TABLE t (string VARCHAR(10), a INT)', 'ansi'],
	['CREATE TABLE t (a text[], b int[3])', 'ansi'],
	['CREATE TABLE t (go INT)', 'ansi'],
	// The dialect most of the script is written in wins over a stray marker.
	['CREATE TABLE t (a SERIAL, b SERIAL, c INT DEFAULT (ARRAY[x])[1])', 'postgres'],
	['CREATE TABLE `p.d.t` (`a` INT64, `b` INT64) OPTIONS(description="AUTO_INCREMENT")', 'bigquery'],
];

for (const [sql, expected] of FLAVORS) {
	test(`detectFlavor(${JSON.stringify(sql)}) is ${expected}`, () => {
		assert.equal(detectFlavor(sql), expected);
		assert.equal(parseDdl(sql).flavor, expected);
	});
}

test('the dialect scripts are detected as what they are', () => {
	assert.deepEqual([POSTGRES, SQLSERVER, MYSQL, BIGQUERY, ANSI].map(detectFlavor), ['postgres', 'sqlserver', 'mysql', 'bigquery', 'ansi']);
});

test('a given flavour is used instead of the detected one', () => {
	const sql = 'CREATE TABLE `p.d.t` (a INT64)';
	assert.equal(parseDdl(sql).flavor, 'bigquery');
	assert.deepEqual(parseDdl(sql).tables[0].nameParts, ['p', 'd', 't']);
	assert.equal(parseDdl(sql, 'mysql').flavor, 'mysql');
	assert.deepEqual(parseDdl(sql, 'mysql').tables[0].nameParts, ['p.d.t']);
});

test('a detected dialect decides where comments and strings end', () => {
	// `#` is a name in SQL Server and a comment in MySQL.
	const temp = 'CREATE TABLE #staging ([Id] [int] NOT NULL)\nGO\n';
	assert.deepEqual(namesOf(temp), ['#staging']);
	assert.deepEqual(parseDdl('CREATE TABLE t (a INT AUTO_INCREMENT # b INT\n)').tables.map(columnsOf), [['a: INT [identity]']]);
	// A backslash shields a quote in MySQL and is an ordinary character elsewhere.
	const escaped = "CREATE TABLE t (a VARCHAR(9) COMMENT 'it\\'s, a', b INT)";
	assert.deepEqual(parseDdl(`${escaped} ENGINE=InnoDB`).tables.map(columnsOf), [["a: VARCHAR(9) [-- it's, a]", 'b: INT']]);
	const path = "CREATE TABLE t (a VARCHAR(9) DEFAULT 'C:\\', b INT)";
	assert.deepEqual(parseDdl(path).tables.map(columnsOf), [["a: VARCHAR(9) [default 'C:\\']", 'b: INT']]);
});

// ---------------------------------------------------------------------------
// String literals
// ---------------------------------------------------------------------------

const LITERALS: [literal: string, flavor: SqlFlavor | undefined, expected: string][] = [
	["'plain'", undefined, 'plain'],
	["''", undefined, ''],
	["'it''s'", undefined, "it's"],
	["''''", undefined, "'"],
	['"x"', undefined, 'x'],
	['"say ""hi"""', undefined, 'say "hi"'],
	["N'süß'", undefined, 'süß'],
	["n'lower'", undefined, 'lower'],
	["E'a\\nb\\t\\'c\\\\'", undefined, "a\nb\t'c\\"],
	["E'\\x41\\u00e4\\U0001F600'", undefined, 'Aä\u{1F600}'],
	['$$it\'s; "raw" \\n$$', undefined, 'it\'s; "raw" \\n'],
	['$tag$a $$ b$tag$', undefined, 'a $$ b'],
	['"""a "quoted" word\nand a line"""', undefined, 'a "quoted" word\nand a line'],
	["'''it's'''", undefined, "it's"],
	['"""tab\\there"""', undefined, 'tab\there'],
	["r'a\\nb'", undefined, 'a\\nb'],
	['R"a\\"b"', undefined, 'a\\"b'],
	['r"""a\\d"""', undefined, 'a\\d'],
	// A backslash in plain quotes is an escape only where the dialect says so.
	["'a\\nb'", undefined, 'a\\nb'],
	["'a\\nb'", 'postgres', 'a\\nb'],
	["'a\\nb'", 'sqlserver', 'a\\nb'],
	["'a\\nb'", 'mysql', 'a\nb'],
	["'it\\'s'", 'mysql', "it's"],
	['"a\\"b"', 'bigquery', 'a"b'],
	// Three quotes are a string of its own kind only in BigQuery.
	["'''a'''", 'postgres', "'a'"],
	["'''a'''", 'bigquery', 'a'],
	["  'padded'  ", undefined, 'padded'],
	// No literal: returned as it is.
	['CURRENT_TIMESTAMP', undefined, 'CURRENT_TIMESTAMP'],
	['42', undefined, '42'],
	['', undefined, ''],
	["'a' || 'b'", undefined, "'a' || 'b'"],
	["'x'::text", undefined, "'x'::text"],
	["'open", undefined, "'open"],
	['`name`', undefined, '`name`'],
	["nextval('seq')", undefined, "nextval('seq')"],
];

for (const [literal, flavor, expected] of LITERALS) {
	test(`decodeSqlString(${JSON.stringify(literal)}${flavor ? `, ${flavor}` : ''}) is ${JSON.stringify(expected)}`, () => {
		assert.equal(decodeSqlString(literal, flavor), expected);
	});
}

// ---------------------------------------------------------------------------
// Tolerance
// ---------------------------------------------------------------------------

test('no cut through a script makes the parser throw', () => {
	const flavors: (SqlFlavor | undefined)[] = [undefined, 'ansi', 'bigquery', 'postgres', 'sqlserver', 'mysql'];
	for (const script of [POSTGRES, SQLSERVER, MYSQL, BIGQUERY, ANSI]) {
		for (const flavor of flavors) {
			assert.ok(parseDdl(script, flavor).tables.length > 0);
		}
		for (let cut = 0; cut <= script.length; cut++) {
			parseDdl(script.slice(0, cut));
			parseDdl(script.slice(cut));
		}
	}
});

const BROKEN: string[] = [
	'CREATE',
	'CREATE TABLE (',
	'CREATE TABLE t (',
	'CREATE TABLE t ((((',
	'CREATE TABLE t ))))',
	'CREATE TABLE t (a',
	'CREATE TABLE t (a INT DEFAULT',
	'CREATE TABLE t (a INT REFERENCES',
	'CREATE TABLE t (a INT REFERENCES p (',
	'CREATE TABLE t (a STRUCT<',
	'CREATE TABLE t (a STRUCT<b ARRAY<',
	'CREATE TABLE t (a INT, PRIMARY KEY',
	'CREATE TABLE t (a INT, FOREIGN KEY (a) REFERENCES',
	'CREATE TABLE t (a INT, CONSTRAINT',
	'CREATE TABLE t (a INT) OPTIONS(',
	'CREATE TABLE t (a INT) COMMENT',
	'CREATE TABLE [',
	'CREATE TABLE [t',
	'CREATE TABLE t ([',
	'CREATE TABLE t (a INT [',
	'CREATE TABLE t (a INT GENERATED',
	'CREATE TABLE t (a INT ON',
	'CREATE TABLE t (a INT NOT',
	'CREATE UNIQUE',
	'CREATE UNIQUE INDEX i ON',
	'CREATE UNIQUE INDEX i ON t (',
	'ALTER TABLE',
	'ALTER TABLE t ADD',
	'ALTER TABLE t ADD CONSTRAINT',
	'ALTER TABLE t ADD FOREIGN KEY (',
	'ALTER TABLE t ALTER COLUMN',
	'ALTER TABLE t MODIFY',
	'COMMENT ON',
	'COMMENT ON COLUMN',
	'COMMENT ON TABLE t IS',
	'EXEC',
	'EXEC sp_addextendedproperty',
	"EXEC sp_addextendedproperty @name = , , 'x'",
	'GO',
	'GO 5',
	';;;',
	')))',
	"'",
	'"',
	'`',
	'$$',
	'/*',
	'[',
	'.',
	'\u0000\uffff\ud83d',
];

for (const sql of BROKEN) {
	test(`the broken input ${JSON.stringify(sql)} is read without an exception`, () => {
		for (const flavor of [undefined, 'ansi', 'bigquery', 'postgres', 'sqlserver', 'mysql'] as const) {
			// Followed by a table, to see that the parser also finds its way out again.
			const script = parseDdl(`${sql}\n;\nCREATE TABLE after_it (id INT);`, flavor);
			assert.ok(Array.isArray(script.tables) && Array.isArray(script.warnings));
			parseDdl(sql, flavor);
		}
	});
}

test('a type and a name of more parts than a call takes arguments are read like any other', () => {
	const count = 150000;
	const fields = Array.from({ length: count }, (_, index) => `f${index} INT64`).join(', ');
	const table = onlyTable(`CREATE TABLE \`${'p.'.repeat(count)}t\` (a STRUCT<${fields}>, b INT64)`, 'bigquery');
	assert.equal(table.nameParts.length, count + 1);
	assert.deepEqual(
		table.columns.map((column) => column.type.name),
		['STRUCT', 'INT64'],
	);
	assert.equal(structFields(table.columns[0].type).length, count);
});

test('brackets nested deeper than any real statement do not exhaust the stack', () => {
	const depth = 20000;
	const sql = `CREATE TABLE t (a INT DEFAULT ${'('.repeat(depth)}1${')'.repeat(depth)}, b INT CHECK ${'('.repeat(depth)}, c ${'ARRAY<'.repeat(depth)}INT);`;
	assert.deepEqual(
		onlyTable(sql).columns.map((column) => column.name),
		['a', 'b'],
	);
});
