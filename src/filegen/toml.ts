import { FILEGEN_STRUCTURES, FileGeneratorFile, FileGeneratorStructure, createEmptyFileGeneratorFile } from './model';
import { ensureMultiline, parseToml, subTable, toStr, tomlString } from '../tomlUtil';

/** Parses the TOML text of a .filegen file into our file generator model. */
export function parseFileGeneratorText(text: string): FileGeneratorFile {
	if (!text.trim()) {
		return createEmptyFileGeneratorFile();
	}

	const data = parseToml(text);
	const code = subTable(data.code);
	const structure = toStr(data.structure).toLowerCase() as FileGeneratorStructure;

	return {
		name: toStr(data.name),
		description: toStr(data.description),
		// Written without the dot; a leading one is tolerated and stripped.
		extension: toStr(data.extension).replace(/^\./, '').trim(),
		structure: FILEGEN_STRUCTURES.includes(structure) ? structure : 'none',
		code: {
			write: toStr(code.write),
			scratch: toStr(code.scratch),
		},
	};
}

/**
 * Writes our file generator model as TOML text — like generator/toml.ts a lean,
 * fixed format with the Python body as a multi-line TOML string under `[code]`.
 */
export function serializeFileGenerator(file: FileGeneratorFile): string {
	const lines: string[] = [];
	lines.push('# Datenschmiede Dateigenerator');
	lines.push(`name = ${tomlString(file.name)}`);
	lines.push(`description = ${tomlString(file.description)}`);
	lines.push(`extension = ${tomlString(file.extension || 'txt')}`);
	lines.push(`structure = ${tomlString(file.structure || 'none')}`);

	lines.push('');
	lines.push('[code]');
	lines.push(`write = ${tomlString(ensureMultiline(file.code.write))}`);
	if (file.code.scratch.trim()) {
		lines.push(`scratch = ${tomlString(ensureMultiline(file.code.scratch))}`);
	}

	lines.push('');
	return lines.join('\n');
}
