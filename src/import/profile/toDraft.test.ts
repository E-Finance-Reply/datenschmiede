import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planImport } from '../plan';
import { EMPTY_WORKSPACE, importOptions, planIssues } from '../testing';
import { ProfileColumn, ProfileFile, ProfileResult, readProfileResult } from './contract';
import { baseName, profileToDraft, roundOutward } from './toDraft';

function column(name: string, overrides: Partial<ProfileColumn> = {}): ProfileColumn {
	return {
		name,
		inferred_type: 'string',
		count: 1000,
		null_ratio: 0,
		distinct_count: 500,
		distinct_capped: false,
		unique: false,
		min: null,
		max: null,
		mean: null,
		stddev: null,
		decimals: null,
		min_length: 3,
		max_length: 12,
		date_format: null,
		distribution_hint: null,
		pattern: null,
		categories: null,
		...overrides,
	};
}

function file(path: string, columns: ProfileColumn[], overrides: Partial<ProfileFile> = {}): ProfileFile {
	return {
		path,
		format: 'csv',
		encoding: 'cp1252',
		delimiter: ';',
		has_header: true,
		sheet: null,
		sheets: [],
		row_count: 1000,
		row_count_exact: true,
		sampled_rows: 1000,
		error: null,
		columns,
		pk_candidates: [],
		...overrides,
	};
}

function result(files: ProfileFile[], overrides: Partial<ProfileResult> = {}): ProfileResult {
	return { version: 1, files, fk_candidates: [], warnings: [], ...overrides };
}

const ROUNDING: [value: number, up: boolean, finest: number, expected: number][] = [
	[1234, false, 1, 1200],
	[1234, true, 1, 1300],
	[1200, true, 1, 1200],
	[87, false, 1, 87],
	[87, true, 1, 87],
	[7, true, 1, 7],
	[0, true, 1, 0],
	[-1234, false, 1, -1300],
	[-1234, true, 1, -1200],
	[19.99, true, 0.01, 20],
	[19.99, false, 0.01, 19],
	[0.0456, true, 0.01, 0.05],
	[0.0456, false, 0.01, 0.04],
	[123456.78, true, 0.01, 130000],
];

for (const [value, up, finest, expected] of ROUNDING) {
	test(`roundOutward(${value}, ${up ? 'up' : 'down'}, ${finest}) is ${expected}`, () => {
		assert.equal(roundOutward(value, up, finest), expected);
	});
}

test('baseName takes either separator', () => {
	assert.equal(baseName('C:\\data\\kunden.csv'), 'kunden.csv');
	assert.equal(baseName('/data/kunden.csv'), 'kunden.csv');
	assert.equal(baseName('kunden.csv'), 'kunden.csv');
});

test('a file becomes a table named after it, mirroring its format', () => {
	const draft = profileToDraft(result([file('C:\\data\\kunden.csv', [column('name')])]), (name) => `aus ${name}`);
	assert.equal(draft.source, 'profile');
	const [table] = draft.tables;
	assert.deepEqual([table.name, table.sourceName, table.description, table.records], ['kunden', 'kunden.csv', 'aus kunden.csv', '1000']);
	assert.equal(table.output?.format, 'csv');
	assert.equal(table.output?.csv.delimiter, ';');
	assert.equal(table.output?.csv.encoding, 'cp1252');
});

test('the description names the file, not its folder', () => {
	const draft = profileToDraft(result([file('C:\\Users\\jemand\\Geheimprojekt\\kunden.csv', [column('name')])]), (name) => name);
	assert.ok(!JSON.stringify(draft).includes('Geheimprojekt'));
});

test('two files of one name are two tables', () => {
	const draft = profileToDraft(result([file('a/kunden.csv', [column('x')]), file('b/kunden.csv', [column('x')])]));
	assert.deepEqual(draft.tables.map((table) => table.name), ['kunden', 'kunden_2']);
});

test('a file that could not be read is a warning and no table', () => {
	const draft = profileToDraft(result([file('a/ok.csv', [column('x')]), file('a/kaputt.xlsx', [], { error: 'BadZipFile' })]));
	assert.deepEqual(draft.tables.map((table) => table.name), ['ok']);
	assert.deepEqual(draft.warnings, [{ code: 'file-unreadable', detail: 'kaputt.xlsx: BadZipFile' }]);
});

test('a sampled file says so', () => {
	const draft = profileToDraft(result([file('big.csv', [column('x')], { row_count: 5_000_000, row_count_exact: false, sampled_rows: 100_000 })]));
	assert.deepEqual(draft.tables[0].notes, [{ code: 'sampled', detail: '100000' }]);
	assert.equal(draft.tables[0].records, '5000000');
});

