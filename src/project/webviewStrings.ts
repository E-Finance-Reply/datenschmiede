/**
 * Translated texts for the project editor webview — the counterpart to
 * table/webviewStrings.ts for .tdproject files. For the same reason (no
 * `vscode.l10n` inside a webview) the extension host determines the matching
 * language and sends this ready-made text object once at startup (see
 * project/editorProvider.ts).
 */
export interface ProjectWebviewStrings {
	tabOverview: string;
	tabTables: string;
	/** Tab of the chains of linked records (see Chain in project/model.ts); its label carries their number. */
	tabChains: string;
	tabDiagram: string;

	/** Empty diagram tab — no tables selected yet. */
	diagramEmptyText: string;
	/** Hint on the right of the diagram legend: clicking a box opens the `.td` file. */
	diagramOpenHint: string;
	/** Second half of the legend hint: how the view is moved and zoomed. */
	diagramMoveHint: string;
	/** Accessible name of the diagram view (the focusable window onto the drawing). */
	diagramViewLabel: string;
	/** Toggle in the diagram bar: boxes list every column instead of the key columns only. */
	diagramAllColumns: string;
	diagramAllColumnsTitle: string;
	/** Closing row of a box that does not list every column; `{0}` = number of columns left out. */
	diagramMoreColumns: string;
	diagramZoomIn: string;
	diagramZoomOut: string;
	/** Tooltip of the zoom level in the diagram bar; a click shows the diagram at its natural size. */
	diagramZoomReset: string;
	diagramFit: string;
	diagramExport: string;
	diagramLegendPk: string;
	diagramLegendFk: string;
	/** Tooltip of the record counter in the box header (without a previous run: the estimated/configured count). */
	diagramRecordsTitle: string;
	/** Tooltip line of the counter showing the real count; `{0}` = count, `{1}` = time of the run. */
	diagramRecordsLastRun: string;
	/** Tooltip line showing the configured value below the real count; `{0}` = configured value. */
	diagramRecordsConfigured: string;

	fieldNameLabel: string;
	fieldNamePlaceholder: string;
	fieldDescriptionLabel: string;
	fieldDescriptionPlaceholder: string;

	/** Card holding the linked interpreter and the requirements file. */
	environmentSectionTitle: string;
	pythonSectionLabel: string;
	pythonNotLinkedText: string;
	pythonUnresolvedText: string;
	pythonBelowMinVersionText: string;
	pythonChangeButton: string;
	pythonLinkButton: string;

	runButtonLabel: string;
	/** Time of the last run, `{0}` = formatted timestamp. */
	generateLastRunText: string;
	/** Column of the file overview showing the last run's real record count. */
	outputFilesColLastRun: string;
	/** Tooltip of that column's values, `{0}` = count, `{1}` = timestamp. */
	outputFilesLastRunTitle: string;
	outputFilesTitle: string;
	outputFilesHint: string;
	outputFilesColTable: string;
	outputFilesColFile: string;
	outputFilesColFileName: string;
	outputFilesColRecords: string;
	/** Suffix after a referenced table's record count; `{0}` = referenced table. */
	outputFilesPerRecordSuffix: string;
	/** Tooltip line of a diagram edge whose foreign key has conditions; `{0}` = the conditions. */
	diagramEdgeConditions: string;
	/** Tooltip line below it: `{0}` records that meet the conditions are added to table `{1}`. */
	diagramEdgeAdditional: string;
	/** Tooltip line of a diagram edge whose foreign key is filled in afterwards. */
	diagramEdgeDeferred: string;
	/** Shown instead of a file name for the temporary file type, which writes no file. */
	outputFilesTemporaryText: string;
	outputFilesEmptyText: string;

	/** requirements.txt with the extra Python packages this project's generators need. */
	requirementsLabel: string;
	requirementsHint: string;
	requirementsPlaceholder: string;
	requirementsBrowseLabel: string;
	requirementsClearLabel: string;

	/** Seed and reference date: what makes a run repeatable. */
	seedLabel: string;
	seedPlaceholder: string;
	seedInvalidError: string;
	seedClearLabel: string;
	referenceDateLabel: string;
	referenceDatePlaceholder: string;
	referenceDateInvalidError: string;
	referenceDateClearLabel: string;
	repeatHint: string;
	/** What the last run generated from; `{0}` = seed, `{1}` = reference date. */
	lastRunOriginText: string;
	lastRunOriginAdoptButton: string;

