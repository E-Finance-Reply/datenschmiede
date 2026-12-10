import { ProjectWebviewStrings, getProjectWebviewStrings } from '../project/webviewStrings';

/**
 * Translated texts for the chain editor webview — the counterpart to
 * project/webviewStrings.ts for .tdchain files. For the same reason (no
 * `vscode.l10n` inside a webview) the extension host determines the matching
 * language and sends this ready-made text object once at startup (see
 * chain/editorProvider.ts).
 *
 * The diagram tab is drawn by the code that draws a project's ER diagram
 * (media/diagram.js), which reads its texts from the catalog it is handed —
 * those are taken over from the project's catalog (see DIAGRAM_KEYS), so that
 * the two diagrams cannot come to read differently.
 */

/** The texts media/diagram.js reads, whichever editor it draws for. */
const DIAGRAM_KEYS = [
	'diagramMoveHint',
	'diagramAllColumns',
	'diagramMoreColumns',
	'diagramZoomIn',
	'diagramZoomOut',
	'diagramZoomReset',
	'diagramFit',
	'diagramExport',
	'diagramLegendPk',
	'diagramLegendFk',
	'diagramRecordsTitle',
	'diagramRecordsLastRun',
	'diagramRecordsConfigured',
	'outputFilesPerRecordSuffix',
	'diagramEdgeConditions',
	'diagramEdgeAdditional',
	'diagramEdgeDeferred',
] as const satisfies readonly (keyof ProjectWebviewStrings)[];

type SharedDiagramStrings = Pick<ProjectWebviewStrings, (typeof DIAGRAM_KEYS)[number]>;

/** The texts of the chain editor that are its own. */
interface OwnChainWebviewStrings {
	/** Tab of the form; its label carries the number of steps. */
	tabChain: string;
	tabDiagram: string;

	fieldNameLabel: string;
	/** Placeholder of the name: what the chain is called without one; `{0}` = the file name without its extension. */
	fieldNamePlaceholder: string;
	/** Under the name: what it is for. */
	fieldNameHint: string;
	fieldDescriptionLabel: string;
	fieldDescriptionPlaceholder: string;

	/** Heading and introduction of the steps. */
	stepsTitle: string;
	stepsIntro: string;
	/** Shown while the workspace has no table a step could name. */
	noTablesText: string;
	/** Accessible name of one step, and what its box in the diagram is marked with; `{0}` = its number. */
	stepLabel: string;
	stepAddButton: string;
	stepRemoveLabel: string;
	/** Accessible name of a step's table select, and its empty option. */
	tableLabel: string;
	tableEmptyOption: string;
	/** Appended to a table, column or foreign key that is stored but not on offer (any more). */
	notAvailableSuffix: string;
	/** Appended to a table that gets one record per row of a lookup list — a chain cannot create a record in it. */
	tableLookupLedSuffix: string;
	/** Text before the select of the foreign key that joins a step to the one before, and that select's empty option. */
	linkLabel: string;
	linkEmptyOption: string;
	/** Shown in place of the select's options when no foreign key joins the tables of the two steps. */
	linkNoneText: string;
	conditionsLabel: string;
	conditionAddButton: string;
	conditionRemoveLabel: string;
	conditionColumnLabel: string;
	conditionColumnEmptyOption: string;
	conditionOperatorLabel: string;
	conditionValueLabel: string;
	/** Placeholder of a value that may stay empty (`=`, `!=`): empty asks for records without a value. */
	conditionEmptyPlaceholder: string;
	/** Placeholder of the value of `in`: a comma-separated list. */
	conditionListPlaceholder: string;

	/** Empty diagram tab — no step names a table yet. */
	diagramEmptyText: string;
	/** Hint on the right of the diagram legend: clicking a box opens the `.td` file of the step's table. */
	diagramOpenHint: string;
	/** Accessible name of the diagram view (the focusable window onto the drawing). */
	diagramViewLabel: string;
	diagramAllColumnsTitle: string;

	errorTitle: string;
	errorBody: string;
	errorHint: string;
}

export type ChainWebviewStrings = SharedDiagramStrings & OwnChainWebviewStrings;

