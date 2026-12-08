/**
 * The texts of the command line, in English and German — the counterpart of
 * the `webviewStrings.ts` files: its own catalog, because the command line has
 * no `vscode.l10n`. `{0}`, `{1}` are filled in with formatMessage (src/l10n.ts).
 * The messages of the checks are not here: they come from the bundle the
 * editor uses as well (see l10n/bundle.l10n.de.json).
 */
export interface CliStrings {
	/** `--help`; `{0}` = version. */
	usage: string;
	unknownCommand: string;
	unknownOption: string;
	missingValue: string;
	unexpectedValue: string;
	tooManyArguments: string;
	seeHelp: string;
	projectArgumentMissing: string;
	fileNotFound: string;
	folderNotFound: string;
	notAProject: string;
	projectUnreadable: string;
	noTables: string;
	invalidScale: string;
	cannotGenerate: string;
	/** First line of a run; `{0}` = version, `{1}` = project name. */
	header: string;
	workspaceLine: string;
	pythonLine: string;
	/** What a table will generate: `{0}` = table, `{1}` = number of records. */
	planFixed: string;
	/** `{1}` records (`1..3`, or `1`) for every record of table `{2}`. */
	planPerParent: string;
	/** `{1}` = the lookup list that leads the table. */
	planPerLookupRow: string;
	/** Records a foreign key adds to the table above: `{0}` = how many, `{1}` = the foreign key (`table.column`). */
	planAdditional: string;
	/** Records a chain adds to the table above: `{0}` = how many, `{1}` = the chain, `{2}` = the number of the step. */
	planChain: string;
	/** Records of the table above that a chain takes instead of adding any: `{0}` = how many, `{1}` = the chain, `{2}` = the number of the step. */
	planChainTaken: string;
	pythonNotStarted: string;
	pythonTooOld: string;
	requirementsFileMissing: string;
	packagesMissing: string;
	installHint: string;
	checkOk: string;
	planWritten: string;
	seedFixed: string;
	seedDrawn: string;
	referenceDateFixed: string;
	referenceDateNow: string;
	/** `{0}` = position, `{1}` = number of tables, `{2}` = table. */
	tableStart: string;
	tableDone: string;
	tableNotWritten: string;
	tableDeferred: string;
	tableWritten: string;
	extraFile: string;
	/** `{0}` = number of files, `{1}` = folder, `{2}` = seconds. */
	done: string;
	failed: string;
	failedWithoutResult: string;
	interrupted: string;
	error: string;
	warning: string;
	/** `{0}` = files, `{1}` = errors, `{2}` = warnings. */
	validateSummary: string;
	validateClean: string;
	validateNothing: string;
	codeChecksFailed: string;
}

