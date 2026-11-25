/**
 * Reads SQL DDL scripts — CREATE TABLE and the statements that complete a
 * table afterwards (ALTER TABLE … ADD CONSTRAINT, COMMENT ON, CREATE UNIQUE
 * INDEX, sp_addextendedproperty) — into a neutral structure that the table
 * import turns into table definitions.
 *
 * This is no SQL parser: it reads what describes a table and steps over the
 * rest. Tolerance matters more than completeness — a script is typically a
 * dump of hundreds of statements of which a handful matter, written in one of
 * five dialects or a mix of them, and one statement that cannot be read must
 * not cost the tables around it. Hence nothing here throws: what cannot be read
 * is skipped and reported in `ParsedScript.warnings`.
 *
 * Deliberately free of any vscode dependency (easy to test).
 */

import { Token, TokenizerOptions, tokenize, unquoteIdentifier } from './tokenizer';

/** SQL dialects a script can be read as — the same five a table can be written for (see SQL_DIALECTS in table/model.ts). */
export type SqlFlavor = 'ansi' | 'bigquery' | 'postgres' | 'sqlserver' | 'mysql';

/** A column type as the script writes it. */
export interface ParsedType {
	/** Base type name, upper case, without arguments: "NUMERIC", "VARCHAR", "TIMESTAMP WITH TIME ZONE", "DOUBLE PRECISION", "INT UNSIGNED" -> "INT", "STRUCT", "ARRAY". */
	name: string;
	/** The type as written, whitespace normalised: "NUMERIC(10, 2)", "STRUCT<a INT64, b ARRAY<STRING>>". */
	text: string;
	/** Arguments in round brackets as raw text pieces: ["10", "2"], ["MAX"], ["'a'", "'b'"]. Empty without brackets. */
	args: string[];
	/** `true` for array types: `INT[]`, `ARRAY<…>`, BigQuery REPEATED. */
	array: boolean;
}

/** One column of a parsed table. */
export interface ParsedColumn {
	name: string;
	type: ParsedType;
	/** `true` only where the script says NOT NULL — a key or identity column is not marked on its own. */
	notNull: boolean;
	/** Also set for every column of a table-level / ALTER TABLE primary key. */
	primaryKey: boolean;
	/** Single-column UNIQUE only (column constraint, table constraint, unique index). */
	unique: boolean;
	/** GENERATED … AS IDENTITY, IDENTITY(1,1), AUTO_INCREMENT, SERIAL/BIGSERIAL/SMALLSERIAL, a default of nextval(…). */
	identity: boolean;
	/** Column-level REFERENCES, and single-column table-level / ALTER TABLE foreign keys. */
	references?: { table: string[]; column?: string };
	/** MySQL COMMENT '…', BigQuery OPTIONS(description="…"), COMMENT ON COLUMN, sp_addextendedproperty MS_Description. */
	comment?: string;
	/** The DEFAULT expression as written. */
	defaultText?: string;
	/** Decoded values of ENUM('a','b') / SET(...). */
	enumValues?: string[];
}

/** A foreign key of a parsed table. */
export interface ParsedForeignKey {
	columns: string[];
	/** Name parts of the referenced table, outermost first. */
	table: string[];
	/** Empty when the script names none. */
	referencedColumns: string[];
}

/** One table of a script. */
export interface ParsedTable {
	/** Name parts as written, outermost first: [catalog?, schema?, table]; quotes removed, case preserved. */
	nameParts: string[];
	columns: ParsedColumn[];
	/** Column names in key order (empty without one). */
	primaryKey: string[];
	/** Every UNIQUE constraint / unique index, including the multi-column ones. */
	uniques: string[][];
	/** Every foreign key including the single-column ones (those additionally set `column.references`). */
	foreignKeys: ParsedForeignKey[];
	comment?: string;
}

/** Something of a script that was not imported. */
export interface DdlWarning {
	kind: 'skipped-statements' | 'no-columns' | 'table-from-query' | 'unknown-table' | 'unparsed-column' | 'too-large';
	/** What it is about: a table name, a statement keyword, …; never a whole statement. */
	detail: string;
	/** For 'skipped-statements': how many. */
	count?: number;
}

/** What a script holds. */
export interface ParsedScript {
	/** The given flavour, or the detected one. */
	flavor: SqlFlavor;
	tables: ParsedTable[];
	warnings: DdlWarning[];
}

/**
 * Scripts with more characters than this are not read at all: a file of that
 * size is a data dump, and tokenizing it would stall the extension host for
 * the sake of the few statements in front of the data.
 */
export const MAX_DDL_LENGTH = 20 * 1024 * 1024;

/** How deep STRUCT and ARRAY types are followed — beyond it a type is kept as text only, so no nesting can exhaust the stack. */
const MAX_TYPE_DEPTH = 32;

/** How many different statement keywords the 'skipped-statements' warning names. */
const MAX_SKIPPED_KEYWORDS = 5;

const CLOSING: Record<string, string> = { '(': ')', '[': ']', '<': '>' };

/** Type names whose `<` opens a bracket rather than compares. */
const ANGLE_TYPES = new Set(['STRUCT', 'ARRAY', 'RANGE', 'RECORD', 'MAP']);

/** Words that may stand between CREATE and TABLE. */
const TABLE_MODIFIERS = new Set(['GLOBAL', 'LOCAL', 'TEMP', 'TEMPORARY', 'UNLOGGED', 'EXTERNAL', 'FOREIGN']);

/** Words a constraint begins with — after ALTER TABLE … ADD, SQL Server lists further ones without repeating ADD. */
const CONSTRAINT_STARTS = new Set(['CONSTRAINT', 'PRIMARY', 'FOREIGN', 'UNIQUE']);

/** Words after CONSTRAINT that are the constraint itself: the name is optional (MySQL). */
const CONSTRAINT_KINDS = new Set(['PRIMARY', 'FOREIGN', 'UNIQUE', 'CHECK', 'DEFAULT', 'NOT', 'NULL', 'REFERENCES']);

/** Words between KEY/INDEX and the bracket of its columns. */
const INDEX_OPTIONS = new Set(['USING', 'BTREE', 'HASH', 'CLUSTERED', 'NONCLUSTERED', 'UNIQUE', 'COLUMNSTORE']);

/** Words directly behind a column name that begin its attributes: the column has no type (SQLite, computed columns). */
const COLUMN_KEYWORDS = new Set([
	'NOT',
	'NULL',
	'PRIMARY',
	'UNIQUE',
	'REFERENCES',
	'CONSTRAINT',
	'DEFAULT',
	'CHECK',
	'GENERATED',
	'AS',
	'COLLATE',
	'COMMENT',
	'OPTIONS',
	'IDENTITY',
	'AUTO_INCREMENT',
	'AUTOINCREMENT',
]);

/**
 * Words that end a DEFAULT expression. An expression has no terminator of its
 * own, so it runs up to the next word that can only begin another attribute —
 * CHARACTER is deliberately missing: pg_dump writes `DEFAULT 'x'::character varying`.
 */
const DEFAULT_STOPS = new Set([
	...COLUMN_KEYWORDS,
	'ON',
	'KEY',
	'WITH',
	'FOR',
	'ENCODE',
	'STORED',
	'VIRTUAL',
	'PERSISTED',
	'SPARSE',
	'ROWGUIDCOL',
	'MASKED',
	'VISIBLE',
	'INVISIBLE',
	'COLUMN_FORMAT',
	'STORAGE',
	'DEFERRABLE',
	'INITIALLY',
]);

/** Words between GENERATED and AS. */
const GENERATED_FILLERS = new Set(['ALWAYS', 'BY', 'DEFAULT', 'ON', 'NULL']);

/** PostgreSQL's types that are an integer with a sequence behind it. */
const SERIAL_TYPES = new Set(['SERIAL', 'BIGSERIAL', 'SMALLSERIAL', 'SERIAL2', 'SERIAL4', 'SERIAL8']);

