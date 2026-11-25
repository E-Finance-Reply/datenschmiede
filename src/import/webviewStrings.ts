/**
 * Texts of the import review (media/import.js), in the language of the VS Code
 * interface. Messages that come as a code — the notes of a draft, the problems
 * and warnings of a plan — are looked up in `notes` and `messages`; `{0}` is
 * the detail the code carries (a name).
 */
export interface ImportWebviewStrings {
	title: string;
	/** What the draft was read from, by ImportSource. */
	sources: Record<string, string>;
	/** Subtitle: `{0}` = source, `{1}` = what was read (a file name, a dialect). */
	sourceLine: string;
	sourceNotesTitle: string;

	targetTitle: string;
	baseFolderLabel: string;
	baseFolderPlaceholder: string;
	browse: string;
	schemaFolders: string;
	fileTypeLabel: string;
	fileTypes: Record<string, string>;
	sqlDialectLabel: string;
	sqlDialects: Record<string, string>;
	nullableLabel: string;
	nullableHint: string;
	createProject: string;
	projectNameLabel: string;
	projectNamePlaceholder: string;

	/** `{0}` = ticked, `{1}` = all. */
	tablesTitle: string;
	selectAll: string;
	selectNone: string;
	includeTable: string;
	schemaPlaceholder: string;
	namePlaceholder: string;
	recordsLabel: string;
	recordsPerParentLabel: string;
	/** `{0}` = number of columns. */
	columnsToggle: string;
	/** `{0}` = name in the source. */
	fromSource: string;
	/** `{0}` = path. */
	targetNew: string;
	targetReplace: string;
	/** `{0}` = path of the existing file. */
	overwriteLabel: string;
	notImported: string;

	colName: string;
	colType: string;
	colSourceType: string;
	colPk: string;
	colPkTitle: string;
	colFk: string;
	colFkTitle: string;
	colUnique: string;
	colUniqueTitle: string;
	colNull: string;
	colNullTitle: string;
	colGenerator: string;
	colNotes: string;
	includeColumn: string;
	generatorDefault: string;
	generatorForeignKey: string;
	/** `{0}` = list name. */
	generatorLookup: string;
	nullableYes: string;
	nullableNo: string;

	listsTitle: string;
	listsHint: string;
	acceptAllLists: string;
	includeList: string;
	listNameLabel: string;
	/** `{0}` = table, `{1}` = column. */
	listFor: string;
	/** `{0}` = file name. */
	listContainsValues: string;
	/** `{0}` = number of values. */
	listValuesToggle: string;
	listValueHeader: string;
	listCountHeader: string;
	/** `{0}` = number of records. */
	listOther: string;

	problemsTitle: string;
	warningsTitle: string;
	/** Lead-in of the line that says what the import writes; the parts below follow it. */
	summary: string;
	/** `{0}` = number of tables. */
	summaryTables: string;
	/** `{0}` = number of lists. */
	summaryLists: string;
	/** `{0}` = project path. */
	summaryProject: string;
	/** `{0}` = number of files. */
	summaryReplaces: string;
	importButton: string;
	cancelButton: string;

	notes: Record<string, string>;
	messages: Record<string, string>;
}

