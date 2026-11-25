import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { useTranslator, formatMessage } from '../l10n';
import { Column, createEmptyTable } from '../table/model';
import { serializeTable } from '../table/toml';
import { parseArgs } from './args';
import { runCli } from './cli';
import { quoteArgument, runCommandLine } from './commandLine';
import { CliEnvironment, EXIT } from './context';
import { interpreterCandidates, linkedInterpreter } from './python';

// The command line, called as the process calls it — up to the point where
// Python would start: that part is the runner's, and has its own tests.

interface Call {
	code: number;
	out: string[];
	err: string[];
}

/** One call from the repository root, which is also where `python/` and `l10n/` lie. */
async function cli(argv: string[], overrides: Partial<CliEnvironment> = {}): Promise<Call> {
	const out: string[] = [];
	const err: string[] = [];
	try {
		const code = await runCli(argv, {
			extensionRoot: resolve('.'),
			cwd: resolve('.'),
			env: {},
			platform: process.platform,
			locale: 'en-US',
			out: (line) => out.push(line),
			err: (line) => err.push(line),
			...overrides,
		});
		return { code, out, err };
	} finally {
		// A call sets the language of the shared messages; the next test starts in English.
		useTranslator((message, ...args) => formatMessage(message, args));
	}
}

/** A workspace of its own for one test, removed afterwards. */
async function withWorkspace(files: Record<string, string>, check: (root: string) => Promise<void>): Promise<void> {
	const root = mkdtempSync(join(tmpdir(), 'datenschmiede-cli-'));
	try {
		for (const [file, content] of Object.entries(files)) {
			mkdirSync(join(root, file, '..'), { recursive: true });
			writeFileSync(join(root, file), content);
		}
		await check(root);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

function column(name: string, overrides: Partial<Column> = {}): Column {
	return { name, type: 'string', pk: false, fk: false, fkTable: '', fkColumn: '', description: '', hidden: false, unique: false, nullPercent: '', generator: { id: 'default', params: {} }, ...overrides };
}

/** The table `shop.kunden` as its editor would write it. */
function tableText(columns: Column[]): string {
	return serializeTable({ ...createEmptyTable('kunden'), schema: 'shop', columns });
}

const TABLE = tableText([column('id', { pk: true, type: 'integer' })]);
/** The same table with a foreign key to a table that does not exist. */
const ORPHAN = tableText([
	column('id', { pk: true, type: 'integer' }),
	column('land', { fk: true, fkTable: 'shop.laender', fkColumn: 'code', generator: { id: 'foreign-key', params: {} } }),
]);
const ORPHAN_LINE = ORPHAN.split('\n').findIndex((line) => line === 'name = "land"') + 1;

// --- arguments ----------------------------------------------------------------------------------

test('options are read with and without an equals sign, flags stand alone', () => {
	const args = parseArgs(['a.tdproject', '--seed', '42', '--date=2026-01-31', '--check', '--emit-plan', '-'], {
		seed: 'value',
		date: 'value',
		check: 'flag',
		'emit-plan': 'value',
	});
	assert.ok(!('kind' in args));
	assert.deepEqual(args.positionals, ['a.tdproject']);
	assert.deepEqual([...args.options], [['seed', '42'], ['date', '2026-01-31'], ['check', true], ['emit-plan', '-']]);
});

test('a call that cannot be read says which option is wrong', () => {
	const known = { seed: 'value', check: 'flag' } as const;
	assert.deepEqual(parseArgs(['--sed', '1'], known), { kind: 'unknown-option', option: '--sed' });
	assert.deepEqual(parseArgs(['-x'], known), { kind: 'unknown-option', option: '-x' });
	assert.deepEqual(parseArgs(['--seed'], known), { kind: 'missing-value', option: '--seed' });
	assert.deepEqual(parseArgs(['--seed', '--check'], known), { kind: 'missing-value', option: '--seed' });
	assert.deepEqual(parseArgs(['--check=yes'], known), { kind: 'unexpected-value', option: '--check' });
});

test('after two dashes everything is an argument, and the last value of an option counts', () => {
	const args = parseArgs(['--seed', '1', '--seed=2', '--', '--check'], { seed: 'value', check: 'flag' });
	assert.ok(!('kind' in args));
	assert.deepEqual(args.positionals, ['--check']);
	assert.equal(args.options.get('seed'), '2');
});

// --- the tool itself -----------------------------------------------------------------------------

test('--version prints the version of the extension', async () => {
	const version = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version;
	assert.deepEqual(await cli(['--version']), { code: EXIT.ok, out: [version], err: [] });
});

test('--help explains both commands, in the language asked for', async () => {
	const english = await cli(['--help']);
	assert.equal(english.code, EXIT.ok);
	assert.match(english.out[0], /generates test data without the editor/);
	assert.match(english.out[0], /datenschmiede validate \[folder\]/);
	const german = await cli(['run', '--help', '--lang', 'de']);
	assert.match(german.out[0], /erzeugt Testdaten ohne den Editor/);
	// The language of the system counts when nothing else names one, the environment before it.
	assert.match((await cli(['--help'], { locale: 'de-DE' })).out[0], /Aufruf:/);
	assert.match((await cli(['--help'], { locale: 'de-DE', env: { DATENSCHMIEDE_LANG: 'en' } })).out[0], /Usage:/);
});

test('a wrong call ends with 64 and says what was wrong', async () => {
	assert.deepEqual(await cli(['frobnicate']), { code: EXIT.usage, out: [], err: ['Unknown command "frobnicate".', 'See "datenschmiede --help".'] });
	assert.deepEqual(await cli(['run', 'a.tdproject', '--bogus']), { code: EXIT.usage, out: [], err: ['Unknown option "--bogus".', 'See "datenschmiede --help".'] });
	assert.deepEqual((await cli(['run'])).err, ['Name the project to generate: datenschmiede run <project.tdproject>']);
	assert.equal((await cli(['run', 'a.tdproject', '--scale', 'half'])).code, EXIT.usage);
	assert.equal((await cli(['run', 'a.td'])).code, EXIT.usage);
	const none = await cli([]);
	assert.equal(none.code, EXIT.usage);
	assert.match(none.err[0], /Usage:/);
});

// --- validate --------------------------------------------------------------------------------------

test('validate finds nothing in the samples', async () => {
	const call = await cli(['validate', 'samples']);
	assert.equal(call.code, EXIT.ok);
	assert.match(call.out.join('\n'), /^\d+ file\(s\) checked: no problems\.$/);
});

test('validate lists findings as path:line:column and ends with 2', async () => {
	await withWorkspace({ 'tables/kunden.td': ORPHAN }, async (root) => {
		const call = await cli(['validate', root]);
		assert.equal(call.code, EXIT.problems);
		assert.equal(call.out.length, 2);
		assert.ok(
			call.out[0].startsWith(`tables/kunden.td:${ORPHAN_LINE}:1: error [fk-table-not-found] Foreign key column "land" references table "shop.laender"`),
			call.out[0],
		);
		assert.equal(call.out[1], '1 file(s) checked: 1 error(s), 0 warning(s).');
	});
});

test('validate speaks German with the messages of the editor', async () => {
	await withWorkspace({ 'tables/kunden.td': ORPHAN }, async (root) => {
		const call = await cli(['validate', root, '--lang', 'de']);
		assert.match(call.out[0], /Fehler \[fk-table-not-found\] Fremdschlüssel-Spalte „land“ referenziert die Tabelle „shop\.laender“/);
		assert.equal(call.out[1], '1 Datei(en) geprüft: 1 Fehler, 0 Warnung(en).');
	});
});

test('validate --json prints one document; warnings fail only with --strict', async () => {
	const list = '# name: status\n"value";"weight"\n"open";"1"\n';
	await withWorkspace({ 'a.lkp': list, 'b.lkp': list }, async (root) => {
		const call = await cli(['validate', root, '--json']);
		assert.equal(call.code, EXIT.ok);
		const report = JSON.parse(call.out.join('\n')) as { files: number; errors: number; warnings: number; findings: Record<string, unknown>[] };
		assert.deepEqual([report.files, report.errors, report.warnings], [2, 0, 2]);
		assert.deepEqual(
			report.findings.map(({ file, line, column, severity, code }) => ({ file, line, column, severity, code })),
			[
				{ file: 'a.lkp', line: 1, column: 1, severity: 'warning', code: 'duplicate-lookup' },
				{ file: 'b.lkp', line: 1, column: 1, severity: 'warning', code: 'duplicate-lookup' },
			],
		);
		assert.equal((await cli(['validate', root, '--strict'])).code, EXIT.problems);
	});
});

test('validate refuses a folder that is missing or holds none of the files', async () => {
	assert.equal((await cli(['validate', 'no-such-folder'])).code, EXIT.notFound);
	await withWorkspace({ 'readme.md': '' }, async (root) => {
		const call = await cli(['validate', root]);
		assert.equal(call.code, EXIT.notFound);
		assert.match(call.err[0], /^No Datenschmiede files below /);
	});
});

// --- run, up to the start of Python ---------------------------------------------------------------

test('run --emit-plan prints the plan of a sample project without starting Python', async () => {
	const call = await cli(['run', 'samples/webshop.tdproject', '--emit-plan', '-', '--seed', '7', '--scale', '0.5']);
	assert.equal(call.code, EXIT.ok);
	const plan = JSON.parse(call.out.join('\n')) as { project_name: string; project_dir: string; seed: number; tables: { label: string; records: unknown }[] };
	assert.equal(plan.project_name, 'Webshop');
	assert.equal(plan.project_dir, resolve('samples'));
	// What the call names replaces what the project says.
	assert.equal(plan.seed, 7);
	assert.deepEqual(plan.tables[0], { ...plan.tables[0], label: 'shop.core.kunden', records: 1000 });
});

test('run finds the workspace folder from a project that lies below it', async () => {
	const project = 'name = "Shop"\n\n[[tables]]\npath = "tables/kunden.td"\nrecords = 10\n';
	await withWorkspace({ 'projects/shop.tdproject': project, 'tables/kunden.td': TABLE }, async (root) => {
		const target = join(root, 'plan.json');
		const call = await cli(['run', join(root, 'projects', 'shop.tdproject'), '--emit-plan', target, '--output', 'out/{date}'], { cwd: root });
		assert.deepEqual(call, { code: EXIT.ok, out: [`Plan written to "${target}".`], err: [] });
		const plan = JSON.parse(readFileSync(target, 'utf8')) as { project_dir: string; output_path: string; tables: { path: string }[] };
		assert.equal(plan.project_dir, join(root, 'projects'));
		// A folder named in the call is meant from where the call was made.
		assert.equal(plan.output_path, join(root, 'out', '{date}'));
		assert.deepEqual(plan.tables.map((table) => table.path), ['tables/kunden.td']);
	});
});

test('run says what keeps a project from running and ends with 2', async () => {
	const project = 'name = "Shop"\n\n[[tables]]\npath = "tables/kunden.td"\nrecords = "many"\n\n[[tables]]\npath = "tables/gone.td"\nrecords = 1\n';
	await withWorkspace({ 'shop.tdproject': project, 'tables/kunden.td': TABLE, 'empty.tdproject': 'name = "Empty"\n', 'broken.tdproject': 'name = \n' }, async (root) => {
		assert.deepEqual(await cli(['run', join(root, 'shop.tdproject')]), {
			code: EXIT.problems,
			out: [],
			err: ['Cannot generate test data:', '  - Table "shop.kunden": invalid number of records (use e.g. "100").', '  - "tables/gone.td" was not found.'],
		});
		assert.deepEqual(await cli(['run', join(root, 'empty.tdproject')]), { code: EXIT.problems, out: [], err: ['This project has no tables selected yet.'] });
		const broken = await cli(['run', join(root, 'broken.tdproject')]);
		assert.equal(broken.code, EXIT.problems);
		assert.match(broken.err[0], /contains invalid TOML/);
		assert.equal((await cli(['run', join(root, 'missing.tdproject')])).code, EXIT.notFound);
		assert.equal((await cli(['run', join(root, 'shop.tdproject'), '--root', join(root, 'nowhere')])).code, EXIT.notFound);
	});
});

test('run ends with 3 if the interpreter named cannot be started', async () => {
	const project = 'name = "Shop"\n\n[[tables]]\npath = "tables/kunden.td"\nrecords = 10\n';
	await withWorkspace({ 'shop.tdproject': project, 'tables/kunden.td': TABLE }, async (root) => {
		const missing = join(root, 'no-python-here');
		const call = await cli(['run', join(root, 'shop.tdproject'), '--python', missing]);
		assert.equal(call.code, EXIT.python);
		assert.ok(call.err[0].startsWith(`The Python interpreter "${missing}" could not be started: `));
	});
});

// --- the interpreter and the copied call ----------------------------------------------------------

test('the interpreter asked for is the only candidate; otherwise the linked one comes before the search path', async () => {
	assert.deepEqual(interpreterCandidates(' /opt/py/bin/python ', '/somewhere', 'linux'), ['/opt/py/bin/python']);
	assert.deepEqual(interpreterCandidates(undefined, undefined, 'win32'), ['python']);
	assert.deepEqual(interpreterCandidates(undefined, '/does/not/exist', 'linux'), ['python3', 'python']);
	await withWorkspace({ 'venv/bin/python': '', 'venv/Scripts/python.exe': '', 'tool/python3.12': '' }, async (root) => {
		// A link to an environment folder is resolved to the interpreter inside it.
		assert.equal(linkedInterpreter(join(root, 'venv'), 'linux'), join(root, 'venv', 'bin', 'python'));
		assert.equal(linkedInterpreter(join(root, 'venv'), 'win32'), join(root, 'venv', 'Scripts', 'python.exe'));
		assert.equal(linkedInterpreter(join(root, 'tool', 'python3.12'), 'linux'), join(root, 'tool', 'python3.12'));
		assert.equal(linkedInterpreter(join(root, 'tool'), 'linux'), undefined);
		assert.deepEqual(interpreterCandidates(undefined, join(root, 'venv'), 'linux'), [join(root, 'venv', 'bin', 'python'), 'python3', 'python']);
	});
});

test('the copied call quotes what a shell would split', () => {
	assert.equal(quoteArgument('C:\\ext\\dist\\cli.js', 'win32'), 'C:\\ext\\dist\\cli.js');
	assert.equal(quoteArgument('C:\\Meine Projekte\\shop.tdproject', 'win32'), '"C:\\Meine Projekte\\shop.tdproject"');
	assert.equal(quoteArgument("/home/o'neil/my shop", 'linux'), "'/home/o'\\''neil/my shop'");
	assert.equal(
		runCommandLine('/ext/dist/cli.js', '/work/my shop/shop.tdproject', '/work/my shop', 'linux'),
		"node /ext/dist/cli.js run '/work/my shop/shop.tdproject' --root '/work/my shop'",
	);
	assert.equal(runCommandLine('/ext/dist/cli.js', '/work/shop.tdproject', undefined, 'linux'), 'node /ext/dist/cli.js run /work/shop.tdproject');
});