/** Type names of several words, longest first so that the longest one that fits wins. */
const MULTI_WORD_TYPES = [
	'DOUBLE PRECISION',
	'CHARACTER VARYING',
	'CHARACTER LARGE OBJECT',
	'CHAR VARYING',
	'CHAR LARGE OBJECT',
	'NCHAR VARYING',
	'NCHAR LARGE OBJECT',
	'NATIONAL CHARACTER',
	'NATIONAL CHARACTER VARYING',
	'NATIONAL CHARACTER LARGE OBJECT',
	'NATIONAL CHAR',
	'NATIONAL CHAR VARYING',
	'NATIONAL VARCHAR',
	'BINARY VARYING',
	'BINARY LARGE OBJECT',
	'BIT VARYING',
	'LONG VARCHAR',
	'LONG VARBINARY',
	'LONG RAW',
	'TIME WITH TIME ZONE',
	'TIME WITHOUT TIME ZONE',
	'TIMESTAMP WITH TIME ZONE',
	'TIMESTAMP WITHOUT TIME ZONE',
	'TIMESTAMP WITH LOCAL TIME ZONE',
]
	.map((name) => name.split(' '))
	.sort((a, b) => b.length - a.length);

const MULTI_WORD_STARTS = new Set(MULTI_WORD_TYPES.map((words) => words[0]));

/** Words of an interval qualifier: `INTERVAL DAY(2) TO SECOND(6)`. */
const INTERVAL_FIELDS = new Set(['YEAR', 'MONTH', 'DAY', 'HOUR', 'MINUTE', 'SECOND', 'TO']);

/** MySQL's number attributes: part of the type as written, not of its name. */
const TYPE_MODIFIERS = new Set(['UNSIGNED', 'SIGNED', 'ZEROFILL']);

/** Parameters of sp_addextendedproperty in the order they are passed without a name. */
const EXTENDED_PROPERTY_PARAMETERS = ['name', 'value', 'level0type', 'level0name', 'level1type', 'level1name', 'level2type', 'level2name'];

const EXTENDED_PROPERTY_PROCEDURES = new Set(['sp_addextendedproperty', 'sp_updateextendedproperty']);

/** A script together with what reading it depends on. */
interface Script {
	source: string;
	tokens: Token[];
	flavor: SqlFlavor;
}

/** A field of a STRUCT type. */
interface StructField {
	name: string;
	type: ParsedType;
}

/** A type expression: its public form plus the parts {@link structFields} is asked for. */
interface TypeNode {
	type: ParsedType;
	fields: StructField[];
	/** The element type of `ARRAY<…>`. */
	element?: TypeNode;
}

/** A constraint that stands on its own: a table-level element of CREATE TABLE, or an ADD of ALTER TABLE. */
type TableConstraint =
	| { kind: 'primaryKey'; columns: string[] }
	| { kind: 'unique'; columns: string[] }
	| { kind: 'foreignKey'; key: ParsedForeignKey }
	| { kind: 'default'; column: string; text: string };

/** The word of an unquoted token in upper case; empty for every other token — a quoted name is never a keyword. */
function upper(token: Token | undefined): string {
	return token !== undefined && token.kind === 'word' ? token.text.toUpperCase() : '';
}

function isPunct(token: Token | undefined, text: string): boolean {
	return token !== undefined && token.kind === 'punct' && token.text === text;
}

function sameName(a: string, b: string): boolean {
	return a.toLowerCase() === b.toLowerCase();
}

/** Tokens that the next one follows without a blank. */
const TIGHT_BEHIND = new Set(['(', '[', '<', '.', '::']);

/** Tokens that follow the one before them without a blank. */
const TIGHT_IN_FRONT = new Set([',', ')', ']', '>', '(', '[', '<', '.', ':', '::']);

/**
 * Joins token texts the way a type is written: no blank inside brackets or in
 * front of a comma, one everywhere else.
 */
function joinPieces(pieces: string[]): string {
	let text = '';
	let previous = '';
	for (const piece of pieces) {
		text += previous === '' || TIGHT_BEHIND.has(previous) || TIGHT_IN_FRONT.has(piece) ? piece : ` ${piece}`;
		previous = piece;
	}
	return text;
}

function emptyType(text = ''): ParsedType {
	return { name: '', text, args: [], array: false };
}

/**
 * A window onto the tokens of a script: a position and an end it never reads
 * beyond. Parsing a bracket or one element of a list means opening a narrower
 * window on it, so nothing inside can run away into what follows.
 */
class Reader {
	public pos: number;
	public readonly end: number;
	private readonly script: Script;

	constructor(script: Script, start: number, end: number) {
		this.script = script;
		this.pos = start;
		this.end = end;
	}

	/** A reader on a part of this one's tokens. */
	sub(start: number, end: number): Reader {
		return new Reader(this.script, start, Math.min(end, this.end));
	}

	done(): boolean {
		return this.pos >= this.end;
	}

	peek(offset = 0): Token | undefined {
		const index = this.pos + offset;
		return index < this.end ? this.script.tokens[index] : undefined;
	}

	/** The unquoted word at the position in upper case, or empty. */
	word(offset = 0): string {
		return upper(this.peek(offset));
	}

	isPunct(text: string, offset = 0): boolean {
		return isPunct(this.peek(offset), text);
	}

	/** Steps over the given unquoted words if they follow in exactly this order. */
	take(...words: string[]): boolean {
		if (!words.every((word, offset) => this.word(offset) === word)) {
			return false;
		}
		this.pos += words.length;
		return true;
	}

	takePunct(text: string): boolean {
		if (!this.isPunct(text)) {
			return false;
		}
		this.pos++;
		return true;
	}

	/** Index of the bracket that closes the one at `open`; the end of the reader if none does. */
	closeOf(open: number): number {
		const tokens = this.script.tokens;
		const opening = tokens[open].text;
		const closing = CLOSING[opening];
		let depth = 0;
		for (let i = open; i < this.end; i++) {
			const token = tokens[i];
			if (token.kind !== 'punct') {
				continue;
			}
			if (token.text === opening) {
				depth++;
			} else if (token.text === closing && --depth === 0) {
				return i;
			}
		}
		return this.end;
	}

	/** Steps over one token — over the whole bracket if it opens one. */
	skip(): void {
		if (this.isPunct('(') || this.isPunct('[')) {
			this.pos = this.closeOf(this.pos) + 1;
		} else {
			this.pos++;
		}
	}

	/**
	 * Appends the texts of the tokens in a range, as written. One by one: a
	 * range may hold more tokens than a call can take as arguments.
	 */
	texts(from: number, to: number, into: string[] = []): string[] {
		const end = Math.min(to, this.end);
		for (let i = from; i < end; i++) {
			into.push(this.script.tokens[i].text);
		}
		return into;
	}

	/** The script between the first and the last token of a range, exactly as written. */
	sourceText(from: number, to: number): string {
		const last = Math.min(to, this.end) - 1;
		if (last < from) {
			return '';
		}
		const tokens = this.script.tokens;
		return this.script.source.slice(tokens[from].start, tokens[last].start + tokens[last].text.length);
	}

	/**
	 * Cuts a range at its commas — those outside of every bracket. The angle
	 * brackets of STRUCT<…> and ARRAY<…> count as brackets, a `<` anywhere else
	 * is a comparison.
	 */
	split(from = this.pos, to = this.end): [number, number][] {
		const tokens = this.script.tokens;
		const ranges: [number, number][] = [];
		let start = from;
		let depth = 0;
		let angles = 0;
		for (let i = from; i < to; i++) {
			const token = tokens[i];
			if (token.kind !== 'punct') {
				continue;
			}
			switch (token.text) {
				case '(':
				case '[':
					depth++;
					break;
				case ')':
				case ']':
					depth = Math.max(0, depth - 1);
					break;
				case '<':
					if (i > from && ANGLE_TYPES.has(upper(tokens[i - 1]))) {
						angles++;
					}
					break;
				case '>':
					angles = Math.max(0, angles - 1);
					break;
				case ',':
					if (depth === 0 && angles === 0) {
						ranges.push([start, i]);
						start = i + 1;
					}
					break;
			}
		}
		ranges.push([start, to]);
		return ranges;
	}

	/**
	 * Reads a name: a word, a quoted identifier, or SQL Server's `[name]`. The
	 * tokenizer leaves `[` and `]` as punctuation because they also write
	 * arrays (`INT[]`, `[1, 2]`); only here, where a name is expected, a bracket
	 * is a quote — and its content is taken from the script itself, since a
	 * name such as `[Order Details]` is several tokens.
	 */
	identifier(): string | undefined {
		const token = this.peek();
		if (token === undefined) {
			return undefined;
		}
		if (token.kind === 'word') {
			this.pos++;
			return token.text;
		}
		if (token.kind === 'quoted') {
			this.pos++;
			return unquoteIdentifier(token.text);
		}
		if (!isPunct(token, '[')) {
			return undefined;
		}
		for (let i = this.pos + 1; i < this.end; i++) {
			const inner = this.script.tokens[i];
			if (inner.lineStart || isPunct(inner, '[')) {
				break;
			}
			if (isPunct(inner, ']')) {
				const name = this.script.source.slice(token.start + 1, inner.start).trim();
				if (name === '') {
					break;
				}
				this.pos = i + 1;
				return name;
			}
		}
		return undefined;
	}