const en: ImportWebviewStrings = {
	title: 'Import Tables',
	sources: {
		ddl: 'SQL script',
		bigquery: 'BigQuery schema export',
		csv: 'Header of data files',
		profile: 'Profile of data files',
	},
	sourceLine: '{0} · {1}',
	sourceNotesTitle: 'About the source',

	targetTitle: 'Target',
	baseFolderLabel: 'Folder',
	baseFolderPlaceholder: 'the workspace folder itself',
	browse: 'Browse…',
	schemaFolders: 'Sort into folders: tables/<schema>/<name>.td and lookups/<name>.lkp',
	fileTypeLabel: 'File type of the tables',
	fileTypes: { source: 'As the source suggests', csv: 'CSV', xlsx: 'Excel', json: 'JSON', sql: 'SQL script', parquet: 'Parquet' },
	sqlDialectLabel: 'SQL dialect',
	sqlDialects: { ansi: 'Standard SQL', bigquery: 'BigQuery', postgres: 'PostgreSQL', sqlserver: 'SQL Server', mysql: 'MySQL / MariaDB' },
	nullableLabel: 'Empty share of nullable columns (%)',
	nullableHint: 'The source says which columns may be empty, not how often they are. Without a value they are always filled.',
	createProject: 'Create a test data project with these tables',
	projectNameLabel: 'Project name',
	projectNamePlaceholder: 'e.g. Shop',

	tablesTitle: 'Tables ({0} of {1})',
	selectAll: 'All',
	selectNone: 'None',
	includeTable: 'Import this table',
	schemaPlaceholder: 'schema',
	namePlaceholder: 'name',
	recordsLabel: 'Records',
	recordsPerParentLabel: 'Records per parent',
	columnsToggle: '{0} columns',
	fromSource: 'from {0}',
	targetNew: 'New file: {0}',
	targetReplace: 'Replaces {0}',
	overwriteLabel: 'Replace the existing table in {0}',
	notImported: 'Not imported',

	colName: 'Name',
	colType: 'Type',
	colSourceType: 'In the source',
	colPk: 'PK',
	colPkTitle: 'Primary key',
	colFk: 'FK',
	colFkTitle: 'Foreign key',
	colUnique: 'UQ',
	colUniqueTitle: 'Values must be unique',
	colNull: 'Empty %',
	colNullTitle: 'Share of records without a value',
	colGenerator: 'Generator',
	colNotes: 'Notes',
	includeColumn: 'Import this column',
	generatorDefault: 'Default of the type',
	generatorForeignKey: 'Foreign key',
	generatorLookup: 'List {0}',
	nullableYes: 'may be empty',
	nullableNo: 'never empty',

	listsTitle: 'Proposed lookup lists',
	listsHint:
		'These lists hold values from the files that were profiled — the only place where real values would reach the workspace. A list is written only if you tick it; until then its column gets a generator that invents values.',
	acceptAllLists: 'Use all lists',
	includeList: 'Use this list',
	listNameLabel: 'Name of the list',
	listFor: 'for {0}.{1}',
	listContainsValues: 'contains values from {0}',
	listValuesToggle: '{0} values',
	listValueHeader: 'Value',
	listCountHeader: 'Occurrences',
	listOther: 'Records with rarer values, which are not part of the list: {0}',

	problemsTitle: 'To be settled before the import',
	warningsTitle: 'Good to know',
	summary: 'The import writes:',
	summaryTables: 'tables: {0}',
	summaryLists: 'lookup lists: {0}',
	summaryProject: 'project: {0}',
	summaryReplaces: 'replaces existing files: {0}',
	importButton: 'Import',
	cancelButton: 'Cancel',

	notes: {
		'type-binary': 'Binary data in the source ({0}); generated as text.',
		'type-geography': 'Geodata in the source ({0}); generated as text.',
		'type-interval': 'An interval or range in the source ({0}); generated as text.',
		'type-rowversion': 'A row version the database maintains itself ({0}).',
		'type-array': 'A list of values in the source ({0}); generated as JSON text.',
		'type-struct': 'A nested record in the source ({0}); generated as JSON text.',
		'type-unknown': 'Type {0} is not known; taken as text.',
		'identity': 'Counted up by the database.',
		'enum': 'The values come from the type definition.',
		'composite-fk': 'Part of a foreign key over several columns ({0}); it takes the value of the record the first column points at.',
		'fk-no-column': 'The source does not say which column of {0} is referenced.',
		'self-reference': 'Refers to its own table: a hierarchy. Its empty share is the share of records at the top.',
		'flattened': 'Field {0} of a nested column.',
		'renamed': 'Called {0} in the source.',
		'range-rounded': 'The range of values is rounded outward.',
		'constant': 'Holds the same value in every record.',
		'distinct-capped': 'More different values than were counted.',
		'fk-candidate': '{0} % of its values exist in the referenced column.',
		'fk-approximate': 'Compared on a sample only.',
		'sampled': 'Profiled on the first {0} rows.',
		'nested-json': 'Has nested fields: written as JSON Lines with the same structure.',
	},
	messages: {
		'base-folder-invalid': '"{0}" is not a folder below the workspace folder.',
		'table-without-name': 'The table from {0} has no name.',
		'table-twice': 'Table {0} is in the import twice.',
		'table-without-columns': 'Table {0} has no column left.',
		'column-twice': 'Column {0} exists twice.',
		'table-exists': 'A table {0} already exists in the workspace: rename this one, replace the existing file, or leave the table out.',
		'lookup-without-name': 'The list has no name.',
		'lookup-exists': 'A lookup list {0} already exists in the workspace: rename this one or leave it out.',
		'lookup-twice': 'The name {0} is used by two lists.',
		'project-without-name': 'The project has no name.',
		'project-exists': 'The project file {0} already exists.',
		'nothing-selected': 'Nothing is ticked.',
		'fk-target-missing': 'Foreign key {0}: that table is neither part of the import nor in the workspace.',
		'skipped-statements': '{0} statements of the script define no table and were skipped.',
		'table-from-query': 'Table {0} is created from a query or another table; the script does not list its columns.',
		'unknown-table': 'A statement changes table {0}, which the script does not create.',
		'no-columns': 'Table {0} has no columns that could be read.',
		'unparsed-column': 'A column of {0} could not be read and was left out.',
		'too-large': 'The script is too large to be read.',
		'profile-warning': '{0}',
		'file-unreadable': 'Could not be read: {0}',
		'no-tables': 'The source contains no table definition.',
		'export-no-keys': 'The export has no key columns: primary and foreign keys are missing. The query of "Copy BigQuery Schema Query" includes them.',
		'export-unknown': 'The file is no export this import recognises ({0}).',
		'empty-file': '{0} has no header line.',
	},
};

