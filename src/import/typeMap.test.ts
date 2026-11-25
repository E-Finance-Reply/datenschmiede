import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MappedType, mapSqlType } from './typeMap';
import { SqlFlavor, parseTypeText } from './ddl/parser';
import { COLUMN_TYPES } from '../table/model';

/** The mapping table of the import: per target type (and note) the SQL types that become it. */
const TABLE: [expected: MappedType, types: string[]][] = [
	[
		{ type: 'integer' },
		['INT', 'INTEGER', 'SMALLINT', 'BIGINT', 'TINYINT', 'MEDIUMINT', 'INT2', 'INT4', 'INT8', 'INT64', 'BYTEINT', 'SERIAL', 'BIGSERIAL', 'SMALLSERIAL', 'YEAR'],
	],
	[{ type: 'integer' }, ['TINYINT(4)', 'INT(11)', 'INT UNSIGNED', 'bigint(20) unsigned zerofill', '[int]']],
	[{ type: 'decimal' }, ['DECIMAL', 'DEC', 'NUMERIC', 'NUMBER', 'MONEY', 'SMALLMONEY', 'BIGNUMERIC', 'BIGDECIMAL']],
	[{ type: 'float' }, ['FLOAT', 'FLOAT4', 'FLOAT8', 'REAL', 'DOUBLE', 'DOUBLE PRECISION', 'FLOAT64', 'FLOAT(53)', 'double(10,2)']],
	[{ type: 'boolean' }, ['BOOL', 'BOOLEAN', 'BIT', 'BIT(1)', 'TINYINT(1)', 'tinyint(1) unsigned']],
	[{ type: 'date' }, ['DATE']],
	[{ type: 'time' }, ['TIME', 'TIMETZ', 'TIME WITH TIME ZONE', 'TIME WITHOUT TIME ZONE', 'time(3) without time zone']],
	[
		{ type: 'datetime' },
		[
			'DATETIME',
			'DATETIME2',
			'DATETIME2(7)',
			'SMALLDATETIME',
			'TIMESTAMP',
			'TIMESTAMPTZ',
			'TIMESTAMP WITH TIME ZONE',
			'TIMESTAMP WITHOUT TIME ZONE',
			'timestamp(6) with time zone',
			'DATETIMEOFFSET',
		],
	],
	[{ type: 'uuid' }, ['UUID', 'UNIQUEIDENTIFIER']],
	[{ type: 'json' }, ['JSON', 'JSONB', 'HSTORE']],
	[{ type: 'json', note: 'struct' }, ['STRUCT<a INT64, b STRING>', 'RECORD']],
	[{ type: 'json', note: 'array' }, ['ARRAY<STRING>', 'ARRAY<STRUCT<a INT64>>', 'INT[]', 'text[][]', 'INT ARRAY', 'REPEATED RECORD', 'uuid[]']],
	[{ type: 'text' }, ['TEXT', 'TINYTEXT', 'MEDIUMTEXT', 'LONGTEXT', 'NTEXT', 'CLOB', 'NCLOB', 'XML', 'VARCHAR(MAX)', 'NVARCHAR(MAX)', '[nvarchar](max)']],
	[
		{ type: 'string' },
		['CHAR', 'NCHAR', 'VARCHAR', 'NVARCHAR', 'VARCHAR2', 'NVARCHAR2', 'CHARACTER', 'CHARACTER VARYING', 'STRING', "ENUM('a', 'b')", "SET('a', 'b')", 'BPCHAR', 'CITEXT', 'NAME'],
	],
	[{ type: 'string', note: 'binary' }, ['BYTES', 'BLOB', 'TINYBLOB', 'MEDIUMBLOB', 'LONGBLOB', 'BINARY', 'BINARY(16)', 'VARBINARY', 'VARBINARY(MAX)', 'BYTEA', 'IMAGE', 'BIT(8)']],
	[{ type: 'string', note: 'geography' }, ['GEOGRAPHY', 'GEOMETRY', 'POINT', 'LINESTRING', 'POLYGON', 'MULTIPOLYGON']],
	[{ type: 'string', note: 'interval' }, ['INTERVAL', 'INTERVAL YEAR TO MONTH', 'RANGE<DATE>', 'TSTZRANGE']],
	[{ type: 'string', note: 'unknown' }, ['', 'MYTYPE', 'public.mood', 'INET', 'HIERARCHYID']],
];

