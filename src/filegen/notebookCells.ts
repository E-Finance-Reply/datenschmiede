/**
 * Mapping between the `.filegen` model (filegen/model.ts) and the cells of the
 * file generator notebook — deliberately vscode-free (easy to test); the thin
 * conversion into actual vscode.NotebookCellData happens in filegen/notebook.ts.
 *
 * Notebook layout (its first four cells are the same as in the generator
 * notebook, see generator/notebookCells.ts — a file generator then has just
 * the one method that builds the file):
 *   1. markdown cell: `# <name>` + description
 *   2. settings cell (Python): `extension` and `structure` as plain
 *      assignments, read back on save
 *   3. parameters() cell (Python): returns the parameter definitions as a
 *      literal list of dicts — on save the `[[parameters]]` blocks are derived
 *      from it (see generator/parameters.ts)
 *   4. scratch cell (Python): a small test frame and parameter values for
 *      trying `write` out
 *   5. write() cell (Python): signature + body
 *
 * Cell roles live in the cell metadata, not in the position — reordering is
 * therefore harmless; unknown extra cells are appended to the scratch cell on
 * save instead of being lost.
 */

import { FILEGEN_STRUCTURES, FileGeneratorFile, FileGeneratorStructure, WRITE_SIGNATURE } from './model';
import { PARAMETER_FIELDS_DOC, parametersBodyFromList, parametersFromBody } from '../generator/parameters';
import {
	PARAMETERS_SIGNATURE,
	extraCellText,
	extractMethodBody,
	headerCellText,
	indentBody,
	readHeaderCell,
	readSettingLines,
	scratchWithExtras,
	settingLine,
} from '../notebookCells';

/** What a notebook cell means to the serializer; stored in the cell metadata. */
export type FileGenCellRole = 'header' | 'doc' | 'settings' | 'parameters' | 'scratch' | 'write' | 'extra';

/** A vscode-free description of one notebook cell. */
export interface FileGenCellSpec {
	kind: 'markdown' | 'code';
	language: string;
	value: string;
	role: FileGenCellRole;
}

/**
 * Short descriptions rendered as markdown cells in front of the respective code
 * cells (role `doc`). They are generated when the file is opened and ignored on
 * save (not persisted) — edits to them deliberately do not reach the file.
 */
const CELL_DOCS: Record<string, { en: string; de: string }> = {
	settings: {
		de: '*__Einstellungen.__ `extension` ist die Dateiendung, die dieser Generator schreibt (ohne Punkt). `structure` legt fest, ob Tabellen, die ihn verwenden, einen Struktur-Tab bekommen: `"none"`, `"json"` oder `"xml"` — bei `json`/`xml` liefert `ctx.as_json(df)`/`ctx.as_xml(df)` genau diese Struktur fertig gerendert.*',
		en: '*__Settings.__ `extension` is the file extension this generator writes (without the dot). `structure` decides whether tables using it get a structure tab: `"none"`, `"json"` or `"xml"` — with `json`/`xml`, `ctx.as_json(df)`/`ctx.as_xml(df)` return exactly that structure ready-rendered.*',
	},
	parameters: {
		de: `*__parameters() — optional.__ Definiert die Parameter dieses Dateigenerators als Literal-Liste von dicts. ${PARAMETER_FIELDS_DOC.de} Beim Speichern wird daraus die Parameterliste der Datei abgeleitet; die Werte je Tabelle setzt der Table Editor in der Karte „Dateityp“, und \`write\` liest sie als \`ctx.params\`.*`,
		en: `*__parameters() — optional.__ Defines this file generator’s parameters as a literal list of dicts. ${PARAMETER_FIELDS_DOC.en} Saving derives the file’s parameter list from it; the per-table values are set in the “File type” card of the table editor, and \`write\` reads them as \`ctx.params\`.*`,
	},
	scratch: {
		de: '*__Testwerte.__ Diese freie Zelle baut ein kleines `df` für den Testlauf der write-Zelle unten und setzt mit `params = {…}`, was `ctx.params` dabei enthält — anpassen und ausführen. Der Generator-Lauf ignoriert sie; zusätzliche eigene Zellen wandern beim Speichern hierher.*',
		en: '*__Test values.__ This free cell builds a small `df` for test-running the write cell below and sets with `params = {…}` what `ctx.params` holds in it — adjust and execute. The generation run ignores it; additional custom cells are moved here on save.*',
	},
	write: {
		de: '*__write — Pflicht.__ Baut den Dateiinhalt aus den fertigen Datensätzen und gibt ihn als `str` (oder `bytes`) zurück. Fertige Renderings: `ctx.as_csv(df)`, `ctx.as_json(df)`, `ctx.as_xml(df)`, `ctx.as_fixed(df)`, `ctx.as_excel(df)`, `ctx.as_sql()`, `ctx.as_parquet()`. Zum Lauf: `ctx.params` (die Parameterwerte der Tabelle), `ctx.table_name`, `ctx.schema`, `ctx.label`, `ctx.records`, `ctx.file_name`, `ctx.now`, `ctx.columns`, `ctx.lookup(...)`, `ctx.table(...)`, `ctx.log(...)`.*',
		en: '*__write — required.__ Builds the file contents from the finished records and returns them as `str` (or `bytes`). Ready-made renderings: `ctx.as_csv(df)`, `ctx.as_json(df)`, `ctx.as_xml(df)`, `ctx.as_fixed(df)`, `ctx.as_excel(df)`, `ctx.as_sql()`, `ctx.as_parquet()`. About the run: `ctx.params` (the parameter values of the table), `ctx.table_name`, `ctx.schema`, `ctx.label`, `ctx.records`, `ctx.file_name`, `ctx.now`, `ctx.columns`, `ctx.lookup(...)`, `ctx.table(...)`, `ctx.log(...)`.*',
	},
};