const de: ImportWebviewStrings = {
	title: 'Tabellen importieren',
	sources: {
		ddl: 'SQL-Skript',
		bigquery: 'BigQuery-Schemaexport',
		csv: 'Kopfzeile von Datendateien',
		profile: 'Profil von Datendateien',
	},
	sourceLine: '{0} · {1}',
	sourceNotesTitle: 'Zur Quelle',

	targetTitle: 'Ziel',
	baseFolderLabel: 'Ordner',
	baseFolderPlaceholder: 'der Workspace-Ordner selbst',
	browse: 'Durchsuchen…',
	schemaFolders: 'In Ordner einsortieren: tables/<Schema>/<Name>.td und lookups/<Name>.lkp',
	fileTypeLabel: 'Dateityp der Tabellen',
	fileTypes: { source: 'Wie die Quelle nahelegt', csv: 'CSV', xlsx: 'Excel', json: 'JSON', sql: 'SQL-Skript', parquet: 'Parquet' },
	sqlDialectLabel: 'SQL-Dialekt',
	sqlDialects: { ansi: 'Standard-SQL', bigquery: 'BigQuery', postgres: 'PostgreSQL', sqlserver: 'SQL Server', mysql: 'MySQL / MariaDB' },
	nullableLabel: 'Leer-Anteil der Spalten, die leer sein dürfen (%)',
	nullableHint: 'Die Quelle sagt, welche Spalten leer sein dürfen, nicht wie oft sie es sind. Ohne Wert sind sie immer gefüllt.',
	createProject: 'Ein Testdatenprojekt mit diesen Tabellen anlegen',
	projectNameLabel: 'Projektname',
	projectNamePlaceholder: 'z. B. Shop',

	tablesTitle: 'Tabellen ({0} von {1})',
	selectAll: 'Alle',
	selectNone: 'Keine',
	includeTable: 'Diese Tabelle importieren',
	schemaPlaceholder: 'Schema',
	namePlaceholder: 'Name',
	recordsLabel: 'Datensätze',
	recordsPerParentLabel: 'Datensätze je Elternsatz',
	columnsToggle: '{0} Spalten',
	fromSource: 'aus {0}',
	targetNew: 'Neue Datei: {0}',
	targetReplace: 'Ersetzt {0}',
	overwriteLabel: 'Die vorhandene Tabelle in {0} ersetzen',
	notImported: 'Wird nicht importiert',

	colName: 'Name',
	colType: 'Typ',
	colSourceType: 'In der Quelle',
	colPk: 'PK',
	colPkTitle: 'Primärschlüssel',
	colFk: 'FK',
	colFkTitle: 'Fremdschlüssel',
	colUnique: 'UQ',
	colUniqueTitle: 'Werte müssen eindeutig sein',
	colNull: 'Leer %',
	colNullTitle: 'Anteil der Datensätze ohne Wert',
	colGenerator: 'Generator',
	colNotes: 'Hinweise',
	includeColumn: 'Diese Spalte importieren',
	generatorDefault: 'Standard des Typs',
	generatorForeignKey: 'Fremdschlüssel',
	generatorLookup: 'Liste {0}',
	nullableYes: 'darf leer sein',
	nullableNo: 'nie leer',

	listsTitle: 'Vorgeschlagene Nachschlagelisten',
	listsHint:
		'Diese Listen enthalten Werte aus den Dateien, die ausgewertet wurden — die einzige Stelle, an der echte Werte in den Workspace gelangen würden. Eine Liste wird nur geschrieben, wenn sie angehakt ist; bis dahin bekommt ihre Spalte einen Generator, der Werte erfindet.',
	acceptAllLists: 'Alle Listen verwenden',
	includeList: 'Diese Liste verwenden',
	listNameLabel: 'Name der Liste',
	listFor: 'für {0}.{1}',
	listContainsValues: 'enthält Werte aus {0}',
	listValuesToggle: '{0} Werte',
	listValueHeader: 'Wert',
	listCountHeader: 'Vorkommen',
	listOther: 'Datensätze mit selteneren Werten, die nicht zur Liste gehören: {0}',

	problemsTitle: 'Vor dem Import zu klären',
	warningsTitle: 'Gut zu wissen',
	summary: 'Der Import schreibt:',
	summaryTables: 'Tabellen: {0}',
	summaryLists: 'Nachschlagelisten: {0}',
	summaryProject: 'Projekt: {0}',
	summaryReplaces: 'ersetzt vorhandene Dateien: {0}',
	importButton: 'Importieren',
	cancelButton: 'Abbrechen',

	notes: {
		'type-binary': 'Binärdaten in der Quelle ({0}); werden als Text erzeugt.',
		'type-geography': 'Geodaten in der Quelle ({0}); werden als Text erzeugt.',
		'type-interval': 'Ein Intervall oder Bereich in der Quelle ({0}); wird als Text erzeugt.',
		'type-rowversion': 'Eine Zeilenversion, die die Datenbank selbst pflegt ({0}).',
		'type-array': 'Eine Werteliste in der Quelle ({0}); wird als JSON-Text erzeugt.',
		'type-struct': 'Ein verschachtelter Datensatz in der Quelle ({0}); wird als JSON-Text erzeugt.',
		'type-unknown': 'Der Typ {0} ist nicht bekannt; als Text übernommen.',
		'identity': 'Wird von der Datenbank hochgezählt.',
		'enum': 'Die Werte stammen aus der Typdefinition.',
		'composite-fk': 'Teil eines Fremdschlüssels über mehrere Spalten ({0}); übernimmt den Wert des Datensatzes, auf den die erste Spalte zeigt.',
		'fk-no-column': 'Die Quelle sagt nicht, welche Spalte von {0} gemeint ist.',
		'self-reference': 'Verweist auf die eigene Tabelle: eine Hierarchie. Ihr Leer-Anteil ist der Anteil der Datensätze an der Spitze.',
		'flattened': 'Feld {0} einer verschachtelten Spalte.',
		'renamed': 'Heißt in der Quelle {0}.',
		'range-rounded': 'Der Wertebereich ist nach außen gerundet.',
		'constant': 'Enthält in jedem Datensatz denselben Wert.',
		'distinct-capped': 'Mehr verschiedene Werte, als gezählt wurden.',
		'fk-candidate': '{0} % ihrer Werte kommen in der Zielspalte vor.',
		'fk-approximate': 'Nur an einer Stichprobe verglichen.',
		'sampled': 'An den ersten {0} Zeilen ausgewertet.',
		'nested-json': 'Hat verschachtelte Felder: wird als JSON Lines mit derselben Struktur geschrieben.',
	},
	messages: {
		'base-folder-invalid': '„{0}“ ist kein Ordner unterhalb des Workspace-Ordners.',
		'table-without-name': 'Die Tabelle aus {0} hat keinen Namen.',
		'table-twice': 'Die Tabelle {0} kommt im Import zweimal vor.',
		'table-without-columns': 'Die Tabelle {0} hat keine Spalte mehr.',
		'column-twice': 'Die Spalte {0} gibt es zweimal.',
		'table-exists': 'Eine Tabelle {0} gibt es im Workspace schon: diese umbenennen, die vorhandene Datei ersetzen oder die Tabelle weglassen.',
		'lookup-without-name': 'Die Liste hat keinen Namen.',
		'lookup-exists': 'Eine Nachschlageliste {0} gibt es im Workspace schon: diese umbenennen oder weglassen.',
		'lookup-twice': 'Den Namen {0} tragen zwei Listen.',
		'project-without-name': 'Das Projekt hat keinen Namen.',
		'project-exists': 'Die Projektdatei {0} gibt es schon.',
		'nothing-selected': 'Es ist nichts angehakt.',
		'fk-target-missing': 'Fremdschlüssel {0}: diese Tabelle gehört weder zum Import, noch liegt sie im Workspace.',
		'skipped-statements': '{0} Anweisungen des Skripts definieren keine Tabelle und wurden übersprungen.',
		'table-from-query': 'Die Tabelle {0} entsteht aus einer Abfrage oder einer anderen Tabelle; ihre Spalten stehen nicht im Skript.',
		'unknown-table': 'Eine Anweisung ändert die Tabelle {0}, die das Skript nicht anlegt.',
		'no-columns': 'Die Tabelle {0} hat keine lesbaren Spalten.',
		'unparsed-column': 'Eine Spalte von {0} ließ sich nicht lesen und fehlt.',
		'too-large': 'Das Skript ist zu groß, um gelesen zu werden.',
		'profile-warning': '{0}',
		'file-unreadable': 'Nicht lesbar: {0}',
		'no-tables': 'Die Quelle enthält keine Tabellendefinition.',
		'export-no-keys': 'Der Export enthält keine Schlüsselspalten: Primär- und Fremdschlüssel fehlen. Die Abfrage aus „BigQuery-Schemaabfrage kopieren“ liefert sie mit.',
		'export-unknown': 'Die Datei ist kein Export, den dieser Import kennt ({0}).',
		'empty-file': '{0} hat keine Kopfzeile.',
	},
};

/** The texts for a VS Code display language (`vscode.env.language`); English for any language without a catalog. */
export function getImportWebviewStrings(vscodeLanguage: string): ImportWebviewStrings {
	return vscodeLanguage.toLowerCase().split('-')[0] === 'de' ? de : en;
}
