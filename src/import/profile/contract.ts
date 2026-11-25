/**
 * What python/profile_data.py is asked and what it answers: the request the
 * extension host writes and the result it reads — the TypeScript side of the
 * contract documented at the top of that script.
 *
 * The result is read defensively (see readProfileResult): it crosses a process
 * boundary as JSON, and a field of the wrong shape should cost that one field,
 * not the import.
 *
 * Free of any vscode dependency.
 */

/** One file to profile; everything but the path is detected when left out. */
export interface ProfileFileRequest {
	path: string;
	format?: 'csv' | 'xlsx' | 'json' | 'parquet' | null;
	sheet?: string | null;
	delimiter?: string | null;
	encoding?: string | null;
	has_header?: boolean | null;
}

export interface ProfileRequest {
	version: 1;
	files: ProfileFileRequest[];
	/** Rows read of a file too large to be read as a whole. */
	sample_rows: number;
	/** Distinct values up to which a column may be reported as a list of categories. */
	max_categories: number;
	/** Occurrences below which a value is not listed but counted as "other". */
	min_category_count: number;
}

/** The request the import sends: the script's own defaults, stated. */
export function profileRequest(paths: string[]): ProfileRequest {
	return {
		version: 1,
		files: paths.map((path) => ({ path })),
		sample_rows: 100_000,
		max_categories: 50,
		min_category_count: 5,
	};
}

export type ProfilePattern =
	| { kind: 'sequence'; prefix: string; width: number; start: number; step: number }
	| { kind: 'uuid' }
	| { kind: 'email' }
	| { kind: 'constant' };

export interface ProfileColumn {
	name: string;
	inferred_type: string;
	count: number;
	null_ratio: number;
	distinct_count: number;
	distinct_capped: boolean;
	unique: boolean;
	/** A number for numeric types, ISO text for dates and times; never set for text. */
	min: number | string | null;
	max: number | string | null;
	mean: number | null;
	stddev: number | null;
	decimals: number | null;
	min_length: number | null;
	max_length: number | null;
	date_format: string | null;
	distribution_hint: 'uniform' | 'normal' | 'other' | null;
	pattern: ProfilePattern | null;
	categories: { values: { value: string; count: number }[]; other_count: number } | null;
}

export interface ProfileFile {
	path: string;
	format: string;
	encoding: string | null;
	delimiter: string | null;
	has_header: boolean | null;
	sheet: string | null;
	sheets: string[];
	row_count: number;
	row_count_exact: boolean;
	sampled_rows: number;
	error: string | null;
	columns: ProfileColumn[];
	pk_candidates: string[];
}

export interface ProfileForeignKey {
	from_file: string;
	from_column: string;
	to_file: string;
	to_column: string;
	containment: number;
	approximate: boolean;
	name_affinity: boolean;
	children_per_parent: { min: number; p5: number; p95: number; max: number } | null;
}

export interface ProfileResult {
	version: number;
	files: ProfileFile[];
	fk_candidates: ProfileForeignKey[];
	warnings: string[];
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback);
const textOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const count = (value: unknown, fallback = 0): number => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
const numberOrNull = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function readPattern(value: unknown): ProfilePattern | null {
	if (!isObject(value)) {
		return null;
	}
	switch (value.kind) {
		case 'sequence':
			return { kind: 'sequence', prefix: text(value.prefix), width: count(value.width), start: count(value.start, 1), step: count(value.step, 1) || 1 };
		case 'uuid':
		case 'email':
		case 'constant':
			return { kind: value.kind };
		default:
			return null;
	}
}

function readCategories(value: unknown): ProfileColumn['categories'] {
	if (!isObject(value)) {
		return null;
	}
	const values = list(value.values)
		.filter(isObject)
		.filter((item) => typeof item.value === 'string' || typeof item.value === 'number' || typeof item.value === 'boolean')
		.map((item) => ({ value: String(item.value), count: count(item.count) }));
	return values.length > 0 ? { values, other_count: count(value.other_count) } : null;
}

function readColumn(value: unknown): ProfileColumn | null {
	if (!isObject(value) || typeof value.name !== 'string') {
		return null;
	}
	const bound = (item: unknown) => (typeof item === 'string' ? item : numberOrNull(item));
	const hint = value.distribution_hint;
	return {
		name: value.name,
		inferred_type: text(value.inferred_type, 'string'),
		count: count(value.count),
		null_ratio: Math.min(1, Math.max(0, count(value.null_ratio))),
		distinct_count: count(value.distinct_count),
		distinct_capped: value.distinct_capped === true,
		unique: value.unique === true,
		min: bound(value.min),
		max: bound(value.max),
		mean: numberOrNull(value.mean),
		stddev: numberOrNull(value.stddev),
		decimals: numberOrNull(value.decimals),
		min_length: numberOrNull(value.min_length),
		max_length: numberOrNull(value.max_length),
		date_format: textOrNull(value.date_format),
		distribution_hint: hint === 'uniform' || hint === 'normal' || hint === 'other' ? hint : null,
		pattern: readPattern(value.pattern),
		categories: readCategories(value.categories),
	};
}

function readFile(value: unknown): ProfileFile | null {
	if (!isObject(value) || typeof value.path !== 'string') {
		return null;
	}
	return {
		path: value.path,
		format: text(value.format),
		encoding: textOrNull(value.encoding),
		delimiter: textOrNull(value.delimiter),
		has_header: typeof value.has_header === 'boolean' ? value.has_header : null,
		sheet: textOrNull(value.sheet),
		sheets: list(value.sheets).filter((item): item is string => typeof item === 'string'),
		row_count: count(value.row_count),
		row_count_exact: value.row_count_exact !== false,
		sampled_rows: count(value.sampled_rows),
		error: textOrNull(value.error),
		columns: list(value.columns)
			.map(readColumn)
			.filter((column): column is ProfileColumn => column !== null),
		pk_candidates: list(value.pk_candidates).filter((item): item is string => typeof item === 'string'),
	};
}

function readForeignKey(value: unknown): ProfileForeignKey | null {
	if (!isObject(value)) {
		return null;
	}
	const { from_file, from_column, to_file, to_column } = value;
	if (typeof from_file !== 'string' || typeof from_column !== 'string' || typeof to_file !== 'string' || typeof to_column !== 'string') {
		return null;
	}
	const children = value.children_per_parent;
	return {
		from_file,
		from_column,
		to_file,
		to_column,
		containment: Math.min(1, Math.max(0, count(value.containment))),
		approximate: value.approximate === true,
		name_affinity: value.name_affinity === true,
		children_per_parent: isObject(children)
			? { min: count(children.min), p5: count(children.p5), p95: count(children.p95), max: count(children.max) }
			: null,
	};
}

/** Reads the `result` object of the script; `null` for anything that is not one. */
export function readProfileResult(value: unknown): ProfileResult | null {
	if (!isObject(value) || !Array.isArray(value.files)) {
		return null;
	}
	return {
		version: count(value.version, 1),
		files: value.files.map(readFile).filter((file): file is ProfileFile => file !== null),
		fk_candidates: list(value.fk_candidates)
			.map(readForeignKey)
			.filter((candidate): candidate is ProfileForeignKey => candidate !== null),
		warnings: list(value.warnings).filter((item): item is string => typeof item === 'string'),
	};
}