	outputPathLabel: string;
	outputPathPlaceholder: string;
	outputPathHint: string;
	outputPathBrowseLabel: string;
	outputAddVariableButton: string;
	outputVariableGroupLabel: string;
	/** Display names of the `{…}` variables — the same labels as in the table editor (see table/webviewStrings.ts). */
	outputVarDate: string;
	outputVarTime: string;
	outputVarDatetime: string;
	outputVarTimestamp: string;
	outputVarSchema: string;
	outputVarTable: string;
	outputVarRecords: string;
	outputVarProject: string;

	tablesSearchPlaceholder: string;
	/** Shared: clear a search field, and reset manually dragged grid column widths. */
	searchClearLabel: string;
	autoSizeColumnsLabel: string;
	tablesColHeaderTable: string;
	tablesColHeaderPath: string;
	tablesColHeaderRecords: string;
	/** Placeholder of a primary table's records field — a fixed number, no range. */
	tablesRecordsPlaceholder: string;
	/** Placeholder of a referenced (secondary) table's records field — a number or a range. */
	tablesRecordsRangePlaceholder: string;
	tablesRecordsRequiredError: string;
	/** Error text for an invalid value in a referenced table's records field (neither a number nor a range). */
	tablesRecordsInvalidError: string;
	/** Tooltip of the icon in front of a primary table's records field (no outgoing foreign key). */
	tablesPrimaryIconTooltip: string;
	/**
	 * Tooltip of the icon in front of a referenced (secondary) table's records
	 * field; `{0}` = referenced table, substituted by the webview with a simple
	 * replace.
	 */
	tablesReferencedIconTooltip: string;
	/**
	 * Tooltip of the icon in front of a lookup-driven table, whose record count
	 * the leading list decides; `{0}` = list name.
	 */
	tablesLookupIconTooltip: string;
	/** Shown instead of the records field for a lookup-driven table; `{0}` = list name. */
	tablesLookupDrivenText: string;
	tablesMissingFileText: string;
	tablesInvalidTitle: string;
	tablesOpenFileLabel: string;
	tablesLockedTooltip: string;
	tablesExpandGroupTitle: string;
	tablesCollapseGroupTitle: string;
	/** Context menu of a namespace node (see showGroupContextMenu in media/project.js). */
	tablesMenuSelectAll: string;
	tablesMenuDeselectAll: string;
	tablesMenuExpandAll: string;
	tablesMenuCollapseAll: string;

	tablesEmptyStateText: string;
	tablesEmptyStateHint: string;
	tablesNoMatchesText: string;

	/** Heading and introduction of the chains tab. */
	chainsTitle: string;
	chainsIntro: string;
	/** Shown instead of the cards while the project has no chain. */
	chainsEmptyText: string;
	/** Shown while the project lists no table a step could name. */
	chainsNoTablesText: string;
	chainAddButton: string;
	chainRemoveLabel: string;
	chainNameLabel: string;
	chainNamePlaceholder: string;
	/** How many such chains a run creates. */
	chainCountLabel: string;
	chainCountPlaceholder: string;
	chainCountTitle: string;
	/** Accessible name of one step; `{0}` = its number. */
	chainStepLabel: string;
	chainStepAddButton: string;
	chainStepRemoveLabel: string;
	/** Accessible name of a step's table select, and its empty option. */
	chainTableLabel: string;
	chainTableEmptyOption: string;
	/** Appended to a table, column or foreign key that is stored but not on offer (any more). */
	chainNotAvailableSuffix: string;
	/** Appended to a table that gets one record per row of a lookup list — a chain cannot create a record in it. */
	chainTableLookupLedSuffix: string;
	/** Text before the select of the foreign key that joins a step to the one before, and that select's empty option. */
	chainLinkLabel: string;
	chainLinkEmptyOption: string;
	/** Shown in place of the select's options when no foreign key joins the tables of the two steps. */
	chainLinkNoneText: string;
	chainConditionsLabel: string;
	chainConditionAddButton: string;
	chainConditionRemoveLabel: string;
	chainConditionColumnLabel: string;
	chainConditionColumnEmptyOption: string;
	chainConditionOperatorLabel: string;
	chainConditionValueLabel: string;
	/** Placeholder of a value that may stay empty (`=`, `!=`): empty asks for records without a value. */
	chainConditionEmptyPlaceholder: string;
	/** Placeholder of the value of `in`: a comma-separated list. */
	chainConditionListPlaceholder: string;