/** The settings cell as Python assignments. */
function settingsCellText(file: FileGeneratorFile): string {
	return [settingLine('extension', file.extension || 'txt'), settingLine('structure', file.structure || 'none')].join('\n');
}

/** Reads `extension`/`structure` back from the settings cell (unparseable lines are ignored). */
function readSettings(cellText: string, file: FileGeneratorFile): void {
	const settings = readSettingLines(cellText, ['extension', 'structure']);
	const extension = settings.get('extension');
	if (extension !== undefined) {
		file.extension = extension.replace(/^\./, '').trim();
	}
	const structure = (settings.get('structure') ?? '').trim().toLowerCase() as FileGeneratorStructure;
	// An unknown value keeps the previous one rather than silently turning
	// the structure tab off.
	if (FILEGEN_STRUCTURES.includes(structure)) {
		file.structure = structure;
	}
}

/** Builds the notebook cells for one file generator. */
export function fileGenToCells(file: FileGeneratorFile, locale: 'de' | 'en' = 'en'): FileGenCellSpec[] {
	const cells: FileGenCellSpec[] = [];
	// <small> renders the description cells smaller than regular markdown text
	// (see the generator notebook — same convention).
	const doc = (key: string) =>
		cells.push({
			kind: 'markdown',
			language: 'markdown',
			value: `<small>${CELL_DOCS[key][locale]}</small>`,
			role: 'doc',
		});

	cells.push({ kind: 'markdown', language: 'markdown', value: headerCellText(file.name, file.description), role: 'header' });

	doc('settings');
	cells.push({ kind: 'code', language: 'python', value: settingsCellText(file), role: 'settings' });

	doc('parameters');
	const parametersBody = file.code.parameters.trim() ? file.code.parameters : parametersBodyFromList(file.parameters);
	cells.push({
		kind: 'code',
		language: 'python',
		value: `${PARAMETERS_SIGNATURE}\n${indentBody(parametersBody)}`,
		role: 'parameters',
	});

	doc('scratch');
	cells.push({ kind: 'code', language: 'python', value: file.code.scratch, role: 'scratch' });

	doc('write');
	cells.push({
		kind: 'code',
		language: 'python',
		value: `${WRITE_SIGNATURE}\n${indentBody(file.code.write)}`,
		role: 'write',
	});

	return cells;
}

/**
 * Reads the file model back from the notebook cells. `previous` supplies
 * fallback values (e.g. the name when there is no markdown heading). Unknown
 * extra cells are appended to the scratch cell so nothing is lost.
 */
export function cellsToFileGen(cells: FileGenCellSpec[], previous: FileGeneratorFile): FileGeneratorFile {
	const file: FileGeneratorFile = {
		name: previous.name,
		description: previous.description,
		extension: previous.extension,
		structure: previous.structure,
		parameters: previous.parameters ?? [],
		code: { ...previous.code, parameters: previous.code.parameters ?? '' },
	};

	const extras: string[] = [];
	let scratch = '';
	let sawScratch = false;

	for (const cell of cells) {
		switch (cell.role) {
			case 'doc':
				// Description cells are generated on open and not persisted.
				break;
			case 'header': {
				const header = readHeaderCell(cell.value);
				file.name = header.name ?? file.name;
				file.description = header.description;
				break;
			}
			case 'settings':
				readSettings(cell.value, file);
				break;
			case 'parameters': {
				file.code.parameters = extractMethodBody('parameters', cell.value);
				// A body that returns no literal keeps the list it had; the
				// background validation reports it.
				const parsed = parametersFromBody(file.code.parameters);
				if (parsed !== null) {
					file.parameters = parsed;
				}
				break;
			}
			case 'scratch':
				scratch = cell.value.replace(/\s+$/, '');
				sawScratch = true;
				break;
			case 'write':
				file.code.write = extractMethodBody('write', cell.value);
				break;
			default:
				if (cell.value.trim()) {
					extras.push(extraCellText(cell.kind, cell.value));
				}
				break;
		}
	}

	// If the scratch cell was deleted, its previous content is preserved (as
	// with the write cell: deleting does not take effect permanently).
	file.code.scratch = scratchWithExtras(sawScratch ? scratch : previous.code.scratch, extras);

	return file;
}
