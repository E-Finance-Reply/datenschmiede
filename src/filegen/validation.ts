/**
 * Checks of a file generator (`.filegen`) — the counterpart to the checks of a
 * column generator in src/diagnostics.ts, free of any vscode dependency. The
 * caller translates the kinds into messages for the Problems view.
 */

import { FILEGEN_STRUCTURES, FileGeneratorFile } from './model';
import { parseToml, toStr } from '../tomlUtil';

export type FileGeneratorIssueKind =
	| 'filegen-missing-name'
	| 'filegen-structure-invalid'
	| 'filegen-extension-invalid'
	| 'filegen-empty-write';

/** A problem of a file generator, with the TOML key it belongs to (for the line in the file). */
export interface FileGeneratorIssue {
	kind: FileGeneratorIssueKind;
	key: 'name' | 'structure' | 'extension' | 'write';
	/** The rejected value. */
	detail?: string;
	/** `true` -> warning instead of error in the Problems view. */
	warning?: boolean;
}

/** Characters a file name cannot hold — the run would replace them (see sanitize_filename in python/generate.py). */
const INVALID_EXTENSION = /[<>:"/\\|?*\x00-\x1f]/;

/**
 * Checks one file generator. `text` is the file's raw text: the parser turns an
 * unknown `structure` into "none" (so that the form always has a valid value),
 * which is exactly what has to be reported — hence the second look at what the
 * file really says.
 */
export function validateFileGenerator(file: FileGeneratorFile, text: string): FileGeneratorIssue[] {
	const issues: FileGeneratorIssue[] = [];
	if (!file.name.trim()) {
		// Without a name no table can choose the generator as its file type.
		issues.push({ kind: 'filegen-missing-name', key: 'name' });
	}

	let rawStructure = '';
	try {
		rawStructure = toStr(parseToml(text).structure).trim();
	} catch {
		// Broken TOML is reported on its own; there is nothing to look up here.
	}
	if (rawStructure !== '' && !(FILEGEN_STRUCTURES as readonly string[]).includes(rawStructure.toLowerCase())) {
		issues.push({ kind: 'filegen-structure-invalid', key: 'structure', detail: rawStructure, warning: true });
	}

	const extension = file.extension.trim();
	if (extension !== '' && (INVALID_EXTENSION.test(extension) || /^\.+$/.test(extension))) {
		issues.push({ kind: 'filegen-extension-invalid', key: 'extension', detail: extension, warning: true });
	}

	if (!file.code.write.trim()) {
		// The run would write an empty file for every table using it.
		issues.push({ kind: 'filegen-empty-write', key: 'write', warning: true });
	}
	return issues;
}