	errorTitle: string;
	errorBody: string;
	errorHint: string;
}

const en: ProjectWebviewStrings = {
	tabOverview: 'Overview',
	tabTables: 'Tables',
	tabChains: 'Chains',
	tabDiagram: 'ER Diagram',

	diagramEmptyText: 'No tables selected yet — pick tables in the Tables tab.',
	diagramOpenHint: 'Click a table to open its definition',
	diagramMoveHint: 'drag to move, Ctrl+wheel to zoom',
	diagramViewLabel: 'ER diagram. Arrow keys move the view, plus and minus zoom, 0 shows it at 100 %, F fits it.',
	diagramAllColumns: 'All columns',
	diagramAllColumnsTitle: 'Show all columns of the tables, not only the key columns',
	diagramMoreColumns: '+{0} more',
	diagramZoomIn: 'Zoom in (+)',
	diagramZoomOut: 'Zoom out (-)',
	diagramZoomReset: 'Zoom level; click for 100 % (0)',
	diagramFit: 'Fit the whole diagram into the view (F)',
	diagramExport: 'Save the diagram as an SVG file…',
	diagramLegendPk: 'Primary key',
	diagramLegendFk: 'Foreign key',
	diagramRecordsTitle: 'Records to generate',
	diagramRecordsLastRun: 'Last run: {0} records ({1})',
	diagramRecordsConfigured: 'Configured: {0}',

	fieldNameLabel: 'Name',
	fieldNamePlaceholder: 'e.g. Sales Reporting Demo',
	fieldDescriptionLabel: 'Description',
	fieldDescriptionPlaceholder: 'What is this test data project for? Supports Markdown.',

	environmentSectionTitle: 'Python environment',
	pythonSectionLabel: 'Python Interpreter',
	pythonNotLinkedText: 'No Python interpreter linked yet.',
	pythonUnresolvedText: 'This interpreter could not be found. It may have been removed.',
	pythonBelowMinVersionText: 'This interpreter is older than Python 3.10.',
	pythonChangeButton: 'Change…',
	pythonLinkButton: 'Select Interpreter…',

	runButtonLabel: 'Generate Test Data',
	generateLastRunText: 'Last run: {0}',
	outputFilesColLastRun: 'Last run',
	outputFilesLastRunTitle: '{0} records generated on {1}',
	outputFilesTitle: 'Generated files',
	outputFilesHint:
		'One file per selected table. File name and format are configured in the table editor, the number of records in the Tables tab.',
	outputFilesColTable: 'Table',
	outputFilesColFile: 'Definition',
	outputFilesColFileName: 'File name',
	outputFilesColRecords: 'Records',
	outputFilesPerRecordSuffix: 'per record of {0}',
	diagramEdgeConditions: 'only where {0}',
	diagramEdgeAdditional: '+{0} such records in {1}',
	diagramEdgeDeferred: 'filled in afterwards, once the referenced table exists',
	outputFilesTemporaryText: 'no file — temporary table',
	outputFilesEmptyText: 'No tables selected yet — pick tables in the Tables tab.',

	requirementsLabel: 'Additional Python packages',
	requirementsHint:
		'Path to a requirements.txt with the packages your custom generators import beyond pandas/numpy. Before a run the linked interpreter is checked against it and anything missing is offered for installation — nothing is installed silently.',
	requirementsPlaceholder: 'e.g. requirements.txt',
	requirementsBrowseLabel: 'Select requirements file',
	requirementsClearLabel: 'Remove requirements file',
	seedLabel: 'Seed',
	seedPlaceholder: 'random for every run',
	seedInvalidError: 'Use a whole number, e.g. 42.',
	seedClearLabel: 'Remove seed',
	referenceDateLabel: 'Reference date',
	referenceDatePlaceholder: 'e.g. 2026-01-31 — empty: the moment of the run',
	referenceDateInvalidError: 'Use a date such as 2026-01-31, optionally with a time (2026-01-31 14:30).',
	referenceDateClearLabel: 'Remove reference date',
	repeatHint:
		'With a seed the same project produces the same records again. The reference date is "today" for generated dates that count back from now. Set both to repeat a run on another day.',
	lastRunOriginText: 'The last run used seed {0} and reference date {1}.',
	lastRunOriginAdoptButton: 'Use Both',
	outputPathLabel: 'Output folder',
	outputPathPlaceholder: 'output',
	outputPathHint:
		'Relative to the project file (absolute paths allowed). Combine fixed text with dynamic values — click a tag to remove it. Empty uses "output".',
	outputPathBrowseLabel: 'Choose folder…',
	outputAddVariableButton: 'Add Dynamic Value',
	outputVariableGroupLabel: 'Variables',
	outputVarDate: 'Current date',
	outputVarTime: 'Current time',
	outputVarDatetime: 'Current date + time',
	outputVarTimestamp: 'Unix timestamp',
	outputVarSchema: 'Schema',
	outputVarTable: 'Table name',
	outputVarRecords: 'Number of records',
	outputVarProject: 'Project name',

	tablesSearchPlaceholder: 'Search tables…',
	searchClearLabel: 'Clear search',
	autoSizeColumnsLabel: 'Fit column widths to the content',
	tablesColHeaderTable: 'Table',
	tablesColHeaderPath: 'File',
	tablesColHeaderRecords: 'Records',
	tablesRecordsPlaceholder: 'e.g. 100',
	tablesRecordsRangePlaceholder: 'e.g. 5 or 1..3',
	tablesRecordsRequiredError: 'Enter the number of records to generate.',
	tablesRecordsInvalidError: 'Enter a number (e.g. 5) or a range (e.g. 1..3).',
	tablesPrimaryIconTooltip: 'Primary table — enter the total number of records to generate.',
	tablesReferencedIconTooltip:
		'Referenced table — enter how many records to generate per record of {0}: a number (e.g. 5) or a range (e.g. 1..3).',
	tablesLookupIconTooltip:
		'Led by the lookup list {0} — it generates exactly one record per list row, so there is nothing to enter here.',
	tablesLookupDrivenText: 'from the list {0}',
	tablesMissingFileText: 'File not found — it may have been deleted, renamed, or moved.',
	tablesInvalidTitle: 'This file contains invalid TOML and cannot be selected.',
	tablesOpenFileLabel: 'Open file',
	tablesLockedTooltip: 'Required by another selected table’s foreign key — this table stays included automatically.',
	tablesExpandGroupTitle: 'Expand',
	tablesCollapseGroupTitle: 'Collapse',
	tablesMenuSelectAll: 'Select All',
	tablesMenuDeselectAll: 'Deselect All',
	tablesMenuExpandAll: 'Expand All',
	tablesMenuCollapseAll: 'Collapse All',

	tablesEmptyStateText: 'No .td tables found in this workspace.',
	tablesEmptyStateHint: 'Use "Datenschmiede: New Table…" to create one.',
	tablesNoMatchesText: 'No tables match your search.',

	chainsTitle: 'Link chains',
	chainsIntro:
		'A run creates every chain as often as its count says, on top of the records the tables get anyway: one record per step, which meets the conditions of that step and is linked to exactly the records of the steps next to it.',
	chainsEmptyText: 'This project has no chains yet.',
	chainsNoTablesText: 'Select the tables of the project on the Tables tab first — a step names one of them.',
	chainAddButton: 'Add chain',
	chainRemoveLabel: 'Remove chain',
	chainNameLabel: 'Name',
	chainNamePlaceholder: 'e.g. Private customer with a shipped order',
	chainCountLabel: 'Count',
	chainCountPlaceholder: 'e.g. 25',
	chainCountTitle: 'How many such chains a run creates',
	chainStepLabel: 'Step {0}',
	chainStepAddButton: 'Add step',
	chainStepRemoveLabel: 'Remove step',
	chainTableLabel: 'Table',
	chainTableEmptyOption: '— select table —',
	chainNotAvailableSuffix: ' (not available)',
	chainTableLookupLedSuffix: ' (led by a lookup list)',
	chainLinkLabel: 'linked via',
	chainLinkEmptyOption: '— select foreign key —',
	chainLinkNoneText: 'No foreign key joins these two tables.',
	chainConditionsLabel: 'Conditions',
	chainConditionAddButton: 'Add condition',
	chainConditionRemoveLabel: 'Remove condition',
	chainConditionColumnLabel: 'Column',
	chainConditionColumnEmptyOption: '— select column —',
	chainConditionOperatorLabel: 'Comparison',
	chainConditionValueLabel: 'Value',
	chainConditionEmptyPlaceholder: 'empty: without a value',
	chainConditionListPlaceholder: 'a, b, c',

	errorTitle: 'Unable to display file',
	errorBody: 'This .tdproject file contains invalid TOML and cannot be shown in the visual editor.',
	errorHint: 'Use "Reopen Editor With…" (right-click the tab) to open it as text and fix the error.',
};

