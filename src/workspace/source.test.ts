import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findWorkspaceRoot, readWorkspace, workspaceRelativePath } from './source';

// The workspace read from disk, as the command line sees it.

/** A folder of its own for one test, removed afterwards. */
function withFolder(files: Record<string, string | Buffer>, check: (root: string) => void | Promise<void>): () => Promise<void> {
	return async () => {
		const root = mkdtempSync(join(tmpdir(), 'datenschmiede-test-'));
		try {
			for (const [file, content] of Object.entries(files)) {
				mkdirSync(join(root, file, '..'), { recursive: true });
				writeFileSync(join(root, file), content);
			}
			await check(root);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	};
}

const TABLE = 'name = "kunden"\nschema = "shop"\n';

test(
	'all six kinds of files are found, in path order and with POSIX paths',
	withFolder(
		{
			'shop.tdproject': 'name = "Shop"\n',
			'tables/b.td': TABLE,
			'tables/a.td': TABLE,
			'sets/all.tdset': 'name = "all"\nschema = "shop"\n',
			'lists/status.lkp': '"value";"weight"\n"open";"1"\n',
			'gen/code.tdgen': 'name = "code"\n',
			'gen/envelope.filegen': 'name = "envelope"\n',
			'readme.md': 'no file of the extension',
		},
		async (root) => {
			const items = await readWorkspace(root);
			assert.deepEqual(items.tables.map((item) => item.relativePath), ['tables/a.td', 'tables/b.td']);
			assert.deepEqual(items.sets.map((item) => [item.relativePath, item.label]), [['sets/all.tdset', 'shop.all']]);
			assert.deepEqual(items.projects.map((item) => item.relativePath), ['shop.tdproject']);
			assert.deepEqual(items.lookups.map((item) => item.name), ['status']);
			assert.deepEqual(items.generators.map((item) => item.generator?.name), ['code']);
			assert.deepEqual(items.fileGenerators.map((item) => item.file?.name), ['envelope']);
		},
	),
);

test(
	'node_modules and .git are not searched',
	withFolder({ 'a.td': TABLE, 'node_modules/pkg/b.td': TABLE, '.git/c.td': TABLE, 'sub/node_modules/d.td': TABLE }, async (root) => {
		assert.deepEqual((await readWorkspace(root)).tables.map((item) => item.relativePath), ['a.td']);
	}),
);

test(
	'a byte order mark does not end up in the first key',
	withFolder({ 'a.td': Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(TABLE, 'utf8')]) }, async (root) => {
		const [item] = (await readWorkspace(root)).tables;
		assert.equal(item.table?.name, 'kunden');
		assert.equal(item.label, 'shop.kunden');
	}),
);

test(
	'the workspace folder is the nearest one under which all tables of the project exist',
	withFolder({ 'ws/projects/shop.tdproject': '', 'ws/tables/a.td': TABLE, 'ws/tables/b.td': TABLE, 'ws/projects/tables/a.td': TABLE }, (root) => {
		const project = join(root, 'ws', 'projects', 'shop.tdproject');
		// One of the two also exists next to the project; only the folder above holds both.
		assert.equal(findWorkspaceRoot(project, ['tables/a.td', 'tables/b.td']), join(root, 'ws'));
		assert.equal(findWorkspaceRoot(project, ['tables/a.td']), join(root, 'ws', 'projects'));
	}),
);

test(
	'if no folder holds all tables, the one holding the most is taken — or the folder of the project',
	withFolder({ 'ws/projects/shop.tdproject': '', 'ws/tables/a.td': TABLE }, (root) => {
		const project = join(root, 'ws', 'projects', 'shop.tdproject');
		assert.equal(findWorkspaceRoot(project, ['tables/a.td', 'tables/gone.td']), join(root, 'ws'));
		assert.equal(findWorkspaceRoot(project, ['nowhere/x.td']), join(root, 'ws', 'projects'));
		assert.equal(findWorkspaceRoot(project, []), join(root, 'ws', 'projects'));
	}),
);

test('a path below the workspace folder is named with POSIX separators', () => {
	assert.equal(workspaceRelativePath(join('work', 'ws'), join('work', 'ws', 'tables', 'a.td')), 'tables/a.td');
});
