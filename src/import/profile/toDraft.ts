/**
 * From the profile of data files (see python/profile_data.py) to the draft of
 * an import: one table per file, its columns typed and given a generator that
 * reproduces what the profile saw — a range, a sequence, a distribution — and,
 * where a column has few distinct values, a lookup list proposed for it.
 *
 * What of the real data ends up in the draft is deliberately little:
 *
 * - Ranges are rounded outward (two significant digits, whole months), so the
 *   smallest and the largest value of a file are not written down as such.
 * - Value lists are only proposed, switched off: accepting one is the user's
 *   decision in the review, where the values are shown.
 * - Everything else is counts, shares and names.
 *
 * Free of any vscode dependency.
 */

import type { GeneratorConfig } from '../../generator/types';
import { COLUMN_TYPES, OutputConfig, createDefaultOutput } from '../../table/model';
import { DraftColumn, DraftLookup, DraftNote, DraftTable, ImportDraft, draftLabel } from '../model';
import { applyNameSuggestion, nameWords } from '../suggest';
import { ProfileColumn, ProfileFile, ProfileForeignKey, ProfileResult } from './contract';

/** Containment from which a foreign key candidate is switched on without being asked for — together with matching names. */
const FK_ACCEPT_CONTAINMENT = 0.99;

/**
 * Types whose values identify something, so that "no value twice" is a rule of
 * the data. An amount or a timestamp that happens not to repeat in a file is
 * a coincidence, and marking it unique would make a run draw again and again.
 */
const UNIQUE_TYPES = new Set(['string', 'integer', 'uuid', 'email']);

/** Last words of a column name that mark a key. */
const KEY_WORDS = new Set(['id', 'nr', 'no', 'key', 'code', 'nummer', 'number', 'schluessel', 'schlüssel']);

/** The file name of a path, whichever separator it uses. */
export function baseName(path: string): string {
	return path.split(/[\\/]/).pop() ?? path;
}

/** A number without the noise of binary fractions (0.1 + 0.2). */
function tidy(value: number): number {
	return Number(value.toPrecision(12));
}

/**
 * Rounds a bound away from the range it limits, to two significant digits —
 * and never finer than `finest` (1 for whole numbers, a decimal place else).
 */
export function roundOutward(value: number, up: boolean, finest: number): number {
	if (value === 0 || !Number.isFinite(value)) {
		return 0;
	}
	const unit = Math.max(finest, 10 ** (Math.floor(Math.log10(Math.abs(value))) - 1));
	return tidy((up ? Math.ceil(value / unit) : Math.floor(value / unit)) * unit);
}

/** A number as a parameter value: plain digits, no exponent, no trailing zeros. */
function numberText(value: number, decimals: number): string {
	return String(Number(value.toFixed(Math.min(10, Math.max(0, decimals)))));
}

const pad = (value: number) => String(value).padStart(2, '0');

/** First or last day of the month an ISO date lies in; `null` for text that is none. */
function monthBound(iso: string, last: boolean): string | null {
	const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
	if (!match) {
		return null;
	}
	const year = Number(match[1]);
	const month = Number(match[2]);
	// Day 0 of the next month is the last day of this one.
	const day = last ? new Date(Date.UTC(year, month, 0)).getUTCDate() : 1;
	return `${match[1]}-${match[2]}-${pad(day)}`;
}

/** The full hour at or before a time of day, or the last minute of the hour it lies in. */
function hourBound(time: string, last: boolean): string | null {
	const match = /^(\d{2}):(\d{2})/.exec(time);
	if (!match) {
		return null;
	}
	return `${match[1]}:${last ? '59' : '00'}`;
}

/**
 * The generator that reproduces what the profile saw in a column, with the
 * notes the review shows next to it — or nothing, where the default of the
 * type is as good as anything the profile could suggest.
 */