const de: ProjectWebviewStrings = {
	tabOverview: 'Übersicht',
	tabTables: 'Tabellen',
	tabChains: 'Ketten',
	tabDiagram: 'ER-Diagramm',

	diagramEmptyText: 'Noch keine Tabellen ausgewählt — Auswahl im Tabellen-Tab.',
	diagramOpenHint: 'Klick auf eine Tabelle öffnet ihre Definition',
	diagramMoveHint: 'ziehen verschiebt, Strg+Mausrad zoomt',
	diagramViewLabel: 'ER-Diagramm. Pfeiltasten verschieben die Ansicht, Plus und Minus zoomen, 0 zeigt sie in 100 %, F passt sie ein.',
	diagramAllColumns: 'Alle Spalten',
	diagramAllColumnsTitle: 'Alle Spalten der Tabellen zeigen, nicht nur die Schlüsselspalten',
	diagramMoreColumns: '+{0} weitere',
	diagramZoomIn: 'Vergrößern (+)',
	diagramZoomOut: 'Verkleinern (-)',
	diagramZoomReset: 'Zoomstufe; Klick für 100 % (0)',
	diagramFit: 'Ganzes Diagramm in die Ansicht einpassen (F)',
	diagramExport: 'Diagramm als SVG-Datei speichern…',
	diagramLegendPk: 'Primärschlüssel',
	diagramLegendFk: 'Fremdschlüssel',
	diagramRecordsTitle: 'Zu erzeugende Datensätze',
	diagramRecordsLastRun: 'Letzter Lauf: {0} Datensätze ({1})',
	diagramRecordsConfigured: 'Konfiguriert: {0}',

	fieldNameLabel: 'Name',
	fieldNamePlaceholder: 'z. B. Demo Vertriebsauswertung',
	fieldDescriptionLabel: 'Beschreibung',
	fieldDescriptionPlaceholder: 'Wofür wird dieses Testdatenprojekt verwendet? Markdown wird unterstützt.',

	environmentSectionTitle: 'Python-Umgebung',
	pythonSectionLabel: 'Python-Interpreter',
	pythonNotLinkedText: 'Noch kein Python-Interpreter verknüpft.',
	pythonUnresolvedText: 'Dieser Interpreter wurde nicht gefunden. Er wurde möglicherweise entfernt.',
	pythonBelowMinVersionText: 'Dieser Interpreter ist älter als Python 3.10.',
	pythonChangeButton: 'Ändern…',
	pythonLinkButton: 'Interpreter auswählen…',

	runButtonLabel: 'Testdaten generieren',
	generateLastRunText: 'Letzter Lauf: {0}',
	outputFilesColLastRun: 'Letzter Lauf',
	outputFilesLastRunTitle: '{0} Datensätze erzeugt am {1}',
	outputFilesTitle: 'Generierte Dateien',
	outputFilesHint:
		'Eine Datei je ausgewählter Tabelle. Dateiname und Format werden im Table Editor konfiguriert, die Datensatzanzahl im Tabellen-Tab.',
	outputFilesColTable: 'Tabelle',
	outputFilesColFile: 'Definition',
	outputFilesColFileName: 'Dateiname',
	outputFilesColRecords: 'Datensätze',
	outputFilesPerRecordSuffix: 'je Datensatz von {0}',
	diagramEdgeConditions: 'nur wo {0}',
	diagramEdgeAdditional: '+{0} solche Datensätze in {1}',
	diagramEdgeDeferred: 'wird nachträglich gefüllt, sobald die referenzierte Tabelle existiert',
	outputFilesTemporaryText: 'keine Datei — temporäre Tabelle',
	outputFilesEmptyText: 'Noch keine Tabellen ausgewählt — Auswahl im Tabellen-Tab.',

	requirementsLabel: 'Zusätzliche Python-Pakete',
	requirementsHint:
		'Pfad zu einer requirements.txt mit den Paketen, die eigene Generatoren über pandas/numpy hinaus importieren. Vor einem Lauf wird der verknüpfte Interpreter dagegen geprüft; Fehlendes wird zur Installation angeboten — installiert wird nichts von allein.',
	requirementsPlaceholder: 'z. B. requirements.txt',
	requirementsBrowseLabel: 'Requirements-Datei auswählen',
	requirementsClearLabel: 'Requirements-Datei entfernen',
	seedLabel: 'Seed',
	seedPlaceholder: 'bei jedem Lauf zufällig',
	seedInvalidError: 'Eine ganze Zahl angeben, z. B. 42.',
	seedClearLabel: 'Seed entfernen',
	referenceDateLabel: 'Stichtag',
	referenceDatePlaceholder: 'z. B. 2026-01-31 — leer: der Zeitpunkt des Laufs',
	referenceDateInvalidError: 'Ein Datum wie 2026-01-31 angeben, auf Wunsch mit Uhrzeit (2026-01-31 14:30).',
	referenceDateClearLabel: 'Stichtag entfernen',
	repeatHint:
		'Mit einem Seed erzeugt dasselbe Projekt wieder dieselben Datensätze. Der Stichtag ist das „Heute“ für erzeugte Datumswerte, die von jetzt aus zurückrechnen. Beides setzen, um einen Lauf an einem anderen Tag zu wiederholen.',
	lastRunOriginText: 'Der letzte Lauf lief mit Seed {0} und Stichtag {1}.',
	lastRunOriginAdoptButton: 'Beide übernehmen',
	outputPathLabel: 'Ausgabeordner',
	outputPathPlaceholder: 'output',
	outputPathHint:
		'Relativ zur Projektdatei (absolute Pfade erlaubt). Fester Text kombiniert mit dynamischen Werten — Klick auf ein Tag entfernt es. Leer verwendet „output“.',
	outputPathBrowseLabel: 'Ordner auswählen…',
	outputAddVariableButton: 'Dynamischen Wert einfügen',
	outputVariableGroupLabel: 'Variablen',
	outputVarDate: 'Aktuelles Datum',
	outputVarTime: 'Aktuelle Uhrzeit',
	outputVarDatetime: 'Aktuelles Datum + Uhrzeit',
	outputVarTimestamp: 'Unix-Zeitstempel',
	outputVarSchema: 'Schema',
	outputVarTable: 'Tabellenname',
	outputVarRecords: 'Datensatzanzahl',
	outputVarProject: 'Projektname',

	tablesSearchPlaceholder: 'Tabellen durchsuchen…',
	searchClearLabel: 'Suche leeren',
	autoSizeColumnsLabel: 'Spaltenbreiten an den Inhalt anpassen',
	tablesColHeaderTable: 'Tabelle',
	tablesColHeaderPath: 'Datei',
	tablesColHeaderRecords: 'Datensätze',
	tablesRecordsPlaceholder: 'z. B. 100',
	tablesRecordsRangePlaceholder: 'z. B. 5 oder 1..3',
	tablesRecordsRequiredError: 'Anzahl zu erzeugender Datensätze eingeben.',
	tablesRecordsInvalidError: 'Zahl (z. B. 5) oder Bereich (z. B. 1..3) eingeben.',
	tablesPrimaryIconTooltip: 'Primäre Tabelle — Gesamtanzahl der zu erzeugenden Datensätze eingeben.',
	tablesReferencedIconTooltip:
		'Referenzierte Tabelle — Anzahl der zu erzeugenden Datensätze je Datensatz von {0} eingeben: Zahl (z. B. 5) oder Bereich (z. B. 1..3).',
	tablesLookupIconTooltip:
		'Wird von der Nachschlageliste {0} geführt — sie erzeugt genau einen Datensatz je Listenzeile, hier ist deshalb nichts einzugeben.',
	tablesLookupDrivenText: 'aus der Liste {0}',
	tablesMissingFileText: 'Datei nicht gefunden — sie wurde möglicherweise gelöscht, umbenannt oder verschoben.',
	tablesInvalidTitle: 'Diese Datei enthält kein gültiges TOML und kann nicht ausgewählt werden.',
	tablesOpenFileLabel: 'Datei öffnen',
	tablesLockedTooltip: 'Wird von einer anderen ausgewählten Tabelle über einen Fremdschlüssel benötigt — bleibt automatisch Teil des Projekts.',
	tablesExpandGroupTitle: 'Aufklappen',
	tablesCollapseGroupTitle: 'Einklappen',
	tablesMenuSelectAll: 'Alle auswählen',
	tablesMenuDeselectAll: 'Alle abwählen',
	tablesMenuExpandAll: 'Alle aufklappen',
	tablesMenuCollapseAll: 'Alle zuklappen',

	tablesEmptyStateText: 'Keine .td-Tabellen in diesem Workspace gefunden.',
	tablesEmptyStateHint: 'Über „Datenschmiede: Neue Tabelle erstellen…“ lässt sich eine anlegen.',
	tablesNoMatchesText: 'Keine Tabellen gefunden.',

	chainsTitle: 'Verknüpfungsketten',
	chainsIntro:
		'Ein Lauf erzeugt jede Kette so oft, wie ihre Anzahl angibt – zusätzlich zu den Datensätzen, die die Tabellen ohnehin erhalten: je Schritt einen Datensatz, der die Bedingungen dieses Schritts erfüllt und genau mit den Datensätzen der benachbarten Schritte verknüpft ist.',
	chainsEmptyText: 'Dieses Projekt hat noch keine Ketten.',
	chainsNoTablesText: 'Wähle zuerst im Tab „Tabellen“ die Tabellen des Projekts aus — ein Schritt nennt eine von ihnen.',
	chainAddButton: 'Kette hinzufügen',
	chainRemoveLabel: 'Kette entfernen',
	chainNameLabel: 'Name',
	chainNamePlaceholder: 'z. B. Privatkunde mit versandter Bestellung',
	chainCountLabel: 'Anzahl',
	chainCountPlaceholder: 'z. B. 25',
	chainCountTitle: 'Wie viele solcher Ketten ein Lauf erzeugt',
	chainStepLabel: 'Schritt {0}',
	chainStepAddButton: 'Schritt hinzufügen',
	chainStepRemoveLabel: 'Schritt entfernen',
	chainTableLabel: 'Tabelle',
	chainTableEmptyOption: '— Tabelle wählen —',
	chainNotAvailableSuffix: ' (nicht verfügbar)',
	chainTableLookupLedSuffix: ' (von einer Nachschlageliste geführt)',
	chainLinkLabel: 'verknüpft über',
	chainLinkEmptyOption: '— Fremdschlüssel wählen —',
	chainLinkNoneText: 'Kein Fremdschlüssel verbindet diese beiden Tabellen.',
	chainConditionsLabel: 'Bedingungen',
	chainConditionAddButton: 'Bedingung hinzufügen',
	chainConditionRemoveLabel: 'Bedingung entfernen',
	chainConditionColumnLabel: 'Spalte',
	chainConditionColumnEmptyOption: '— Spalte wählen —',
	chainConditionOperatorLabel: 'Vergleich',
	chainConditionValueLabel: 'Wert',
	chainConditionEmptyPlaceholder: 'leer: ohne Wert',
	chainConditionListPlaceholder: 'a, b, c',

	errorTitle: 'Datei kann nicht angezeigt werden',
	errorBody: 'Diese .tdproject-Datei enthält kein gültiges TOML und kann im visuellen Editor nicht dargestellt werden.',
	errorHint: 'Über „Reopen Editor With…“ (Rechtsklick auf den Tab) lässt sich die Datei als Text öffnen und der Fehler beheben.',
};

const CATALOG: Record<string, ProjectWebviewStrings> = { en, de };

/** Picks the text catalog matching VS Code's display language (`vscode.env.language`). */
export function getProjectWebviewStrings(vscodeLanguage: string): ProjectWebviewStrings {
	const lang = vscodeLanguage.toLowerCase().split('-')[0];
	return CATALOG[lang] ?? en;
}