const en: CliStrings = {
	usage: `Datenschmiede {0} — generates test data without the editor.

Usage:
  datenschmiede run <project.tdproject> [options]
  datenschmiede validate [folder] [options]

run — generates the files of a project, as "Generate Test Data" does
  --root <folder>      workspace folder the table paths of the project are
                       relative to (default: found from the project file)
  --python <path>      Python interpreter (default: DATENSCHMIEDE_PYTHON, the
                       interpreter linked in the project, then "python")
  --seed <number>      seed of this run instead of the project's
  --date <date>        reference date instead of the project's, e.g. 2026-01-31
  --output <folder>    output folder instead of the project's; variables such
                       as {date} work as in the project
  --scale <factor>     multiplies the fixed record counts, e.g. 0.1
  --check              stops before generating: says whether the run can start
  --emit-plan <file>   writes the plan of the run as JSON and stops
                       ("-" for the standard output)
  --json               prints the progress as JSON lines

validate — checks every file of a folder, as the Problems view does
  --python <path>      also checks the code of the generators (syntax, validate)
                       with this interpreter
  --strict             warnings count as problems
  --json               prints the findings as JSON

General
  --lang <en|de>       language of the messages (default: DATENSCHMIEDE_LANG,
                       then the language of the system)
  --help, --version

Exit codes
  0 done    1 generation failed    2 problems in the files
  3 Python or packages missing     4 file not found
  64 wrong call                    130 interrupted`,
	unknownCommand: 'Unknown command "{0}".',
	unknownOption: 'Unknown option "{0}".',
	missingValue: 'Option "{0}" needs a value.',
	unexpectedValue: 'Option "{0}" takes no value.',
	tooManyArguments: 'Too many arguments: "{0}".',
	seeHelp: 'See "datenschmiede --help".',
	projectArgumentMissing: 'Name the project to generate: datenschmiede run <project.tdproject>',
	fileNotFound: '"{0}" was not found.',
	folderNotFound: 'The folder "{0}" was not found.',
	notAProject: '"{0}" is no test data project (.tdproject).',
	projectUnreadable: '"{0}" contains invalid TOML: {1}',
	noTables: 'This project has no tables selected yet.',
	invalidScale: 'Invalid factor "{0}" for --scale — use a number above 0, e.g. "0.1".',
	cannotGenerate: 'Cannot generate test data:',
	header: 'Datenschmiede {0} — {1}',
	workspaceLine: 'Workspace: {0}',
	pythonLine: 'Python {1}: {0}',
	planFixed: '  {0}: {1} records',
	planPerParent: '  {0}: {1} for each record of {2}',
	planPerLookupRow: '  {0}: one record for each row of lookup list "{1}"',
	planAdditional: '    plus {0} that meet the conditions of {1}',
	planChain: '    plus {0} for chain "{1}", step {2}',
	planChainTaken: '    {0} of them for chain "{1}", step {2}',
	pythonNotStarted: 'The Python interpreter "{0}" could not be started: {1}',
	pythonTooOld: 'The Python interpreter "{0}" is version {1} — Python 3.10 or newer is required.',
	requirementsFileMissing: 'The requirements file "{0}" was not found.',
	packagesMissing: 'Python packages are missing: {0}',
	installHint: 'Install them with: {0}',
	checkOk: 'The run can start: {0} table(s).',
	planWritten: 'Plan written to "{0}".',
	seedFixed: 'Seed: {0}',
	seedDrawn: 'Seed: {0} (drawn for this run)',
	referenceDateFixed: 'Reference date: {0}',
	referenceDateNow: 'Reference date: {0} (the moment of this run)',
	tableStart: '[{0}/{1}] {2}',
	tableDone: '      {0} records -> {1}',
	tableNotWritten: '      {0} records (temporary, not written)',
	tableDeferred: '      {0} records, written once the tables nested in its file are generated',
	tableWritten: '      {0}: {1} records with their nested records -> {2}',
	extraFile: 'Also written: {0}',
	done: 'Test data generated: {0} file(s) in "{1}" ({2} s).',
	failed: 'Test data generation failed: {0}',
	failedWithoutResult: 'Test data generation failed (exit code {0}).',
	interrupted: 'Interrupted.',
	error: 'error',
	warning: 'warning',
	validateSummary: '{0} file(s) checked: {1} error(s), {2} warning(s).',
	validateClean: '{0} file(s) checked: no problems.',
	validateNothing: 'No Datenschmiede files below "{0}".',
	codeChecksFailed: 'The code of the generators could not be checked with "{0}".',
};