const en: OwnChainWebviewStrings = {
	tabChain: 'Chain',
	tabDiagram: 'Diagram',

	fieldNameLabel: 'Name',
	fieldNamePlaceholder: '{0} (the file name)',
	fieldNameHint: 'Projects select the chain by this name.',
	fieldDescriptionLabel: 'Description',
	fieldDescriptionPlaceholder: 'Which records belong together here, and what for? Supports Markdown.',

	stepsTitle: 'Steps',
	stepsIntro:
		'A run creates one record per step: it meets the conditions of that step and is linked to exactly the records of the steps next to it. How often the chain is created is set in the project that selects it (Chains tab).',
	noTablesText: 'There are no tables in this workspace yet — a step names one of them.',
	stepLabel: 'Step {0}',
	stepAddButton: 'Add step',
	stepRemoveLabel: 'Remove step',
	tableLabel: 'Table',
	tableEmptyOption: '— select table —',
	notAvailableSuffix: ' (not available)',
	tableLookupLedSuffix: ' (led by a lookup list)',
	linkLabel: 'linked via',
	linkEmptyOption: '— select foreign key —',
	linkNoneText: 'No foreign key joins these two tables.',
	conditionsLabel: 'Conditions',
	conditionAddButton: 'Add condition',
	conditionRemoveLabel: 'Remove condition',
	conditionColumnLabel: 'Column',
	conditionColumnEmptyOption: '— select column —',
	conditionOperatorLabel: 'Comparison',
	conditionValueLabel: 'Value',
	conditionEmptyPlaceholder: 'empty: without a value',
	conditionListPlaceholder: 'a, b, c',

	diagramEmptyText: 'No step names a table yet — add steps on the Chain tab.',
	diagramOpenHint: 'Click a step to open the definition of its table',
	diagramViewLabel: 'Diagram of the chain. Arrow keys move the view, plus and minus zoom, 0 shows it at 100 %, F fits it.',
	diagramAllColumnsTitle: 'Show all columns of the tables, not only the ones the chain is about',

	errorTitle: 'Unable to display file',
	errorBody: 'This .tdchain file contains invalid TOML and cannot be shown in the visual editor.',
	errorHint: 'Use "Reopen Editor With…" (right-click the tab) to open it as text and fix the error.',
};

const de: OwnChainWebviewStrings = {
	tabChain: 'Kette',
	tabDiagram: 'Diagramm',

	fieldNameLabel: 'Name',
	fieldNamePlaceholder: '{0} (der Dateiname)',
	fieldNameHint: 'Unter diesem Namen wählen Projekte die Kette aus.',
	fieldDescriptionLabel: 'Beschreibung',
	fieldDescriptionPlaceholder: 'Welche Datensätze gehören hier zusammen, und wofür? Markdown wird unterstützt.',

	stepsTitle: 'Schritte',
	stepsIntro:
		'Ein Lauf erzeugt je Schritt einen Datensatz: Er erfüllt die Bedingungen dieses Schritts und ist genau mit den Datensätzen der benachbarten Schritte verknüpft. Wie oft die Kette erzeugt wird, legt das Projekt fest, das sie auswählt (Tab „Ketten“).',
	noTablesText: 'In diesem Workspace gibt es noch keine Tabellen — ein Schritt nennt eine von ihnen.',
	stepLabel: 'Schritt {0}',
	stepAddButton: 'Schritt hinzufügen',
	stepRemoveLabel: 'Schritt entfernen',
	tableLabel: 'Tabelle',
	tableEmptyOption: '— Tabelle wählen —',
	notAvailableSuffix: ' (nicht verfügbar)',
	tableLookupLedSuffix: ' (von einer Nachschlageliste geführt)',
	linkLabel: 'verknüpft über',
	linkEmptyOption: '— Fremdschlüssel wählen —',
	linkNoneText: 'Kein Fremdschlüssel verbindet diese beiden Tabellen.',
	conditionsLabel: 'Bedingungen',
	conditionAddButton: 'Bedingung hinzufügen',
	conditionRemoveLabel: 'Bedingung entfernen',
	conditionColumnLabel: 'Spalte',
	conditionColumnEmptyOption: '— Spalte wählen —',
	conditionOperatorLabel: 'Vergleich',
	conditionValueLabel: 'Wert',
	conditionEmptyPlaceholder: 'leer: ohne Wert',
	conditionListPlaceholder: 'a, b, c',

	diagramEmptyText: 'Noch kein Schritt nennt eine Tabelle — Schritte im Tab „Kette“ hinzufügen.',
	diagramOpenHint: 'Klick auf einen Schritt öffnet die Definition seiner Tabelle',
	diagramViewLabel: 'Diagramm der Kette. Pfeiltasten verschieben die Ansicht, Plus und Minus zoomen, 0 zeigt sie in 100 %, F passt sie ein.',
	diagramAllColumnsTitle: 'Alle Spalten der Tabellen zeigen, nicht nur die, um die es in der Kette geht',

	errorTitle: 'Datei kann nicht angezeigt werden',
	errorBody: 'Diese .tdchain-Datei enthält kein gültiges TOML und kann im visuellen Editor nicht dargestellt werden.',
	errorHint: 'Über „Reopen Editor With…“ (Rechtsklick auf den Tab) lässt sich die Datei als Text öffnen und der Fehler beheben.',
};

const CATALOG: Record<string, OwnChainWebviewStrings> = { en, de };

/** Picks the text catalog matching VS Code's display language (`vscode.env.language`). */
export function getChainWebviewStrings(vscodeLanguage: string): ChainWebviewStrings {
	const lang = vscodeLanguage.toLowerCase().split('-')[0];
	const project = getProjectWebviewStrings(vscodeLanguage);
	const shared = Object.fromEntries(DIAGRAM_KEYS.map((key) => [key, project[key]])) as SharedDiagramStrings;
	return { ...shared, ...(CATALOG[lang] ?? en) };
}