function generatorOf(column: ProfileColumn, type: string): { generator?: GeneratorConfig; notes: DraftNote[] } {
	const notes: DraftNote[] = [];
	const pattern = column.pattern;
	if (pattern?.kind === 'sequence') {
		// `#` and braces mean something in a sequence pattern (see sequence.ts): a
		// prefix that contains them cannot be written as one.
		if (!/[#{}]/.test(pattern.prefix)) {
			const params: Record<string, string> = { start: String(pattern.start), step: String(pattern.step) };
			if (pattern.prefix !== '' || pattern.width > 0) {
				params.pattern = `${pattern.prefix}${'#'.repeat(Math.max(1, pattern.width))}`;
			}
			return { generator: { id: 'sequence', params }, notes };
		}
	}
	if (pattern?.kind === 'constant') {
		notes.push({ code: 'constant' });
	}

	if ((type === 'integer' || type === 'float' || type === 'decimal') && typeof column.min === 'number' && typeof column.max === 'number') {
		const decimals = type === 'integer' ? 0 : Math.min(10, Math.max(0, column.decimals ?? 2));
		const finest = 10 ** -decimals;
		const min = numberText(roundOutward(column.min, false, finest), decimals);
		const max = numberText(roundOutward(column.max, true, finest), decimals);
		if (Number(min) >= Number(max)) {
			return { notes };
		}
		notes.push({ code: 'range-rounded' });
		if (column.distribution_hint === 'normal' && column.mean !== null && column.stddev !== null && column.stddev > 0) {
			return {
				generator: {
					id: 'normal',
					params: {
						mean: String(Number(column.mean.toPrecision(3))),
						stddev: String(Number(column.stddev.toPrecision(3))),
						min,
						max,
						decimals: String(decimals),
					},
				},
				notes,
			};
		}
		if (type === 'integer') {
			return { generator: { id: 'random-int', params: { min, max } }, notes };
		}
		return { generator: { id: 'random-float', params: { min, max, decimals: String(decimals) } }, notes };
	}

	if ((type === 'date' || type === 'datetime') && typeof column.min === 'string' && typeof column.max === 'string') {
		const min = monthBound(column.min, false);
		const max = monthBound(column.max, true);
		if (min && max && min < max) {
			notes.push({ code: 'range-rounded' });
			return type === 'date'
				? { generator: { id: 'date-range', params: { min, max } }, notes }
				: { generator: { id: 'datetime-range', params: { min: `${min} 00:00:00`, max: `${max} 23:59:59` } }, notes };
		}
	}
	if (type === 'time' && typeof column.min === 'string' && typeof column.max === 'string') {
		const min = hourBound(column.min, false);
		const max = hourBound(column.max, true);
		if (min && max && min < max) {
			notes.push({ code: 'range-rounded' });
			return { generator: { id: 'time-range', params: { min, max } }, notes };
		}
	}
	return { notes };
}

/** Null share in percent as a `.td` file writes it: one decimal, nothing for a share that rounds to zero. */
function nullPercentOf(ratio: number): string {
	const percent = Math.round(ratio * 1000) / 10;
	return percent > 0 ? String(percent) : '';
}

/** A name for a proposed list: the words of table and column, joined the way list names are written. */
function listName(table: string, column: string): string {
	return [...nameWords(table), ...nameWords(column)].join('_') || 'list';
}

function outputOf(file: ProfileFile): OutputConfig | undefined {
	const output = createDefaultOutput();
	switch (file.format) {
		case 'csv': {
			if (file.delimiter) {
				output.csv.delimiter = file.delimiter;
			}
			if (file.encoding) {
				output.csv.encoding = file.encoding;
			}
			output.csv.includeHeader = file.has_header !== false;
			const date = file.columns.find((column) => column.inferred_type === 'date' && column.date_format)?.date_format;
			if (date) {
				output.csv.dateFormat = date;
			}
			const datetime = file.columns.find((column) => column.inferred_type === 'datetime' && column.date_format)?.date_format;
			if (datetime) {
				output.csv.datetimeFormat = datetime;
			}
			return output;
		}
		case 'xlsx':
		case 'json':
		case 'parquet':
			output.format = file.format;
			return output;
		default:
			return undefined;
	}
}

/** Records per parent as the project writes them: the middle nine tenths of what the profile counted, never a plain 0. */
function recordsPerParent(candidate: ProfileForeignKey): string {
	const children = candidate.children_per_parent;
	if (!children) {
		return '';
	}
	const low = Math.max(0, Math.round(children.p5));
	const high = Math.max(1, Math.round(children.p95), low);
	return low === high ? String(high) : `${low}..${high}`;
}

/**
 * Builds the draft of an import from a profile.
 *
 * @param describeTable Description of a new table (already translated), from the name of the file it was profiled from.
 */
export function profileToDraft(result: ProfileResult, describeTable: (fileName: string) => string = () => ''): ImportDraft {
	const draft: ImportDraft = { source: 'profile', tables: [], lookups: [], warnings: [] };
	for (const warning of result.warnings) {
		draft.warnings.push({ code: 'profile-warning', detail: warning });
	}

	/** Position in `draft.tables` of the table of each profiled file. */
	const tableOfFile = new Map<string, number>();
	const taken = new Set<string>();
	for (const file of result.files) {
		const fileName = baseName(file.path);
		if (file.error !== null || file.columns.length === 0) {
			draft.warnings.push({ code: 'file-unreadable', detail: file.error ? `${fileName}: ${file.error}` : fileName });
			continue;
		}
		// Two files of one name (from two folders) are two tables.
		const stem = fileName.replace(/\.[^.]+$/, '') || 'table';
		let name = stem;
		for (let number = 2; taken.has(name.toLowerCase()); number++) {
			name = `${stem}_${number}`;
		}
		taken.add(name.toLowerCase());

		const tableIndex = draft.tables.length;
		const names = new Set<string>();
		const columns = file.columns.map((profiled, columnIndex): DraftColumn => {
			let type = (COLUMN_TYPES as readonly string[]).includes(profiled.inferred_type) ? profiled.inferred_type : 'string';
			if (profiled.pattern?.kind === 'uuid') {
				type = 'uuid';
			} else if (profiled.pattern?.kind === 'email') {
				type = 'email';
			}
			const { generator, notes } = generatorOf(profiled, type);
			if (profiled.distinct_capped) {
				notes.push({ code: 'distinct-capped' });
			}
			const column: DraftColumn = {
				include: !names.has(profiled.name),
				name: profiled.name,
				sourceName: '',
				type,
				sourceType: '',
				pk: false,
				fk: null,
				nullable: profiled.null_ratio > 0,
				nullPercent: nullPercentOf(profiled.null_ratio),
				unique: profiled.unique && profiled.count >= 2 && UNIQUE_TYPES.has(type),
				description: '',
				generator,
				notes,
			};
			names.add(profiled.name);
			if (profiled.categories && !column.unique) {
				const lookup: DraftLookup = {
					id: `list-${tableIndex}-${columnIndex}`,
					include: false,
					name: listName(name, profiled.name),
					column: profiled.name,
					rows: profiled.categories.values.map((item) => ({ value: item.value, count: item.count, include: true })),
					otherCount: profiled.categories.other_count,
					table: tableIndex,
					columnIndex,
				};
				draft.lookups.push(lookup);
				column.lookupId = lookup.id;
			}
			return applyNameSuggestion(column);
		});

		// The best key candidate becomes the primary key if its name says "key";
		// one that is merely unique stays just that.
		const key = columns.find((column) => column.name === file.pk_candidates[0]);
		const lastWord = key ? nameWords(key.name).pop() : undefined;
		if (key && lastWord && KEY_WORDS.has(lastWord)) {
			key.pk = true;
		}

		const notes: DraftNote[] = [];
		if (!file.row_count_exact || file.sampled_rows < file.row_count) {
			notes.push({ code: 'sampled', detail: String(file.sampled_rows) });
		}
		const table: DraftTable = {
			include: true,
			overwrite: false,
			schema: '',
			name,
			description: describeTable(fileName),
			sourceName: fileName,
			columns,
			rowCount: file.row_count,
			records: file.row_count > 0 ? String(Math.round(file.row_count)) : '',
			recordsPerParent: '',
			output: outputOf(file),
			notes,
		};
		tableOfFile.set(file.path, tableIndex);
		draft.tables.push(table);
	}

	// --- Foreign key candidates: the best one per column, best first in the profile ---
	for (const candidate of result.fk_candidates) {
		const child = draft.tables[tableOfFile.get(candidate.from_file) ?? -1];
		const parent = draft.tables[tableOfFile.get(candidate.to_file) ?? -1];
		const column = child?.columns.find((item) => item.name === candidate.from_column);
		const target = parent?.columns.find((item) => item.name === candidate.to_column);
		if (!child || !parent || !column || !target || column.fk || child === parent) {
			continue;
		}
		const enabled = candidate.containment >= FK_ACCEPT_CONTAINMENT && candidate.name_affinity;
		column.fk = { table: draftLabel(parent), column: target.name, enabled };
		column.notes.push({ code: 'fk-candidate', detail: String(Math.floor(candidate.containment * 1000) / 10) });
		if (candidate.approximate) {
			column.notes.push({ code: 'fk-approximate' });
		}
		// What others point at is a key, whatever it is called.
		if (enabled && !parent.columns.some((item) => item.pk)) {
			target.pk = true;
		}
		if (child.recordsPerParent === '') {
			child.recordsPerParent = recordsPerParent(candidate);
		}
	}
	return draft;
}