const de: CliStrings = {
	usage: `Datenschmiede {0} — erzeugt Testdaten ohne den Editor.

Aufruf:
  datenschmiede run <projekt.tdproject> [Optionen]
  datenschmiede validate [Ordner] [Optionen]

run — erzeugt die Dateien eines Projekts, wie „Testdaten generieren“
  --root <Ordner>      Workspace-Ordner, auf den sich die Tabellenpfade des
                       Projekts beziehen (Standard: aus der Projektdatei ermittelt)
  --python <Pfad>      Python-Interpreter (Standard: DATENSCHMIEDE_PYTHON, der im
                       Projekt verknüpfte Interpreter, dann „python“)
  --seed <Zahl>        Seed dieses Laufs statt des im Projekt gesetzten
  --date <Datum>       Stichtag statt des im Projekt gesetzten, z. B. 2026-01-31
  --output <Ordner>    Ausgabeordner statt des im Projekt gesetzten; Variablen
                       wie {date} gelten wie im Projekt
  --scale <Faktor>     multipliziert die festen Datensatzanzahlen, z. B. 0.1
  --check              hält vor dem Erzeugen an: sagt, ob der Lauf starten kann
  --emit-plan <Datei>  schreibt den Plan des Laufs als JSON und hält an
                       („-“ für die Standardausgabe)
  --json               gibt den Fortschritt als JSON-Zeilen aus

validate — prüft alle Dateien eines Ordners, wie die Ansicht „Probleme“
  --python <Pfad>      prüft mit diesem Interpreter auch den Code der Generatoren
                       (Syntax, validate)
  --strict             Warnungen zählen als Probleme
  --json               gibt die Befunde als JSON aus

Allgemein
  --lang <en|de>       Sprache der Meldungen (Standard: DATENSCHMIEDE_LANG,
                       dann die Sprache des Systems)
  --help, --version

Rückgabewerte
  0 fertig    1 Erzeugen fehlgeschlagen    2 Probleme in den Dateien
  3 Python oder Pakete fehlen              4 Datei nicht gefunden
  64 falscher Aufruf                       130 abgebrochen`,
	unknownCommand: 'Unbekannter Befehl „{0}“.',
	unknownOption: 'Unbekannte Option „{0}“.',
	missingValue: 'Die Option „{0}“ braucht einen Wert.',
	unexpectedValue: 'Die Option „{0}“ nimmt keinen Wert.',
	tooManyArguments: 'Zu viele Argumente: „{0}“.',
	seeHelp: 'Siehe „datenschmiede --help“.',
	projectArgumentMissing: 'Das zu erzeugende Projekt fehlt: datenschmiede run <projekt.tdproject>',
	fileNotFound: '„{0}“ wurde nicht gefunden.',
	folderNotFound: 'Der Ordner „{0}“ wurde nicht gefunden.',
	notAProject: '„{0}“ ist kein Testdatenprojekt (.tdproject).',
	projectUnreadable: '„{0}“ enthält ungültiges TOML: {1}',
	noTables: 'In diesem Projekt sind noch keine Tabellen ausgewählt.',
	invalidScale: 'Ungültiger Faktor „{0}“ für --scale — eine Zahl über 0 angeben, z. B. „0.1“.',
	cannotGenerate: 'Testdaten können nicht erzeugt werden:',
	header: 'Datenschmiede {0} — {1}',
	workspaceLine: 'Workspace: {0}',
	pythonLine: 'Python {1}: {0}',
	planFixed: '  {0}: {1} Datensätze',
	planPerParent: '  {0}: {1} je Datensatz von {2}',
	planPerLookupRow: '  {0}: ein Datensatz je Zeile der Nachschlageliste „{1}“',
	planAdditional: '    dazu {0}, die die Bedingungen von {1} erfüllen',
	planChain: '    dazu {0} für die Kette „{1}“, Schritt {2}',
	planChainTaken: '    davon {0} für die Kette „{1}“, Schritt {2}',
	pythonNotStarted: 'Der Python-Interpreter „{0}“ ließ sich nicht starten: {1}',
	pythonTooOld: 'Der Python-Interpreter „{0}“ hat die Version {1} — nötig ist Python 3.10 oder neuer.',
	requirementsFileMissing: 'Die Requirements-Datei „{0}“ wurde nicht gefunden.',
	packagesMissing: 'Es fehlen Python-Pakete: {0}',
	installHint: 'Installieren mit: {0}',
	checkOk: 'Der Lauf kann starten: {0} Tabelle(n).',
	planWritten: 'Plan nach „{0}“ geschrieben.',
	seedFixed: 'Seed: {0}',
	seedDrawn: 'Seed: {0} (für diesen Lauf gezogen)',
	referenceDateFixed: 'Stichtag: {0}',
	referenceDateNow: 'Stichtag: {0} (der Zeitpunkt dieses Laufs)',
	tableStart: '[{0}/{1}] {2}',
	tableDone: '      {0} Datensätze -> {1}',
	tableNotWritten: '      {0} Datensätze (temporär, nicht geschrieben)',
	tableDeferred: '      {0} Datensätze, geschrieben sobald die in ihrer Datei verschachtelten Tabellen erzeugt sind',
	tableWritten: '      {0}: {1} Datensätze mit ihren verschachtelten Datensätzen -> {2}',
	extraFile: 'Außerdem geschrieben: {0}',
	done: 'Testdaten erzeugt: {0} Datei(en) in „{1}“ ({2} s).',
	failed: 'Das Erzeugen der Testdaten ist fehlgeschlagen: {0}',
	failedWithoutResult: 'Das Erzeugen der Testdaten ist fehlgeschlagen (Rückgabewert {0}).',
	interrupted: 'Abgebrochen.',
	error: 'Fehler',
	warning: 'Warnung',
	validateSummary: '{0} Datei(en) geprüft: {1} Fehler, {2} Warnung(en).',
	validateClean: '{0} Datei(en) geprüft: keine Probleme.',
	validateNothing: 'Keine Datenschmiede-Dateien unter „{0}“.',
	codeChecksFailed: 'Der Code der Generatoren ließ sich mit „{0}“ nicht prüfen.',
};

/** The texts for a language code; English for any language without a catalog. */
export function getCliStrings(language: string): CliStrings {
	return language.toLowerCase().split(/[-_]/)[0] === 'de' ? de : en;
}