test('null share and uniqueness are taken over', () => {
	const draft = profileToDraft(
		result([
			file('t.csv', [
				column('a', { null_ratio: 0.1234, unique: true }),
				column('b', { null_ratio: 0.0001 }),
				column('c', { null_ratio: 1, count: 0 }),
				// One value is unique by accident.
				column('d', { unique: true, count: 1 }),
				// So is an amount that happens not to repeat.
				column('e', { unique: true, inferred_type: 'decimal' }),
			]),
		]),
	);
	assert.deepEqual(
		draft.tables[0].columns.map((item) => [item.name, item.nullPercent, item.nullable, item.unique]),
		[
			['a', '12.3', true, true],
			['b', '', true, false],
			['c', '100', true, false],
			['d', '', false, false],
			['e', '', false, false],
		],
	);
});

test('number ranges are rounded outward', () => {
	const draft = profileToDraft(
		result([
			file('t.csv', [
				column('menge', { inferred_type: 'integer', min: 3, max: 1234, distribution_hint: 'uniform' }),
				column('preis', { inferred_type: 'decimal', min: 0.99, max: 1234.56, decimals: 2 }),
				column('gewicht', { inferred_type: 'float', min: 70.2, max: 91.7, decimals: 1, mean: 80.123, stddev: 5.4321, distribution_hint: 'normal' }),
				column('immer_gleich', { inferred_type: 'integer', min: 5, max: 5 }),
			]),
		]),
	);
	const [menge, preis, gewicht, gleich] = draft.tables[0].columns;
	assert.deepEqual(menge.generator, { id: 'random-int', params: { min: '3', max: '1300' } });
	assert.deepEqual(preis.generator, { id: 'random-float', params: { min: '0.99', max: '1300', decimals: '2' } });
	assert.deepEqual(gewicht.generator, { id: 'normal', params: { mean: '80.1', stddev: '5.43', min: '70', max: '92', decimals: '1' } });
	assert.deepEqual(menge.notes, [{ code: 'range-rounded' }]);
	// A range of one value is no range.
	assert.equal(gleich.generator, undefined);
});

test('date and time ranges are widened to whole months and hours', () => {
	const draft = profileToDraft(
		result([
			file('t.csv', [
				column('bestellt', { inferred_type: 'date', min: '2024-02-17', max: '2025-02-03' }),
				column('gebucht', { inferred_type: 'datetime', min: '2024-02-17T08:15:00', max: '2024-12-30T19:01:02' }),
				column('uhrzeit', { inferred_type: 'time', min: '08:15:00', max: '17:42:10' }),
			]),
		]),
	);
	const [bestellt, gebucht, uhrzeit] = draft.tables[0].columns;
	assert.deepEqual(bestellt.generator, { id: 'date-range', params: { min: '2024-02-01', max: '2025-02-28' } });
	assert.deepEqual(gebucht.generator, { id: 'datetime-range', params: { min: '2024-02-01 00:00:00', max: '2024-12-31 23:59:59' } });
	assert.deepEqual(uhrzeit.generator, { id: 'time-range', params: { min: '08:00', max: '17:59' } });
});

test('a leap year ends February on the 29th', () => {
	const draft = profileToDraft(result([file('t.csv', [column('d', { inferred_type: 'date', min: '2024-01-05', max: '2024-02-10' })])]));
	assert.equal(draft.tables[0].columns[0].generator?.params.max, '2024-02-29');
});

test('a sequence becomes the sequence generator', () => {
	const draft = profileToDraft(
		result([
			file('t.csv', [
				column('kunden_nr', { unique: true, pattern: { kind: 'sequence', prefix: 'K-', width: 6, start: 1000, step: 1 } }),
				column('id', { inferred_type: 'integer', unique: true, min: 1, max: 1000, pattern: { kind: 'sequence', prefix: '', width: 0, start: 1, step: 1 } }),
				column('seltsam', { unique: true, pattern: { kind: 'sequence', prefix: '{x}#', width: 3, start: 1, step: 1 } }),
			]),
		]),
	);
	const [nr, id, seltsam] = draft.tables[0].columns;
	assert.deepEqual(nr.generator, { id: 'sequence', params: { start: '1000', step: '1', pattern: 'K-######' } });
	assert.deepEqual(id.generator, { id: 'sequence', params: { start: '1', step: '1' } });
	// Braces and # mean something in a pattern: such a prefix cannot be written as one.
	assert.notEqual(seltsam.generator?.id, 'sequence');
});

test('what looks like a UUID or an address gets that type', () => {
	const draft = profileToDraft(
		result([file('t.csv', [column('ref', { pattern: { kind: 'uuid' } }), column('kontakt', { pattern: { kind: 'email' } }), column('ort')])]),
	);
	assert.deepEqual(
		draft.tables[0].columns.map((item) => [item.type, item.generator?.params.provider]),
		[
			['uuid', undefined],
			['email', undefined],
			['string', 'city'],
		],
	);
});

