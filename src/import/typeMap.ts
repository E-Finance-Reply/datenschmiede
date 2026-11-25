/**
 * Maps the column types of a SQL script (see ddl/parser.ts) to the twelve
 * column types of a table definition.
 *
 * The mapping answers one question — which kind of value a generator has to
 * produce — and deliberately loses the rest (precision, time zones, storage
 * size). Where it loses something a reviewer should know about, the result
 * carries a note. `email` is never derived: no SQL type says so.
 *
 * Deliberately free of any vscode dependency (easy to test).
 */

import type { COLUMN_TYPES } from '../table/model';
import type { ParsedType, SqlFlavor } from './ddl/parser';

/** One of the column types of a table definition — the values of COLUMN_TYPES, which table/model.ts lists without a type of their own. */
export type ColumnType = (typeof COLUMN_TYPES)[number];

/** A SQL type as a column type of a table definition. */
export interface MappedType {
	type: ColumnType;
	/** A short English note code for the review when information is lost, else undefined. One of: 'binary', 'geography', 'interval', 'rowversion', 'array', 'struct', 'unknown'. */
	note?: 'binary' | 'geography' | 'interval' | 'rowversion' | 'array' | 'struct' | 'unknown';
	/** For decimal: digits after the point if the type names them (NUMERIC(10,2) -> 2; NUMERIC(10) -> 0, the scale a precision alone implies). */
	scale?: number;
	/** For char types with a length: that length (VARCHAR(40) -> 40). */
	length?: number;
}

/** The mapping by type name: target type, note, and the names (as ParsedType.name gives them) that map to it. */
const MAPPINGS: [type: ColumnType, note: MappedType['note'], names: string[]][] = [
	[
		'integer',
		undefined,
		[
			'INT',
			'INTEGER',
			'SMALLINT',
			'BIGINT',
			'TINYINT',
			'MEDIUMINT',
			'INT2',
			'INT4',
			'INT8',
			'INT64',
			'BYTEINT',
			'SERIAL',
			'BIGSERIAL',
			'SMALLSERIAL',
			'SERIAL2',
			'SERIAL4',
			'SERIAL8',
			'YEAR',
		],
	],
	['decimal', undefined, ['DECIMAL', 'DEC', 'NUMERIC', 'NUMBER', 'MONEY', 'SMALLMONEY', 'BIGNUMERIC', 'BIGDECIMAL']],
	['float', undefined, ['FLOAT', 'FLOAT4', 'FLOAT8', 'REAL', 'DOUBLE', 'DOUBLE PRECISION', 'FLOAT64']],
	['boolean', undefined, ['BOOL', 'BOOLEAN']],
	['date', undefined, ['DATE']],
	['time', undefined, ['TIME', 'TIMETZ', 'TIME WITH TIME ZONE', 'TIME WITHOUT TIME ZONE']],
	[
		'datetime',
		undefined,
		[
			'DATETIME',
			'DATETIME2',
			'SMALLDATETIME',
			'TIMESTAMP',
			'TIMESTAMPTZ',
			'TIMESTAMP WITH TIME ZONE',
			'TIMESTAMP WITHOUT TIME ZONE',
			'TIMESTAMP WITH LOCAL TIME ZONE',
			'DATETIMEOFFSET',
		],
	],
	['uuid', undefined, ['UUID', 'UNIQUEIDENTIFIER']],
	['json', undefined, ['JSON', 'JSONB', 'HSTORE']],
	['json', 'struct', ['STRUCT', 'RECORD']],
	[
		'text',
		undefined,
		['TEXT', 'TINYTEXT', 'MEDIUMTEXT', 'LONGTEXT', 'NTEXT', 'CLOB', 'NCLOB', 'XML', 'LONG VARCHAR', 'CHARACTER LARGE OBJECT', 'CHAR LARGE OBJECT', 'NCHAR LARGE OBJECT', 'NATIONAL CHARACTER LARGE OBJECT'],
	],
	[
		'string',
		undefined,
		[
			'CHAR',
			'NCHAR',
			'VARCHAR',
			'NVARCHAR',
			'VARCHAR2',
			'NVARCHAR2',
			'CHARACTER',
			'CHARACTER VARYING',
			'CHAR VARYING',
			'NCHAR VARYING',
			'NATIONAL CHARACTER',
			'NATIONAL CHARACTER VARYING',
			'NATIONAL CHAR',
			'NATIONAL CHAR VARYING',
			'NATIONAL VARCHAR',
			'STRING',
			'ENUM',
			'SET',
			'BPCHAR',
			'CITEXT',
			'NAME',
			'SYSNAME',
		],
	],
	[
		'string',
		'binary',
		[
			'BYTES',
			'BLOB',
			'TINYBLOB',
			'MEDIUMBLOB',
			'LONGBLOB',
			'BINARY',
			'VARBINARY',
			'BYTEA',
			'IMAGE',
			'RAW',
			'LONG RAW',
			'LONG VARBINARY',
			'BINARY VARYING',
			'BINARY LARGE OBJECT',
			'BIT VARYING',
			'VARBIT',
		],
	],
	[
		'string',
		'geography',
		[
			'GEOGRAPHY',
			'GEOMETRY',
			'POINT',
			'LINESTRING',
			'POLYGON',
			'MULTIPOINT',
			'MULTILINESTRING',
			'MULTIPOLYGON',
			'GEOMETRYCOLLECTION',
			'LINE',
			'LSEG',
			'BOX',
			'PATH',
			'CIRCLE',
		],
	],
	['string', 'interval', ['INTERVAL', 'RANGE', 'INT4RANGE', 'INT8RANGE', 'NUMRANGE', 'TSRANGE', 'TSTZRANGE', 'DATERANGE']],
];