	/**
	 * Reads a name of several parts (`schema.table`, `[db]..[table]`). BigQuery
	 * writes the whole path inside one pair of backticks, so there a backtick
	 * name is cut at its dots — except in MySQL, where a dot inside backticks
	 * is part of the name.
	 */
	qualifiedName(): string[] {
		const parts: string[] = [];
		for (;;) {
			const token = this.peek();
			let part = this.identifier();
			if (token === undefined || part === undefined) {
				break;
			}
			if (token.kind === 'word' && this.script.flavor === 'bigquery') {
				part += this.dashedRest(token);
			}
			if (token.kind === 'quoted' && token.text[0] === '`' && this.script.flavor !== 'mysql') {
				for (const piece of part.split('.')) {
					if (piece !== '') {
						parts.push(piece);
					}
				}
			} else {
				parts.push(part);
			}
			if (!this.isPunct('.')) {
				break;
			}
			// SQL Server leaves the schema out as `db..table`: no part between two dots.
			while (this.isPunct('.')) {
				this.pos++;
			}
		}
		return parts;
	}

	/**
	 * BigQuery project ids contain dashes and may be written without backticks
	 * (`my-project.dataset.table`): what follows the word without a gap, dash
	 * by dash, belongs to it.
	 */
	private dashedRest(first: Token): string {
		let rest = '';
		let last = first;
		for (;;) {
			const dash = this.peek();
			const next = this.peek(1);
			if (
				dash === undefined ||
				next === undefined ||
				!isPunct(dash, '-') ||
				(next.kind !== 'word' && next.kind !== 'number') ||
				dash.start !== last.start + last.text.length ||
				next.start !== dash.start + 1
			) {
				return rest;
			}
			rest += `-${next.text}`;
			last = next;
			this.pos += 2;
		}
	}
}

/** Completes a type name of several words (`DOUBLE` + `PRECISION`) if the words that follow fit one. */
function extendTypeName(r: Reader, name: string, pieces: string[]): string {
	const have = name.split(' ');
	if (!MULTI_WORD_STARTS.has(have[0])) {
		return name;
	}
	for (const words of MULTI_WORD_TYPES) {
		if (words.length <= have.length || !have.every((word, index) => words[index] === word)) {
			continue;
		}
		const from = r.pos;
		if (r.take(...words.slice(have.length))) {
			r.texts(from, r.pos, pieces);
			return words.join(' ');
		}
	}
	return name;
}

/** Steps over the bracket at the position and notes its tokens as part of the type's text. */
function takeBracket(r: Reader, pieces: string[]): Reader {
	const close = r.closeOf(r.pos);
	const inner = r.sub(r.pos + 1, close);
	r.texts(r.pos, close + 1, pieces);
	r.pos = close + 1;
	return inner;
}

/** Reads the fields between the angle brackets of a STRUCT. */
function parseStructFields(inner: Reader, depth: number): StructField[] {
	const fields: StructField[] = [];
	for (const [from, to] of inner.split()) {
		const field = inner.sub(from, to);
		if (field.done()) {
			continue;
		}
		const start = field.pos;
		let name = field.identifier() ?? '';
		// A type on its own (`STRUCT<INT64, STRING>`) is a field without a name.
		if (field.done() || field.isPunct('<') || field.isPunct('(') || field.isPunct('[') || field.isPunct('.')) {
			name = '';
			field.pos = start;
		} else {
			// Hive and Spark separate name and type with a colon.
			field.takePunct(':');
		}
		const rest = field.pos;
		const type = parseTypeNode(field, depth)?.type ?? emptyType(joinPieces(field.texts(rest, field.end)));
		fields.push({ name, type });
	}
	return fields;
}

/**
 * Reads a type expression at the position: a name of one or several words,
 * arguments in round brackets, the fields of a STRUCT or the element of an
 * ARRAY in angle brackets, and array brackets behind it. `undefined` (and
 * nothing consumed) if no name stands there.
 */
function parseTypeNode(r: Reader, depth = 0): TypeNode | undefined {
	const start = r.pos;
	const pieces: string[] = [];
	const args: string[] = [];
	let fields: StructField[] = [];
	let element: TypeNode | undefined;
	let array = false;

	// BigQuery's schema notation gives an array as a mode in front of the type.
	const mode = r.peek();
	if (mode !== undefined && upper(mode) === 'REPEATED' && r.peek(1)?.kind === 'word') {
		pieces.push(mode.text);
		r.pos++;
		array = true;
	}

	// The name may carry a schema (`public.citext`, `[dbo].[Money]`) — the type is its last part.
	const nameParts = r.qualifiedName();
	if (nameParts.length === 0) {
		r.pos = start;
		return undefined;
	}
	let name = nameParts[nameParts.length - 1].toUpperCase();
	pieces.push(nameParts.join('.'));
	if (name === 'ARRAY') {
		array = true;
	}

	if (r.isPunct('<') && ANGLE_TYPES.has(name)) {
		const inner = takeBracket(r, pieces);
		if (depth < MAX_TYPE_DEPTH && (name === 'STRUCT' || name === 'RECORD')) {
			fields = parseStructFields(inner, depth + 1);
		} else if (depth < MAX_TYPE_DEPTH && name === 'ARRAY') {
			element = parseTypeNode(inner, depth + 1);
		}
	} else {
		// The arguments stand behind the whole name (`CHARACTER VARYING(20)`) or
		// in the middle of it (`TIMESTAMP(6) WITH TIME ZONE`).
		name = extendTypeName(r, name, pieces);
		if (r.isPunct('(')) {
			const inner = takeBracket(r, pieces);
			for (const [from, to] of inner.split()) {
				const arg = joinPieces(inner.texts(from, to));
				if (arg !== '') {
					args.push(arg);
				}
			}
			name = extendTypeName(r, name, pieces);
		}
		while ((name === 'INTERVAL' && INTERVAL_FIELDS.has(r.word())) || TYPE_MODIFIERS.has(r.word())) {
			r.texts(r.pos, r.pos + 1, pieces);
			r.pos++;
			if (name === 'INTERVAL' && r.isPunct('(')) {
				takeBracket(r, pieces);
			}
		}
	}

	// `INT[]`, `INT[3][3]`, `INT ARRAY[4]`. A bracket holding a name instead is
	// SQL Server's quoting and belongs to whatever follows the type.
	for (;;) {
		const sized = r.peek(1)?.kind === 'number' && r.isPunct(']', 2);
		if (r.isPunct('[') && (r.isPunct(']', 1) || sized)) {
			const length = sized ? 3 : 2;
			r.texts(r.pos, r.pos + length, pieces);
			r.pos += length;
		} else if (r.word() === 'ARRAY' || r.word() === 'REPEATED') {
			r.texts(r.pos, r.pos + 1, pieces);
			r.pos++;
		} else {
			break;
		}
		array = true;
	}

	return { type: { name, text: joinPieces(pieces), args, array }, fields, element };
}

/** Reads a type that stands on its own, outside of a script. */
function readTypeText(text: string): TypeNode | undefined {
	const tokens = tokenize(text);
	return parseTypeNode(new Reader({ source: text, tokens, flavor: 'ansi' }, 0, tokens.length));
}

/** Parses one type expression on its own, e.g. the `data_type` string of BigQuery's INFORMATION_SCHEMA ("ARRAY<STRUCT<a INT64, b STRING>>"). */
export function parseTypeText(text: string): ParsedType {
	return readTypeText(text)?.type ?? emptyType(text.trim().replace(/\s+/g, ' '));
}

/** For STRUCT types: the fields in order (name + type), parsed recursively; [] for anything else. For ARRAY<STRUCT<…>> the fields of the element. */
export function structFields(type: ParsedType): { name: string; type: ParsedType }[] {
	let node = readTypeText(type.text);
	while (node !== undefined && node.fields.length === 0 && node.element !== undefined) {
		node = node.element;
	}
	return node?.fields ?? [];
}

const DOLLAR_LITERAL = /^\$([^$\s]*)\$([\s\S]*)\$\1\$$/;

