/**
 * Tokenizer for SQL DDL scripts: cuts the text into words, quoted identifiers,
 * string literals, numbers and punctuation and drops what is no SQL — the
 * comments, and the rows of a pg_dump's COPY blocks — so that the parser (see
 * parser.ts) never meets a `;` or `)` that sits inside a string, a comment or
 * a row of data.
 *
 * It knows the lexical quirks of the five dialects the import reads (ANSI,
 * BigQuery, PostgreSQL, SQL Server, MySQL) and nothing of their grammar. Where
 * the dialects contradict each other — is `#` a comment, does a backslash
 * shield a quote — the caller decides through {@link TokenizerOptions}.
 *
 * Deliberately free of any vscode dependency (easy to test).
 */

/**
 * What a token is:
 * - `word`: an unquoted name or keyword (`CREATE`, `orders`, `@name`, `2fa`),
 * - `quoted`: an identifier in double quotes or backticks — in BigQuery and
 *   MySQL the double-quoted form is a string, which only the parser can tell
 *   from where it stands,
 * - `string`: a string literal in any of its forms, including its prefix,
 * - `number`: a numeric literal,
 * - `punct`: a single character of punctuation, or `::`.
 */
export type TokenKind = 'word' | 'quoted' | 'string' | 'number' | 'punct';

/** One token of a script. */
export interface Token {
	kind: TokenKind;
	/** The token exactly as written, including quotes and a string prefix. */
	text: string;
	/** Offset of its first character in the script. */
	start: number;
	/** `true` for the first token on its line — what makes a `GO` line recognisable. */
	lineStart: boolean;
}

/** The lexical rules the dialects disagree on; everything off reads standard SQL. */
export interface TokenizerOptions {
	/**
	 * `#` starts a comment that runs to the end of the line (MySQL, BigQuery) —
	 * unless it continues a name. Off, it may also begin one: SQL Server's
	 * `#temp` tables.
	 */
	hashComments?: boolean;
	/**
	 * A backslash shields the character behind it inside `'…'` and `"…"` (MySQL,
	 * BigQuery). Off, `'C:\'` is a complete string, as in standard SQL.
	 */
	backslashEscapes?: boolean;
	/**
	 * `'''…'''` and `"""…"""` are BigQuery's triple-quoted strings, which may
	 * contain single quotes and line breaks. Off, `'''a'''` is the standard
	 * string with two doubled quotes.
	 */
	tripleQuotes?: boolean;
}

