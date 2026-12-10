import { existsSync, promises as fs } from 'fs';
import * as path from 'path';
import { decodeUtf8 } from '../encoding';
import { WorkspaceItems, buildWorkspaceItems, fileKindOf } from './items';

/**
 * The workspace read from disk, for the command line: what the workspace index
 * (src/workspaceIndex.ts) is to the editor. Same files, same relative paths,
 * same order — only that nothing is open, so the copy on disk is all there is.
 */

/** Folders that are never searched: the editor leaves `node_modules` out as well, and `.git` holds no project files. */
const SKIPPED_FOLDERS = new Set(['node_modules', '.git']);

/** Collects the paths of all Datenschmiede files below a folder, relative to `root` with POSIX separators. */
async function findFiles(root: string, folder: string, found: string[]): Promise<void> {
	let entries;
	try {
		entries = await fs.readdir(path.join(root, folder), { withFileTypes: true });
	} catch {
		// A folder that cannot be listed holds nothing that could be read either.
		return;
	}
	for (const entry of entries) {
		const relativePath = folder ? `${folder}/${entry.name}` : entry.name;
		// A link to a folder is not followed: it could lead back to where the
		// search came from.
		if (entry.isDirectory()) {
			if (!SKIPPED_FOLDERS.has(entry.name)) {
				await findFiles(root, relativePath, found);
			}
		} else if (entry.isFile() && fileKindOf(entry.name)) {
			found.push(relativePath);
		}
	}
}

/**
 * Reads every `.td`, `.tdproject`, `.lkp`, `.tdgen`, `.filegen` and `.tdchain`
 * file below `root`. A file that cannot be read stays in the result without content, as it
 * does in the editor.
 */
export async function readWorkspace(root: string): Promise<WorkspaceItems> {
	const paths: string[] = [];
	await findFiles(root, '', paths);
	const files = await Promise.all(
		paths.map(async (relativePath) => ({
			relativePath,
			text: await fs.readFile(path.join(root, relativePath)).then(decodeUtf8, () => null),
		})),
	);
	return buildWorkspaceItems(files);
}

/**
 * The workspace folder a project belongs to, found from the project file: the
 * paths of its tables are relative to that folder, so it is the nearest folder
 * above the project file under which all of them exist. If no folder holds all
 * of them, the one holding the most is taken, so that only the tables that are
 * really missing get reported — and the folder of the project file if none
 * holds any.
 */
export function findWorkspaceRoot(projectFile: string, tablePaths: string[]): string {
	const start = path.dirname(path.resolve(projectFile));
	let best = start;
	let bestCount = 0;
	for (let folder = start; ; folder = path.dirname(folder)) {
		const count = tablePaths.filter((tablePath) => existsSync(path.join(folder, tablePath))).length;
		if (count > bestCount) {
			best = folder;
			bestCount = count;
		}
		if (count === tablePaths.length || path.dirname(folder) === folder) {
			return best;
		}
	}
}

/** A path below `root` as the workspace names it: relative, with POSIX separators. */
export function workspaceRelativePath(root: string, file: string): string {
	return path.relative(root, file).split(path.sep).join('/');
}