for (const [expected, types] of TABLE) {
	for (const type of types) {
		test(`${type || 'a missing type'} maps to ${expected.type}${expected.note ? ` (${expected.note})` : ''}`, () => {
			assert.deepEqual(mapSqlType(parseTypeText(type), 'ansi'), expected);
		});
	}
}

const DETAILS: [type: string, flavor: SqlFlavor, expected: MappedType][] = [
	// The scale of a decimal: named, implied by a precision alone, or left open.
	['NUMERIC(10,2)', 'ansi', { type: 'decimal', scale: 2 }],
	['decimal(18, 0)', 'ansi', { type: 'decimal', scale: 0 }],
	['NUMBER(10)', 'ansi', { type: 'decimal', scale: 0 }],
	['BIGNUMERIC(40, 10)', 'bigquery', { type: 'decimal', scale: 10 }],
	['NUMBER(*, 4)', 'ansi', { type: 'decimal', scale: 4 }],
	['MONEY', 'sqlserver', { type: 'decimal' }],
	// The length of a char type.
	['VARCHAR(40)', 'ansi', { type: 'string', length: 40 }],
	['char(2)', 'ansi', { type: 'string', length: 2 }],
	['character varying(255)', 'postgres', { type: 'string', length: 255 }],
	['[nvarchar](100)', 'sqlserver', { type: 'string', length: 100 }],
	['STRING(50)', 'bigquery', { type: 'string', length: 50 }],
	['VARCHAR2(40 CHAR)', 'ansi', { type: 'string', length: 40 }],
	['NATIONAL CHARACTER VARYING(30)', 'ansi', { type: 'string', length: 30 }],
	['BINARY(16)', 'mysql', { type: 'string', note: 'binary' }],
	// SQL Server's TIMESTAMP is a row version, everyone else's a point in time.
	['TIMESTAMP', 'sqlserver', { type: 'string', note: 'rowversion' }],
	['[timestamp]', 'sqlserver', { type: 'string', note: 'rowversion' }],
	['ROWVERSION', 'sqlserver', { type: 'string', note: 'rowversion' }],
	['ROWVERSION', 'ansi', { type: 'string', note: 'rowversion' }],
	['TIMESTAMP', 'mysql', { type: 'datetime' }],
	['TIMESTAMP', 'bigquery', { type: 'datetime' }],
	['TIMESTAMP', 'postgres', { type: 'datetime' }],
	['DATETIME', 'sqlserver', { type: 'datetime' }],
	// An array wins over whatever it holds.
	['TIMESTAMP[]', 'sqlserver', { type: 'json', note: 'array' }],
	['ARRAY<NUMERIC(10, 2)>', 'bigquery', { type: 'json', note: 'array' }],
];

for (const [type, flavor, expected] of DETAILS) {
	test(`${type} read as ${flavor} maps to ${JSON.stringify(expected)}`, () => {
		assert.deepEqual(mapSqlType(parseTypeText(type), flavor), expected);
	});
}

test('the type name is matched whatever its case', () => {
	assert.deepEqual(mapSqlType({ name: 'varchar', text: 'varchar(max)', args: ['max'], array: false }, 'sqlserver'), { type: 'text' });
	assert.deepEqual(mapSqlType({ name: 'Numeric', text: 'Numeric(8, 3)', args: ['8', '3'], array: false }, 'ansi'), { type: 'decimal', scale: 3 });
});

test('every mapped type is a column type of a table definition, and email is never one of them', () => {
	const mapped = new Set<string>([...TABLE.map(([expected]) => expected.type), ...DETAILS.map(([, , expected]) => expected.type)]);
	for (const type of mapped) {
		assert.ok((COLUMN_TYPES as readonly string[]).includes(type), type);
	}
	assert.deepEqual(
		COLUMN_TYPES.filter((type) => !mapped.has(type)),
		['email'],
	);
});