test('few distinct values are proposed as a list, switched off', () => {
	const draft = profileToDraft(
		result([
			file('bestellungen.csv', [
				column('status', {
					distinct_count: 3,
					categories: { values: [{ value: 'offen', count: 300 }, { value: 'bezahlt', count: 690 }], other_count: 10 },
				}),
			]),
		]),
	);
	assert.deepEqual(draft.lookups, [
		{
			id: 'list-0-0',
			include: false,
			name: 'bestellungen_status',
			column: 'status',
			rows: [
				{ value: 'offen', count: 300, include: true },
				{ value: 'bezahlt', count: 690, include: true },
			],
			otherCount: 10,
			table: 0,
			columnIndex: 0,
		},
	]);
	assert.equal(draft.tables[0].columns[0].lookupId, 'list-0-0');
	// Until it is accepted, none of the values is in any planned file.
	const plan = planImport(draft, importOptions(), EMPTY_WORKSPACE);
	assert.ok(!plan.files.some((item) => item.text.includes('bezahlt')));
});

function related(containment: number, affinity: boolean): ProfileResult {
	return result(
		[
			file('kunden.csv', [column('kunden_nr', { unique: true }), column('name')], { pk_candidates: ['kunden_nr'] }),
			file('bestellungen.csv', [column('bestell_nr', { unique: true }), column('kunde')], { pk_candidates: ['bestell_nr'], row_count: 5000 }),
		],
		{
			fk_candidates: [
				{
					from_file: 'bestellungen.csv',
					from_column: 'kunde',
					to_file: 'kunden.csv',
					to_column: 'kunden_nr',
					containment,
					approximate: false,
					name_affinity: affinity,
					children_per_parent: { min: 0, p5: 0.4, p95: 8.6, max: 31 },
				},
			],
		},
	);
}

test('a strong foreign key candidate is switched on, and the files are valid as they are', () => {
	const draft = profileToDraft(related(1, true));
	const [kunden, bestellungen] = draft.tables;
	assert.deepEqual(bestellungen.columns[1].fk, { table: 'kunden', column: 'kunden_nr', enabled: true });
	assert.deepEqual(bestellungen.columns[1].notes, [{ code: 'fk-candidate', detail: '100' }]);
	assert.equal(bestellungen.recordsPerParent, '0..9');
	assert.equal(kunden.columns[0].pk, true);
	assert.equal(bestellungen.columns[0].pk, true);

	const plan = planImport(draft, importOptions({ createProject: true, projectName: 'p' }), EMPTY_WORKSPACE);
	assert.deepEqual(plan.problems, []);
	assert.deepEqual(planIssues(plan), []);
});

test('a weak candidate is shown but left off', () => {
	for (const [containment, affinity] of [
		[0.985, true],
		[1, false],
	] as const) {
		const draft = profileToDraft(related(containment, affinity));
		assert.equal(draft.tables[1].columns[1].fk?.enabled, false);
	}
});

test('containment is never rounded up to a full hundred', () => {
	const draft = profileToDraft(related(0.9996, true));
	assert.deepEqual(draft.tables[1].columns[1].notes[0], { code: 'fk-candidate', detail: '99.9' });
});

test('a key candidate is the primary key only if its name says so', () => {
	const draft = profileToDraft(
		result([
			file('a.csv', [column('kunden_nr', { unique: true })], { pk_candidates: ['kunden_nr'] }),
			file('b.csv', [column('bemerkung', { unique: true })], { pk_candidates: ['bemerkung'] }),
		]),
	);
	assert.deepEqual(draft.tables.map((table) => table.columns[0].pk), [true, false]);
});

test('readProfileResult keeps what fits and drops what does not', () => {
	const read = readProfileResult({
		version: 1,
		files: [
			{
				path: 'a.csv',
				format: 'csv',
				row_count: 10,
				sampled_rows: 10,
				columns: [
					{ name: 'ok', inferred_type: 'integer', count: 10, null_ratio: 0.5, min: 1, max: '9', pattern: { kind: 'sequence', prefix: 'A', width: 2, start: 5, step: 0 } },
					{ inferred_type: 'string' },
					'nonsense',
					{ name: 'cats', categories: { values: [{ value: 'x', count: 3 }, { value: { evil: true }, count: 1 }], other_count: 'many' } },
				],
				pk_candidates: ['ok', 7],
			},
			{ format: 'csv' },
		],
		fk_candidates: [{ from_file: 'a.csv' }, 'x'],
		warnings: ['fine', 3],
	});
	assert.equal(read?.files.length, 1);
	const [ok, cats] = read?.files[0].columns ?? [];
	assert.deepEqual([ok.name, ok.null_ratio, ok.min, ok.max], ['ok', 0.5, 1, '9']);
	assert.deepEqual(ok.pattern, { kind: 'sequence', prefix: 'A', width: 2, start: 5, step: 1 });
	assert.deepEqual(cats.categories, { values: [{ value: 'x', count: 3 }], other_count: 0 });
	assert.deepEqual(read?.files[0].pk_candidates, ['ok']);
	assert.deepEqual(read?.fk_candidates, []);
	assert.deepEqual(read?.warnings, ['fine']);
	assert.equal(readProfileResult('nonsense'), null);
	assert.equal(readProfileResult({ files: 'none' }), null);
});