/** The characters of a name: letters and digits of any script, `_`, and the `$`, `@`, `#` some dialects allow. */
const WORD = /[\p{L}\p{N}\p{M}_$@#]+/uy;

/**
 * The same for the dialects in which `#` starts a comment: there it cannot
 * begin a name, but still continues one — Oracle and Db2 scripts, which are
 * read by these rules for want of a dialect of their own, have columns such
 * as `emp#`.
 */
const WORD_NOT_FROM_HASH = /[\p{L}\p{N}\p{M}_$@][\p{L}\p{N}\p{M}_$@#]*/uy;

const NUMBER = /0[xX][0-9A-Fa-f]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

/** The opening of a PostgreSQL dollar-quoted string: `$$` or `$tag$`. */
const DOLLAR_TAG = /\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$/uy;

const TRIPLE: Record<string, string> = { "'": "'''", '"': '"""' };

/** The line that ends the rows of PostgreSQL's `COPY … FROM stdin;`. */
const COPY_END = /^\\\.[ \t]*\r?$/gm;

/** `true` if the tokens so far end with `FROM stdin` — the statement whose rows follow its semicolon. */
function readsFromStdin(tokens: Token[]): boolean {
	if (tokens.length < 2) {
		return false;
	}
	const from = tokens[tokens.length - 2];
	const stdin = tokens[tokens.length - 1];
	return from.kind === 'word' && stdin.kind === 'word' && from.text.toUpperCase() === 'FROM' && stdin.text.toUpperCase() === 'STDIN';
}

/** Letters that turn the quote directly behind them into a string literal of its own kind. */
const STRING_PREFIXES = new Set(['N', 'E', 'B', 'X', 'R', 'RB', 'BR']);

/**
 * `true` if a word directly in front of a quote is a string prefix: `N'…'`,
 * `E'…'`, `B'…'`, `X'…'` and BigQuery's raw and bytes strings. Only the latter
 * exist with double quotes — anywhere else a word in front of `"` is a keyword
 * followed by a quoted name.
 */
function isStringPrefix(word: string, quote: string): boolean {
	if (word.length > 2) {
		return false;
	}
	const prefix = word.toUpperCase();
	return STRING_PREFIXES.has(prefix) && (quote === "'" || (prefix !== 'N' && prefix !== 'E' && prefix !== 'X'));
}

/**
 * Index behind the quote that closes what starts at `from` (the first character
 * after the opening quote); the end of the text if it never closes. A doubled
 * quote is part of the content.
 */
function quotedEnd(text: string, from: number, quote: string, backslash: boolean): number {
	let i = from;
	while (i < text.length) {
		const c = text[i];
		if (backslash && c === '\\') {
			i += 2;
		} else if (c !== quote) {
			i++;
		} else if (text[i + 1] === quote) {
			i += 2;
		} else {
			return i + 1;
		}
	}
	return text.length;
}

/** Index behind the three quotes that close a triple-quoted string whose content starts at `from`. */
function tripleEnd(text: string, from: number, close: string): number {
	let i = from;
	while (i < text.length) {
		if (text[i] === '\\') {
			i += 2;
		} else if (text.startsWith(close, i)) {
			return i + 3;
		} else {
			i++;
		}
	}
	return text.length;
}

/** Index behind the string literal whose opening quote is at `open`; `prefix` is the word in front of it, if any. */
function stringEnd(text: string, open: number, options: TokenizerOptions, prefix = ''): number {
	const quote = text[open];
	if (options.tripleQuotes && text.startsWith(TRIPLE[quote], open)) {
		return tripleEnd(text, open + 3, TRIPLE[quote]);
	}
	const marker = prefix.toUpperCase();
	// A raw string keeps its backslashes, but a backslash still shields the
	// quote behind it (r'\'' is one string) — for finding the end both read alike.
	const backslash = options.backslashEscapes === true || marker === 'E' || marker.includes('R');
	return quotedEnd(text, open + 1, quote, backslash);
}

/**
 * Cuts a script into tokens. Never fails: a string, a quoted name or a comment
 * that is not closed runs to the end of the text.
 */
export function tokenize(text: string, options: TokenizerOptions = {}): Token[] {
	const tokens: Token[] = [];
	const length = text.length;
	const word = options.hashComments ? WORD_NOT_FROM_HASH : WORD;
	let i = 0;
	let lineStart = true;

	const push = (kind: TokenKind, end: number): void => {
		tokens.push({ kind, text: text.slice(i, end), start: i, lineStart });
		lineStart = false;
		i = end;
	};

	while (i < length) {
		const c = text[i];
		if (c === '\n') {
			lineStart = true;
			i++;
			continue;
		}
		// Control characters and blanks, plus the two that arrive unnoticed: the
		// byte order mark of a file and the non-breaking space of a web page.
		if (c <= ' ' || c === '\u00a0' || c === '\ufeff') {
			i++;
			continue;
		}
		const next = text[i + 1];
		if ((c === '-' && next === '-') || (c === '#' && options.hashComments)) {
			const end = text.indexOf('\n', i);
			i = end < 0 ? length : end;
			continue;
		}
		if (c === '/' && next === '*') {
			const close = text.indexOf('*/', i + 2);
			const end = close < 0 ? length : close + 2;
			// Whatever follows a comment that spans lines starts its line.
			if (text.slice(i, end).includes('\n')) {
				lineStart = true;
			}
			i = end;
			continue;
		}
		if (c === "'") {
			push('string', stringEnd(text, i, options));
			continue;
		}
		if (c === '"') {
			if (options.tripleQuotes && text.startsWith(TRIPLE[c], i)) {
				push('string', tripleEnd(text, i + 3, TRIPLE[c]));
			} else {
				push('quoted', quotedEnd(text, i + 1, c, options.backslashEscapes === true));
			}
			continue;
		}
		if (c === '`') {
			push('quoted', quotedEnd(text, i + 1, c, false));
			continue;
		}
		if (c === '$') {
			DOLLAR_TAG.lastIndex = i;
			const tag = DOLLAR_TAG.exec(text)?.[0];
			const close = tag === undefined ? -1 : text.indexOf(tag, i + tag.length);
			if (tag !== undefined && close >= 0) {
				push('string', close + tag.length);
				continue;
			}
			// Without a closing tag it is no string but part of a name (`$action`, `$1`).
		}
		if (c >= '0' && c <= '9') {
			NUMBER.lastIndex = i;
			const digits = NUMBER.exec(text)?.[0] ?? c;
			// MySQL allows names that begin with digits (`2fa_enabled`): digits
			// that run into letters are a word, not a number followed by one.
			word.lastIndex = i + digits.length;
			const rest = digits.includes('.') ? null : word.exec(text);
			if (rest) {
				push('word', i + digits.length + rest[0].length);
			} else {
				push('number', i + digits.length);
			}
			continue;
		}
		word.lastIndex = i;
		const name = word.exec(text)?.[0];
		if (name !== undefined) {
			const end = i + name.length;
			const quote = text[end];
			if ((quote === "'" || quote === '"') && isStringPrefix(name, quote)) {
				push('string', stringEnd(text, end, options, name));
			} else {
				push('word', end);
			}
			continue;
		}
		// `::` stays in one piece, everything else is a single character — also
		// `>>`, which closes two type brackets in ARRAY<STRUCT<…>>.
		const copies = c === ';' && readsFromStdin(tokens);
		push('punct', c === ':' && next === ':' ? i + 2 : i + 1);
		if (copies) {
			// A pg_dump with data: what follows up to the line `\.` are rows, not
			// SQL — an apostrophe in them would open a string that never ends.
			COPY_END.lastIndex = i;
			const end = COPY_END.exec(text);
			if (end) {
				i = end.index + end[0].length;
			}
		}
	}
	return tokens;
}

/** The name a quoted identifier token stands for: quotes removed, doubled quotes resolved. */
export function unquoteIdentifier(text: string): string {
	const quote = text[0];
	const closed = text.length > 1 && text.endsWith(quote);
	return text.slice(1, closed ? -1 : undefined).split(quote + quote).join(quote);
}