const BY_NAME = new Map<string, { type: ColumnType; note: MappedType['note'] }>();
for (const [type, note, names] of MAPPINGS) {
	for (const name of names) {
		BY_NAME.set(name, { type, note });
	}
}

const WHOLE_NUMBER = /^\d+$/;

/**
 * Digits after the point of a decimal type. The second argument names them;
 * with a precision alone there are none — every dialect reads NUMERIC(10) as
 * NUMERIC(10, 0). Without arguments the type leaves them open.
 */
function decimalScale(args: string[]): number | undefined {
	const scale = args.length > 1 ? args[1].trim() : '0';
	return args.length > 0 && WHOLE_NUMBER.test(scale) ? Number(scale) : undefined;
}

/** Maps a parsed SQL type to a column type of a table definition; a type nothing is known about becomes a string with the note 'unknown'. */
export function mapSqlType(type: ParsedType, flavor: SqlFlavor): MappedType {
	// An array of whatever is a list of values — only JSON can hold one.
	if (type.array) {
		return { type: 'json', note: 'array' };
	}
	const name = type.name.toUpperCase();
	const first = type.args[0]?.trim().toUpperCase();

	// SQL Server's TIMESTAMP is no point in time but a row version counter
	// (an eight-byte binary the server sets); everywhere else it is a timestamp.
	if (name === 'ROWVERSION' || (name === 'TIMESTAMP' && flavor === 'sqlserver')) {
		return { type: 'string', note: 'rowversion' };
	}
	// MySQL has no boolean type of its own: BOOLEAN is TINYINT(1) there.
	if (name === 'TINYINT' && first === '1') {
		return { type: 'boolean' };
	}
	// A single bit is a flag, several are a bit string.
	if (name === 'BIT') {
		return first === undefined || first === '1' ? { type: 'boolean' } : { type: 'string', note: 'binary' };
	}
	// SQL Server's replacement for TEXT: a string without a limit.
	if (first === 'MAX' && (name === 'VARCHAR' || name === 'NVARCHAR')) {
		return { type: 'text' };
	}

	const known = BY_NAME.get(name);
	if (!known) {
		return { type: 'string', note: 'unknown' };
	}
	const mapped: MappedType = { type: known.type };
	if (known.note) {
		mapped.note = known.note;
	}
	if (known.type === 'decimal') {
		const scale = decimalScale(type.args);
		if (scale !== undefined) {
			mapped.scale = scale;
		}
	}
	// The length of a char type, also in Oracle's form VARCHAR2(40 CHAR) — the
	// arguments of ENUM and SET are its values, not a length.
	const length = known.type === 'string' && !known.note ? /^\d+/.exec(first ?? '')?.[0] : undefined;
	if (length !== undefined) {
		mapped.length = Number(length);
	}
	return mapped;
}