const STRING_PREFIX = /^(?:[NEBX]|RB?|BR)(?=['"])/i;

const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', a: '\x07', '0': '\0' };

/** Escapes that give a character by its number, with the count of hex digits they take. */
const CODE_ESCAPES: Record<string, number> = { x: 2, u: 4, U: 8 };

/**
 * Decodes a SQL string literal as written ('it''s', "x", N'…', E'…\n', $tag$…$tag$, BigQuery """…""" and r'…') to its value; returns the input unchanged if it is no literal.
 *
 * Whether a backslash inside plain quotes escapes depends on the dialect: with
 * the flavour `mysql` or `bigquery` it does, without one (and in the other
 * dialects) it is an ordinary character, as in standard SQL. Likewise three
 * quotes open a triple-quoted string only in BigQuery, or when no flavour
 * says otherwise.
 */
export function decodeSqlString(literal: string, flavor?: SqlFlavor): string {
	const text = literal.trim();
	const dollar = DOLLAR_LITERAL.exec(text);
	if (dollar) {
		return dollar[2];
	}
	const prefix = STRING_PREFIX.exec(text)?.[0].toUpperCase() ?? '';
	const body = text.slice(prefix.length);
	const quote = body[0];
	if (quote !== "'" && quote !== '"') {
		return literal;
	}
	const fence = quote.repeat(3);
	const triple = (flavor === undefined || flavor === 'bigquery') && body.length >= 6 && body.startsWith(fence) && body.endsWith(fence);
	if (!triple && (body.length < 2 || !body.endsWith(quote))) {
		return literal;
	}
	const inner = triple ? body.slice(3, -3) : body.slice(1, -1);
	if (prefix.includes('R')) {
		return inner;
	}
	const escapes = triple || prefix === 'E' || flavor === 'mysql' || flavor === 'bigquery';
	let value = '';
	for (let i = 0; i < inner.length; i++) {
		const c = inner[i];
		if (escapes && c === '\\' && i + 1 < inner.length) {
			const escaped = inner[++i];
			const digits = CODE_ESCAPES[escaped];
			const hex = digits === undefined ? '' : inner.slice(i + 1, i + 1 + digits);
			const code = /^[0-9A-Fa-f]+$/.test(hex) && hex.length === digits ? parseInt(hex, 16) : -1;
			if (code >= 0 && code <= 0x10ffff) {
				value += String.fromCodePoint(code);
				i += hex.length;
			} else {
				value += ESCAPES[escaped] ?? escaped;
			}
		} else if (c === quote && !triple) {
			// A single quote in the middle ends the literal: this is an
			// expression of several literals ('a' || 'b'), not one of them.
			if (inner[i + 1] !== quote) {
				return literal;
			}
			value += quote;
			i++;
		} else {
			value += c;
		}
	}
	return value;
}

/** The lexical rules of a dialect. */
function tokenizerOptions(flavor: SqlFlavor): TokenizerOptions {
	return {
		// PostgreSQL has `#` operators and SQL Server `#temp` tables; for an
		// unknown dialect a comment is the likelier meaning.
		hashComments: flavor !== 'postgres' && flavor !== 'sqlserver',
		// For an unknown dialect the standard reading: a SQL Server path such as
		// 'C:\' would otherwise swallow everything up to the next quote (for
		// the scripts that do escape with backslashes see detect).
		backslashEscapes: flavor === 'mysql' || flavor === 'bigquery',
		tripleQuotes: flavor === 'bigquery',
	};
}

/** `true` if reading the script by other rules can give other tokens — that is, if it holds what the rules differ in. */
function readsDifferently(text: string, read: TokenizerOptions, wanted: TokenizerOptions): boolean {
	return (
		(read.hashComments !== wanted.hashComments && text.includes('#')) ||
		(read.backslashEscapes !== wanted.backslashEscapes && text.includes('\\')) ||
		(read.tripleQuotes !== wanted.tripleQuotes && (text.includes("'''") || text.includes('"""')))
	);
}

/**
 * Index behind a `GO` line that begins at token `i`, or `i` itself if there is
 * none: GO separates batches only when it stands alone on its line, at most
 * followed by a repeat count.
 */
function goLineEnd(tokens: Token[], i: number): number {
	const token = tokens[i];
	if (!token.lineStart || upper(token) !== 'GO') {
		return i;
	}
	const next: Token | undefined = tokens[i + 1];
	if (next === undefined || next.lineStart) {
		return i + 1;
	}
	const after: Token | undefined = tokens[i + 2];
	return next.kind === 'number' && (after === undefined || after.lineStart) ? i + 2 : i;
}

/** `true` if CREATE at token `i` is followed — past its modifiers — by TABLE. */
function createsTable(tokens: Token[], i: number): boolean {
	let next = i + 1;
	while (['OR', 'REPLACE'].includes(upper(tokens[next])) || TABLE_MODIFIERS.has(upper(tokens[next]))) {
		next++;
	}
	return upper(tokens[next]) === 'TABLE';
}

/** `true` if EXEC at token `i` calls one of the procedures that set a description. */
function callsExtendedProperty(tokens: Token[], i: number): boolean {
	for (let next = i + 1; next < tokens.length && next <= i + 6; next++) {
		if (EXTENDED_PROPERTY_PROCEDURES.has(upper(tokens[next]).toLowerCase())) {
			return true;
		}
	}
	return false;
}

/**
 * `true` if the word at the start of a line begins a new statement although
 * the one before it was never closed. SQL Server scripts routinely leave the
 * semicolons out, so the statements that matter here are also recognised by
 * their first words — but only those that can stand nowhere else, since a
 * wrong cut would lose the rest of a statement. Inside an open bracket only
 * CREATE TABLE and ALTER TABLE count: there they can only mean that the
 * bracket was never closed.
 */
function startsStatement(tokens: Token[], i: number, depth: number): boolean {
	switch (upper(tokens[i])) {
		case 'CREATE':
			return depth === 0 || createsTable(tokens, i);
		case 'ALTER':
			return upper(tokens[i + 1]) === 'TABLE';
		case 'COMMENT':
			return depth === 0 && upper(tokens[i + 1]) === 'ON';
		case 'EXEC':
		case 'EXECUTE':
			return depth === 0 && callsExtendedProperty(tokens, i);
		default:
			return false;
	}
}

/**
 * Cuts a script into statements, as ranges of tokens: at every `;`, at `GO`
 * lines, and in front of a line that begins a statement (see startsStatement).
 * A `;` ends a statement inside brackets as well — outside of strings it does
 * not occur there, so it can only mean that a bracket is missing, and cutting
 * keeps that damage inside the one statement.
 */
function splitStatements(tokens: Token[]): [number, number][] {
	const statements: [number, number][] = [];
	let start = 0;
	let depth = 0;
	const cut = (end: number, next: number): void => {
		if (end > start) {
			statements.push([start, end]);
		}
		start = next;
		depth = 0;
	};
	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i];
		if (token.kind === 'punct') {
			if (token.text === ';') {
				cut(i, i + 1);
			} else if (token.text === '(') {
				depth++;
			} else if (token.text === ')') {
				depth = Math.max(0, depth - 1);
			}
		} else if (token.kind === 'word' && token.lineStart) {
			const batchEnd = goLineEnd(tokens, i);
			if (batchEnd > i) {
				cut(i, batchEnd);
				i = batchEnd - 1;
			} else if (i > start && startsStatement(tokens, i, depth)) {
				cut(i, i);
			}
		}
	}
	cut(tokens.length, tokens.length);
	return statements;
}

/** What a skipped statement is, for the warning: its first word, with the object for CREATE, ALTER and DROP. */
function statementKeyword(tokens: Token[], start: number, end: number): string {
	const first = upper(tokens[start]);
	if (first !== 'CREATE' && first !== 'ALTER' && first !== 'DROP') {
		return first;
	}
	let next = start + 1;
	while (next < end && ['OR', 'REPLACE'].includes(upper(tokens[next]))) {
		next++;
	}
	const second = next < end ? upper(tokens[next]) : '';
	return second === '' ? first : `${first} ${second}`;
}

/** `true` if the word behind a name is in the place of a type: between the name and the end of the definition. */
function isTypePosition(before: Token | undefined, after: Token | undefined): boolean {
	const named = before !== undefined && (before.kind === 'word' || before.kind === 'quoted');
	const ends = after === undefined || after.kind === 'punct' || ['NOT', 'OPTIONS', 'DEFAULT'].includes(upper(after));
	return named && ends;
}

