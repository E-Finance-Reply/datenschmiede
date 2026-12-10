import { FileGeneratorFile } from './model';
import { GeneratorBase } from '../generator/base';

/**
 * Prefix of the `id` a file generator has among the generators (see
 * FileGenerator) — of its own, so that it never meets the `custom:<name>` of a
 * column generator that happens to carry the same name.
 */
const FILE_GENERATOR_ID_PREFIX = 'filegen:';

/** `id` of the file generator of that name among the generators (see toGeneratorList in workspace/items.ts). */
export function fileGeneratorId(name: string): string {
	return `${FILE_GENERATOR_ID_PREFIX}${name.trim()}`;
}

/**
 * A file generator as the thing with parameters it is: validating the values
 * a table sets, what they reference (generation order, automatic table
 * inclusion, renames) and writing them to the `.td` file all come from the
 * base class every generator shares — driven by the parameter list declared
 * in the `.filegen` file.
 *
 * Its values hold for the whole file, so a `{…}` in one is plain text and
 * no reference to a column (see GeneratorSpec.scope). No column can select
 * it: it only ever answers for the `[output.params]` of a table.
 */
export class FileGenerator extends GeneratorBase {
	public readonly file: FileGeneratorFile;

	constructor(file: FileGeneratorFile) {
		super({
			id: fileGeneratorId(file.name),
			name: file.name,
			description: file.description,
			parameters: file.parameters,
			scope: 'file',
		});
		this.file = file;
	}
}
