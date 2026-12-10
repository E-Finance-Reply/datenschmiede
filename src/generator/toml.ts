import { GeneratorFile, createEmptyGeneratorFile } from './model';
import { parameterBlockLines, toParameters } from './parameters';
import { ensureMultiline, parseToml, subTable, toStr, tomlString } from '../tomlUtil';

/** Parses the TOML text of a .tdgen file into our generator model. */
export function parseGeneratorText(text: string): GeneratorFile {
	if (!text.trim()) {
		return createEmptyGeneratorFile();
	}

	const data = parseToml(text);
	const code = subTable(data.code);

	return {
		name: toStr(data.name),
		description: toStr(data.description),
		display: toStr(data.display),
		parameters: toParameters(data.parameters),
		code: {
			parameters: toStr(code.parameters),
			generate: toStr(code.generate),
			parseParams: toStr(code.parse_params),
			displayValue: toStr(code.display_value),
			validate: toStr(code.validate),
			scratch: toStr(code.scratch),
		},
	};
}

/**
 * Writes our generator model as TOML text — like table/toml.ts#serializeTable a
 * lean, fixed format. The Python bodies are stored as multi-line TOML strings
 * under `[code]`; the `[[parameters]]` blocks are written the same way for
 * every file that defines parameters (see generator/parameters.ts).
 */
export function serializeGenerator(generator: GeneratorFile): string {
	const lines: string[] = [];
	lines.push('# Datenschmiede Generator');
	lines.push(`name = ${tomlString(generator.name)}`);
	lines.push(`description = ${tomlString(generator.description)}`);
	if (generator.display.trim()) {
		// Only written when set — a file that has none keeps its lines.
		lines.push(`display = ${tomlString(generator.display)}`);
	}

	lines.push(...parameterBlockLines(generator.parameters));

	lines.push('');
	lines.push('[code]');
	if (generator.code.parameters.trim()) {
		// The verbatim body of the parameters() cell (the [[parameters]] blocks
		// above are the form derived from it).
		lines.push(`parameters = ${tomlString(ensureMultiline(generator.code.parameters))}`);
	}
	lines.push(`generate = ${tomlString(ensureMultiline(generator.code.generate))}`);
	lines.push(`parse_params = ${tomlString(ensureMultiline(generator.code.parseParams))}`);
	lines.push(`display_value = ${tomlString(ensureMultiline(generator.code.displayValue))}`);
	lines.push(`validate = ${tomlString(ensureMultiline(generator.code.validate))}`);
	if (generator.code.scratch.trim()) {
		lines.push(`scratch = ${tomlString(ensureMultiline(generator.code.scratch))}`);
	}

	lines.push('');
	return lines.join('\n');
}