/**
 * Guesses the dialect from what only one of them writes. Every such marker
 * counts once per occurrence and the dialect with the most wins, so a stray
 * marker (a column named like a type, one cast in a default) does not outvote
 * what the whole script is written in. Returns the dialect with the number of
 * markers that speak for it.
 */
function detectFromTokens(tokens: Token[]): { flavor: SqlFlavor; hits: number } {
	const hits = { bigquery: 0, sqlserver: 0, mysql: 0, postgres: 0 };
	let backticks = false;
	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i];
		const next: Token | undefined = tokens[i + 1];
		if (token.kind === 'quoted') {
			if (token.text[0] === '`') {
				backticks = true;
				// A path in one pair of backticks: `project.dataset.table`.
				if (token.text.includes('.')) {
					hits.bigquery++;
				}
			}
		} else if (token.kind === 'string') {
			if (token.text[0] === '$') {
				hits.postgres++;
			}
		} else if (token.kind === 'punct') {
			if (token.text === '::') {
				hits.postgres++;
			} else if (token.text === '[' && next !== undefined && next.kind === 'word' && isPunct(tokens[i + 2], ']')) {
				hits.sqlserver++;
			}
		} else if (token.kind === 'word') {
			switch (token.text.toUpperCase()) {
				case 'INT64':
				case 'FLOAT64':
				case 'BIGNUMERIC':
					hits.bigquery++;
					break;
				case 'STRUCT':
				case 'ARRAY':
					if (isPunct(next, '<')) {
						hits.bigquery++;
					}
					break;
				case 'OPTIONS':
					if (isPunct(next, '(')) {
						hits.bigquery++;
					}
					break;
				case 'NOT':
					if (upper(next) === 'ENFORCED') {
						hits.bigquery++;
					}
					break;
				case 'STRING':
					if (isTypePosition(tokens[i - 1], next)) {
						hits.bigquery++;
					}
					break;
				case 'NVARCHAR':
				case 'UNIQUEIDENTIFIER':
				case 'DATETIME2':
				case 'SP_ADDEXTENDEDPROPERTY':
					hits.sqlserver++;
					break;
				case 'IDENTITY':
					if (isPunct(next, '(')) {
						hits.sqlserver++;
					}
					break;
				case 'GO':
					if (goLineEnd(tokens, i) > i) {
						hits.sqlserver++;
					}
					break;
				case 'AUTO_INCREMENT':
				case 'UNSIGNED':
					hits.mysql++;
					break;
				case 'ENGINE':
					if (isPunct(next, '=')) {
						hits.mysql++;
					}
					break;
				case 'SERIAL':
				case 'BIGSERIAL':
				case 'SMALLSERIAL':
				case 'TIMESTAMPTZ':
				case 'JSONB':
				case 'BYTEA':
					hits.postgres++;
					break;
				case 'CHARACTER':
					if (upper(next) === 'VARYING') {
						hits.postgres++;
					}
					break;
			}
		}
	}
	let best: SqlFlavor = 'ansi';
	let most = 0;
	for (const flavor of ['bigquery', 'sqlserver', 'mysql', 'postgres'] as const) {
		if (hits[flavor] > most) {
			best = flavor;
			most = hits[flavor];
		}
	}
	// Backticks alone are written by MySQL and BigQuery alike; without any
	// other sign MySQL is by far the likelier source.
	return { flavor: most === 0 && backticks ? 'mysql' : best, hits: most };
}

/** A script as read for detecting its dialect: the dialect, and the tokens with the rules that gave them. */
interface Detection {
	flavor: SqlFlavor;
	tokens: Token[];
	options: TokenizerOptions;
}

/**
 * Reads a script whose dialect is unknown and guesses it.
 *
 * The guess needs tokens and the tokens need the dialect: whether a backslash
 * shields a quote decides where a string ends, and a wrong reading turns
 * everything behind the first such string inside out — markers included. So a
 * script that has a backslash in front of a quote is read both ways. The
 * reading with escapes wins if under it the script is of a dialect that has
 * them and more speaks for that dialect than for the one of the standard
 * reading: the right reading shows every marker, the wrong one hides some.
 */
function detect(text: string): Detection {
	const options = tokenizerOptions('ansi');
	const tokens = tokenize(text, options);
	const standard = detectFromTokens(tokens);
	if (!tokenizerOptions(standard.flavor).backslashEscapes && /\\['"]/.test(text)) {
		const escaping = { ...options, backslashEscapes: true };
		const escaped = tokenize(text, escaping);
		const second = detectFromTokens(escaped);
		if (tokenizerOptions(second.flavor).backslashEscapes && second.hits > standard.hits) {
			return { flavor: second.flavor, tokens: escaped, options: escaping };
		}
	}
	return { flavor: standard.flavor, tokens, options };
}

/** Guesses the dialect from marker tokens; 'ansi' when nothing speaks for one. */
export function detectFlavor(text: string): SqlFlavor {
	return detect(text).flavor;
}

function findColumn(table: ParsedTable, name: string): ParsedColumn | undefined {
	return table.columns.find((column) => sameName(column.name, name));
}

/** The names of a constraint's columns in the spelling of the table's own columns, where it has them. */
function ownSpelling(table: ParsedTable, names: string[]): string[] {
	return names.map((name) => findColumn(table, name)?.name ?? name);
}

function sameNames(a: string[], b: string[]): boolean {
	return a.length === b.length && a.every((name, index) => sameName(name, b[index]));
}

/** Notes a UNIQUE constraint — once, even if a constraint and an index both state it. */
function addUnique(table: ParsedTable, columns: string[]): void {
	if (!table.uniques.some((unique) => sameNames(unique, columns))) {
		table.uniques.push(columns);
	}
}

/** Notes a foreign key — once, even if the column and a table constraint both state it. */
function addForeignKey(table: ParsedTable, key: ParsedForeignKey): void {
	const known = table.foreignKeys.some(
		(other) => sameNames(other.columns, key.columns) && sameNames(other.table, key.table) && sameNames(other.referencedColumns, key.referencedColumns),
	);
	if (!known) {
		table.foreignKeys.push(key);
	}
}

/** Sets or — with an empty text, as `COMMENT ON … IS NULL` asks — removes a description. */
function setComment(target: { comment?: string }, text: string): void {
	if (text === '') {
		delete target.comment;
	} else {
		target.comment = text;
	}
}

/** Applies a constraint to its table and to the columns it names. */
function applyConstraint(table: ParsedTable, constraint: TableConstraint): void {
	switch (constraint.kind) {
		case 'primaryKey':
			for (const name of ownSpelling(table, constraint.columns)) {
				const column = findColumn(table, name);
				if (column) {
					column.primaryKey = true;
				}
				if (!table.primaryKey.some((key) => sameName(key, name))) {
					table.primaryKey.push(name);
				}
			}
			break;
		case 'unique': {
			const columns = ownSpelling(table, constraint.columns);
			addUnique(table, columns);
			// Of several columns only the combination is unique, none of them alone.
			const column = columns.length === 1 ? findColumn(table, columns[0]) : undefined;
			if (column) {
				column.unique = true;
			}
			break;
		}
		case 'foreignKey': {
			const key = { ...constraint.key, columns: ownSpelling(table, constraint.key.columns) };
			addForeignKey(table, key);
			const column = key.columns.length === 1 ? findColumn(table, key.columns[0]) : undefined;
			if (column) {
				const target = key.referencedColumns[0];
				column.references = target === undefined ? { table: key.table } : { table: key.table, column: target };
			}
			break;
		}
		case 'default': {
			const column = findColumn(table, constraint.column);
			if (column) {
				column.defaultText = constraint.text;
			}
			break;
		}
	}
}

/**
 * `true` if what follows KEY or INDEX (from `offset` on) is an index: an
 * optional name and a bracket of columns. In PostgreSQL and SQLite `key` and
 * `index` are ordinary column names (`key text PRIMARY KEY`), so the keyword
 * alone does not decide — a column has a type there, whose bracket (if it has
 * one) holds a number or a string, never a column name.
 */
function looksLikeIndex(r: Reader, offset: number): boolean {
	const probe = r.sub(r.pos + offset, r.end);
	if (!probe.isPunct('(') && !INDEX_OPTIONS.has(probe.word())) {
		probe.identifier();
	}
	while (INDEX_OPTIONS.has(probe.word())) {
		probe.pos++;
	}
	const first = probe.peek(1);
	return probe.isPunct('(') && first !== undefined && first.kind !== 'number' && first.kind !== 'string' && upper(first) !== 'MAX';
}

/**
 * `true` if an element of a column list is a table-level one rather than a
 * column. Only an unquoted keyword makes it one — a quoted name is always a
 * column, whatever it says.
 */
function startsTableElement(r: Reader): boolean {
	switch (r.word()) {
		case 'CONSTRAINT':
		case 'UNIQUE':
		case 'CHECK':
		case 'LIKE':
			return true;
		case 'PRIMARY':
		case 'FOREIGN':
			return r.word(1) === 'KEY';
		case 'EXCLUDE':
			return r.word(1) === 'USING' || r.isPunct('(', 1);
		case 'PERIOD':
			return r.word(1) === 'FOR';
		case 'KEY':
		case 'INDEX':
			return looksLikeIndex(r, 1);
		case 'FULLTEXT':
		case 'SPATIAL':
			return looksLikeIndex(r, r.word(1) === 'KEY' || r.word(1) === 'INDEX' ? 2 : 1);
		default:
			return false;
	}
}

/** `true` if the reader holds the given unquoted word anywhere from its position on. */
function hasWord(r: Reader, word: string): boolean {
	for (let offset = 0; r.peek(offset) !== undefined; offset++) {
		if (r.word(offset) === word) {
			return true;
		}
	}
	return false;
}

/** Reads one script whose tokens and dialect are settled. */
class DdlParser {
	private readonly script: Script;
	private readonly tables: ParsedTable[] = [];
	/** The tables by their last name part in lower case — a dump of thousands of tables names each of them in several later statements. */
	private readonly tablesByName = new Map<string, ParsedTable[]>();
	private readonly warnings: DdlWarning[] = [];
	/** Kind and detail of every warning noted, to note each only once. */
	private readonly warned = new Set<string>();
	/**
	 * What completes a table from outside its CREATE TABLE. Applied once every
	 * table is read, so that a script need not state them in order.
	 */
	private readonly deferred: (() => void)[] = [];
	private skipped = 0;
	private readonly skippedKeywords: string[] = [];

	constructor(script: Script) {
		this.script = script;
	}

	parse(): ParsedScript {
		for (const [start, end] of splitStatements(this.script.tokens)) {
			if (!this.statement(new Reader(this.script, start, end))) {
				this.skip(start, end);
			}
		}
		for (const apply of this.deferred) {
			apply();
		}
		if (this.skipped > 0) {
			this.warnings.push({ kind: 'skipped-statements', detail: this.skippedKeywords.join(', '), count: this.skipped });
		}
		return { flavor: this.script.flavor, tables: this.tables, warnings: this.warnings };
	}

	/** Reads one statement; `false` if there was nothing in it to import. */
	private statement(r: Reader): boolean {
		switch (r.word()) {
			case 'CREATE':
				r.pos++;
				r.take('OR', 'REPLACE');
				if (r.word() === 'UNIQUE') {
					return this.uniqueIndex(r);
				}
				while (TABLE_MODIFIERS.has(r.word())) {
					r.pos++;
				}
				// BigQuery's CREATE TABLE FUNCTION defines a function, not a table.
				return r.take('TABLE') && !(r.word() === 'FUNCTION' && !r.isPunct('(', 1)) && this.createTable(r);
			case 'ALTER':
				return r.take('ALTER', 'TABLE') && this.alterTable(r);
			case 'COMMENT':
				return r.take('COMMENT', 'ON') && this.commentOn(r);
			case 'EXEC':
			case 'EXECUTE':
				r.pos++;
				return this.extendedProperty(r);
			default:
				return false;
		}
	}

	private skip(start: number, end: number): void {
		this.skipped++;
		const keyword = statementKeyword(this.script.tokens, start, end);
		const known = this.skippedKeywords.length;
		if (keyword !== '' && known <= MAX_SKIPPED_KEYWORDS && !this.skippedKeywords.includes(keyword)) {
			this.skippedKeywords.push(known === MAX_SKIPPED_KEYWORDS ? '…' : keyword);
		}
	}

	/** Notes a warning — once, however often a script gives the same reason for it. */
	private warn(kind: DdlWarning['kind'], detail: string): void {
		const key = `${kind} ${detail}`;
		if (!this.warned.has(key)) {
			this.warned.add(key);
			this.warnings.push({ kind, detail });
		}
	}

	/**
	 * Finds the table a later statement names: case-insensitively, by as many
	 * name parts as both sides give (`Orders` finds `dbo.Orders` and the other
	 * way round, `sales.orders` does not find `shop.orders`). Of several such
	 * tables the one with exactly these parts wins; without one the name is
	 * ambiguous and finds nothing.
	 */
	private findTable(name: string[]): ParsedTable | undefined {
		const sameTable = this.tablesByName.get(name[name.length - 1].toLowerCase()) ?? [];
		const candidates = sameTable.filter((table) => {
			const shared = Math.min(table.nameParts.length, name.length);
			return sameNames(table.nameParts.slice(-shared), name.slice(-shared));
		});
		if (candidates.length <= 1) {
			return candidates[0];
		}
		// A script that creates the same table twice means the later one.
		return candidates.filter((table) => table.nameParts.length === name.length).pop();
	}

	private defer(name: string[], apply: (table: ParsedTable) => void): void {
		this.deferred.push(() => {
			const table = this.findTable(name);
			if (table) {
				apply(table);
			} else {
				this.warn('unknown-table', name.join('.'));
			}
		});
	}

	/** Reads a string where one is expected — in BigQuery and MySQL that includes the double-quoted form. */
	private stringValue(r: Reader): string | undefined {
		const token = r.peek();
		if (token === undefined || (token.kind !== 'string' && !(token.kind === 'quoted' && token.text[0] === '"'))) {
			return undefined;
		}
		r.pos++;
		return decodeSqlString(token.text, this.script.flavor);
	}

	/** Reads BigQuery's `OPTIONS(…)` — the reader stands on OPTIONS, the bracket follows — and returns its description, if it has one. */
	private optionsDescription(r: Reader): string | undefined {
		r.pos++;
		const close = r.closeOf(r.pos);
		const inner = r.sub(r.pos + 1, close);
		r.pos = close + 1;
		for (const [from, to] of inner.split()) {
			const option = inner.sub(from, to);
			if (option.word() === 'DESCRIPTION' && option.isPunct('=', 1)) {
				option.pos += 2;
				return this.stringValue(option);
			}
		}
		return undefined;
	}

	/**
	 * Reads an expression that has no terminator of its own (a DEFAULT) and
	 * returns it as written. Its first token belongs to it whatever it is —
	 * `DEFAULT NULL` — after that it ends at the next word that begins another
	 * attribute.
	 */
	private expressionText(r: Reader): string {
		const from = r.pos;
		r.skip();
		while (!r.done() && !DEFAULT_STOPS.has(r.word())) {
			r.skip();
		}
		return r.sourceText(from, r.pos);
	}

	/**
	 * Reads the names in a bracket of columns (the reader stands on the bracket).
	 * `plain` is `false` if an entry is an expression rather than a column, as
	 * an index allows: `(lower(email))`.
	 */
	private columnList(r: Reader): { names: string[]; plain: boolean } {
		const close = r.closeOf(r.pos);
		const inner = r.sub(r.pos + 1, close);
		r.pos = close + 1;
		const names: string[] = [];
		let plain = true;
		for (const [from, to] of inner.split()) {
			const item = inner.sub(from, to);
			const name = item.identifier();
			// A bracket behind the name is MySQL's prefix length if it holds a
			// number (`name(10)`), a function call otherwise.
			if (name === undefined || (item.isPunct('(') && item.peek(1)?.kind !== 'number')) {
				plain = false;
			} else {
				names.push(name);
			}
		}
		return { names, plain };
	}

	/** Reads the columns of a key: whatever stands in front of the bracket (a name, CLUSTERED, USING BTREE) is stepped over. */
	private keyColumns(r: Reader): string[] {
		while (!r.done() && !r.isPunct('(')) {
			if (r.identifier() === undefined) {
				r.pos++;
			}
		}
		return r.done() ? [] : this.columnList(r).names;
	}

	/** Reads a constraint that stands on its own; `undefined` for those that say nothing about the data's shape (CHECK, an index). */
	private constraint(r: Reader): TableConstraint | undefined {
		if (r.take('CONSTRAINT') && !CONSTRAINT_KINDS.has(r.word())) {
			r.identifier();
		}
		if (r.take('PRIMARY', 'KEY')) {
			const columns = this.keyColumns(r);
			return columns.length > 0 ? { kind: 'primaryKey', columns } : undefined;
		}
		if (r.take('UNIQUE')) {
			const columns = this.keyColumns(r);
			return columns.length > 0 ? { kind: 'unique', columns } : undefined;
		}
		if (r.take('FOREIGN', 'KEY')) {
			const columns = this.keyColumns(r);
			if (!r.take('REFERENCES')) {
				return undefined;
			}
			const table = r.qualifiedName();
			const referencedColumns = r.isPunct('(') ? this.columnList(r).names : [];
			return columns.length > 0 && table.length > 0 ? { kind: 'foreignKey', key: { columns, table, referencedColumns } } : undefined;
		}
		// SQL Server states defaults as constraints of the table: DEFAULT (0) FOR [Amount].
		if (r.take('DEFAULT')) {
			const text = this.expressionText(r);
			const column = r.take('FOR') ? r.identifier() : undefined;
			return column !== undefined && text !== '' ? { kind: 'default', column, text } : undefined;
		}
		return undefined;
	}

	/** Reads one attribute of a column definition, or steps over a token it does not know. */
	private columnAttribute(r: Reader, column: ParsedColumn, table: ParsedTable): void {
		switch (r.word()) {
			case 'NOT':
				r.pos++;
				if (r.take('NULL')) {
					column.notNull = true;
				} else {
					// NOT ENFORCED, NOT DEFERRABLE, NOT VALID: nothing about the column.
					r.pos++;
				}
				break;
			case 'NULL':
				r.pos++;
				column.notNull = false;
				break;
			case 'PRIMARY':
				r.pos++;
				if (r.take('KEY')) {
					column.primaryKey = true;
				}
				break;
			case 'UNIQUE':
				r.pos++;
				r.take('KEY');
				column.unique = true;
				addUnique(table, [column.name]);
				break;
			case 'REFERENCES': {
				r.pos++;
				const target = r.qualifiedName();
				const referencedColumns = r.isPunct('(') ? this.columnList(r).names : [];
				if (target.length > 0) {
					column.references = referencedColumns.length > 0 ? { table: target, column: referencedColumns[0] } : { table: target };
					addForeignKey(table, { columns: [column.name], table: target, referencedColumns });
				}
				break;
			}
			case 'ON':
				// ON DELETE SET NULL must not be read as the attribute NULL, nor
				// MySQL's ON UPDATE CURRENT_TIMESTAMP as anything at all.
				r.pos++;
				if (r.word() === 'DELETE' || r.word() === 'UPDATE') {
					r.pos += r.word(1) === 'SET' || r.word(1) === 'NO' ? 3 : 2;
					if (r.isPunct('(')) {
						r.skip();
					}
				}
				break;
			case 'CONSTRAINT':
				r.pos++;
				if (!CONSTRAINT_KINDS.has(r.word())) {
					r.identifier();
				}
				break;
			case 'DEFAULT': {
				r.pos++;
				const text = this.expressionText(r);
				if (text !== '') {
					column.defaultText = text;
				}
				// A sequence behind the column is what SERIAL stands for; pg_dump writes it out.
				if (/^(?:[\w"]+\.)?nextval\s*\(/i.test(text)) {
					column.identity = true;
				}
				break;
			}
			case 'GENERATED':
				// GENERATED ALWAYS AS IDENTITY, but also AS (expression) and AS ROW START.
				r.pos++;
				while (GENERATED_FILLERS.has(r.word())) {
					r.pos++;
				}
				if (r.take('AS')) {
					if (r.take('IDENTITY')) {
						column.identity = true;
					}
					if (r.isPunct('(')) {
						r.skip();
					}
				}
				break;
			case 'IDENTITY':
				r.pos++;
				column.identity = true;
				if (r.isPunct('(')) {
					r.skip();
				}
				break;
			case 'AUTO_INCREMENT':
			case 'AUTOINCREMENT':
				r.pos++;
				column.identity = true;
				break;
			case 'COMMENT': {
				r.pos++;
				const text = this.stringValue(r);
				if (text !== undefined) {
					setComment(column, text);
				}
				break;
			}
			case 'OPTIONS':
				if (r.isPunct('(', 1)) {
					const text = this.optionsDescription(r);
					if (text !== undefined) {
						setComment(column, text);
					}
				} else {
					r.pos++;
				}
				break;
			default:
				// CHECK (…), AS (…), COLLATE x, CHARACTER SET x, SPARSE, … —
				// one token at a time, a bracket as a whole.
				r.skip();
		}
	}

	/** Reads a column definition: name, type, attributes in any order. `undefined` if it does not begin with a name. */
	private column(r: Reader, table: ParsedTable): ParsedColumn | undefined {
		const name = r.identifier();
		if (name === undefined) {
			return undefined;
		}
		const type = (COLUMN_KEYWORDS.has(r.word()) ? undefined : parseTypeNode(r)?.type) ?? emptyType();
		const column: ParsedColumn = { name, type, notNull: false, primaryKey: false, unique: false, identity: SERIAL_TYPES.has(type.name) };
		if ((type.name === 'ENUM' || type.name === 'SET') && type.args.length > 0) {
			column.enumValues = type.args.map((arg) => decodeSqlString(arg, this.script.flavor));
		}
		while (!r.done()) {
			this.columnAttribute(r, column, table);
		}
		return column;
	}

	/**
	 * Reads what follows the column list for the table's description — MySQL's
	 * COMMENT='…' and BigQuery's OPTIONS(description="…"); everything else
	 * (ENGINE=…, PARTITION BY, WITH (…), ON [PRIMARY]) is stepped over. Returns
	 * `true` if a query follows that fills the table.
	 */
	private tableTail(r: Reader, table: ParsedTable): boolean {
		while (!r.done()) {
			const word = r.word();
			if (word === 'AS' && (r.word(1) === 'SELECT' || r.word(1) === 'WITH' || r.isPunct('(', 1))) {
				return true;
			}
			if (word === 'OPTIONS' && r.isPunct('(', 1)) {
				const text = this.optionsDescription(r);
				if (text !== undefined) {
					setComment(table, text);
				}
			} else if (word === 'COMMENT') {
				r.pos++;
				r.takePunct('=');
				const text = this.stringValue(r);
				if (text !== undefined) {
					setComment(table, text);
				}
			} else {
				r.skip();
			}
		}
		return false;
	}

	/** `true` if a CREATE TABLE without a column list takes its columns from elsewhere: a query, or another table. */
	private derivesColumns(r: Reader): boolean {
		while (!r.done()) {
			const word = r.word();
			if (['AS', 'SELECT', 'LIKE', 'CLONE', 'COPY', 'OF'].includes(word)) {
				return true;
			}
			r.skip();
		}
		return false;
	}

	/** Reads CREATE TABLE from the table name on. */
	private createTable(r: Reader): boolean {
		r.take('IF', 'NOT', 'EXISTS');
		const nameParts = r.qualifiedName();
		if (nameParts.length === 0) {
			return false;
		}
		const label = nameParts.join('.');
		if (!r.isPunct('(')) {
			this.warn(this.derivesColumns(r) ? 'table-from-query' : 'no-columns', label);
			return true;
		}
		const close = r.closeOf(r.pos);
		const body = r.sub(r.pos + 1, close);
		const table: ParsedTable = { nameParts, columns: [], primaryKey: [], uniques: [], foreignKeys: [] };
		const constraints: TableConstraint[] = [];
		// `CREATE TABLE t (SELECT …)` and `(LIKE other)` hold no columns of their own.
		let derived = body.word() === 'SELECT' || body.word() === 'WITH';
		for (const [from, to] of derived ? [] : body.split()) {
			const element = body.sub(from, to);
			if (element.done()) {
				continue;
			}
			if (!startsTableElement(element)) {
				const column = this.column(element, table);
				if (column) {
					table.columns.push(column);
				} else {
					this.warn('unparsed-column', label);
				}
			} else if (element.word() === 'LIKE') {
				derived = true;
			} else {
				const constraint = this.constraint(element);
				if (constraint) {
					constraints.push(constraint);
				}
			}
		}
		// Constraints may name columns that are defined behind them.
		table.primaryKey = table.columns.filter((column) => column.primaryKey).map((column) => column.name);
		for (const constraint of constraints) {
			applyConstraint(table, constraint);
		}
		// With a query behind it, a list of mere names (`CREATE TABLE t (a, b) AS
		// SELECT …`) only renames the query's columns — their types are unknown.
		const filled = this.tableTail(r.sub(close + 1, r.end), table) && table.columns.every((column) => column.type.name === '');
		if (table.columns.length === 0 || filled) {
			this.warn(derived || filled ? 'table-from-query' : 'no-columns', label);
		} else {
			const key = nameParts[nameParts.length - 1].toLowerCase();
			const namesakes = this.tablesByName.get(key);
			this.tables.push(table);
			if (namesakes) {
				namesakes.push(table);
			} else {
				this.tablesByName.set(key, [table]);
			}
		}
		return true;
	}

	/**
	 * Reads ALTER TABLE from the table name on. Of its actions only those of a
	 * finished schema are applied — the constraints and defaults a dump adds
	 * behind its tables, and the forms in which pg_dump and phpMyAdmin state
	 * an identity column. A migration (ADD COLUMN, DROP, RENAME) is not replayed.
	 */
	private alterTable(r: Reader): boolean {
		r.take('IF', 'EXISTS');
		r.take('ONLY');
		const name = r.qualifiedName();
		if (name.length === 0) {
			return false;
		}
		// SQL Server Management Studio writes WITH CHECK ADD CONSTRAINT ….
		if (r.word() === 'WITH' && (r.word(1) === 'CHECK' || r.word(1) === 'NOCHECK')) {
			r.pos += 2;
		}
		let adding = false;
		let applied = false;
		for (const [from, to] of r.split()) {
			const action = r.sub(from, to);
			if (action.take('ADD')) {
				adding = true;
			} else if (!adding || !CONSTRAINT_STARTS.has(action.word())) {
				adding = false;
			}
			if (adding) {
				const constraint = this.constraint(action);
				if (constraint) {
					this.defer(name, (table) => applyConstraint(table, constraint));
					applied = true;
				}
			} else if (action.take('ALTER')) {
				action.take('COLUMN');
				const column = action.identifier();
				// pg_dump: ALTER COLUMN id SET DEFAULT nextval(…), or ADD GENERATED … AS IDENTITY.
				const identity = (action.take('SET', 'DEFAULT') && hasWord(action, 'NEXTVAL')) || (action.take('ADD', 'GENERATED') && hasWord(action, 'IDENTITY'));
				if (column !== undefined && identity) {
					this.defer(name, (table) => {
						const target = findColumn(table, column);
						if (target) {
							target.identity = true;
						}
					});
					applied = true;
				}
			} else if (action.take('MODIFY')) {
				// phpMyAdmin: MODIFY `id` int NOT NULL AUTO_INCREMENT, behind the table.
				action.take('COLUMN');
				const scratch: ParsedTable = { nameParts: name, columns: [], primaryKey: [], uniques: [], foreignKeys: [] };
				const definition = this.column(action, scratch);
				if (definition) {
					this.defer(name, (table) => this.redefine(table, definition));
					applied = true;
				}
			}
		}
		return applied;
	}

	/** Applies a column definition that restates an existing column (ALTER TABLE … MODIFY). */
	private redefine(table: ParsedTable, definition: ParsedColumn): void {
		const column = findColumn(table, definition.name);
		if (!column) {
			return;
		}
		// Oracle's MODIFY may leave the type out; MySQL's states the whole column again.
		if (definition.type.name !== '') {
			column.type = definition.type;
			column.notNull = definition.notNull;
			if (definition.enumValues) {
				column.enumValues = definition.enumValues;
			} else {
				delete column.enumValues;
			}
		} else if (definition.notNull) {
			column.notNull = true;
		}
		column.identity ||= definition.identity;
		if (definition.comment !== undefined) {
			column.comment = definition.comment;
		}
		if (definition.defaultText !== undefined) {
			column.defaultText = definition.defaultText;
		}
	}

	/** Reads CREATE UNIQUE INDEX — the reader stands on UNIQUE. An index on an expression is no constraint on a column. */
	private uniqueIndex(r: Reader): boolean {
		r.pos++;
		while (r.word() === 'CLUSTERED' || r.word() === 'NONCLUSTERED') {
			r.pos++;
		}
		if (!r.take('INDEX')) {
			return false;
		}
		// CONCURRENTLY, IF NOT EXISTS and the index name — which PostgreSQL may leave out.
		while (!r.done() && r.word() !== 'ON') {
			r.skip();
		}
		if (!r.take('ON')) {
			return false;
		}
		r.take('ONLY');
		const name = r.qualifiedName();
		if (r.take('USING')) {
			r.pos++;
		}
		if (name.length === 0 || !r.isPunct('(')) {
			return false;
		}
		const { names, plain } = this.columnList(r);
		if (!plain || names.length === 0) {
			return false;
		}
		this.defer(name, (table) => applyConstraint(table, { kind: 'unique', columns: names }));
		return true;
	}

	/** Reads COMMENT ON TABLE|COLUMN … IS '…' from behind ON. */
	private commentOn(r: Reader): boolean {
		const target = r.word();
		if (target !== 'TABLE' && target !== 'COLUMN') {
			return false;
		}
		r.pos++;
		const name = r.qualifiedName();
		if (!r.take('IS')) {
			return false;
		}
		const text = r.word() === 'NULL' ? '' : this.stringValue(r);
		const column = target === 'COLUMN' ? name.pop() : undefined;
		if (text === undefined || name.length === 0) {
			return false;
		}
		this.defer(name, (table) => {
			const subject = column === undefined ? table : findColumn(table, column);
			if (subject) {
				setComment(subject, text);
			}
		});
		return true;
	}

	/**
	 * Reads EXEC sp_addextendedproperty from the procedure name on — the way
	 * SQL Server stores descriptions (the property 'MS_Description'). Best
	 * effort: the arguments are read by name or by position, as literals.
	 */
	private extendedProperty(r: Reader): boolean {
		const procedure = r.qualifiedName().pop()?.toLowerCase() ?? '';
		if (!EXTENDED_PROPERTY_PROCEDURES.has(procedure)) {
			return false;
		}
		const args = new Map<string, string>();
		r.split().forEach(([from, to], index) => {
			const arg = r.sub(from, to);
			let key: string | undefined = EXTENDED_PROPERTY_PARAMETERS[index];
			const first = arg.peek();
			if (first !== undefined && first.kind === 'word' && first.text.startsWith('@') && arg.isPunct('=', 1)) {
				key = first.text.slice(1).toLowerCase();
				arg.pos += 2;
			}
			const value = this.stringValue(arg) ?? (arg.word() === 'NULL' ? undefined : arg.identifier());
			if (key !== undefined && value !== undefined) {
				args.set(key, value);
			}
		});
		const text = args.get('value');
		const tableName = args.get('level1name');
		const level2 = args.get('level2type')?.toUpperCase();
		const column = args.get('level2name');
		if (
			args.get('name')?.toLowerCase() !== 'ms_description' ||
			args.get('level1type')?.toUpperCase() !== 'TABLE' ||
			text === undefined ||
			tableName === undefined ||
			(level2 !== undefined && (level2 !== 'COLUMN' || column === undefined))
		) {
			return false;
		}
		const schema = args.get('level0name');
		this.defer(schema === undefined ? [tableName] : [schema, tableName], (table) => {
			const subject = column === undefined ? table : findColumn(table, column);
			if (subject) {
				setComment(subject, text);
			}
		});
		return true;
	}
}

/** Parses a script. Never throws on malformed input: what cannot be read is skipped and reported in `warnings`. */
export function parseDdl(text: string, flavor?: SqlFlavor): ParsedScript {
	if (text.length > MAX_DDL_LENGTH) {
		return { flavor: flavor ?? 'ansi', tables: [], warnings: [{ kind: 'too-large', detail: `${MAX_DDL_LENGTH / (1024 * 1024)} MB` }] };
	}
	if (flavor !== undefined) {
		return new DdlParser({ source: text, tokens: tokenize(text, tokenizerOptions(flavor)), flavor }).parse();
	}
	const detected = detect(text);
	// The dialect decides where a string or a comment ends — a script whose
	// dialect was only just detected is read again by its own rules.
	const options = tokenizerOptions(detected.flavor);
	const tokens = readsDifferently(text, detected.options, options) ? tokenize(text, options) : detected.tokens;
	return new DdlParser({ source: text, tokens, flavor: detected.flavor }).parse();
}
