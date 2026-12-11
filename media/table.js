// @ts-check
// Webview script for the table editor. Deliberately kept as a standalone,
// uncompiled script (no bundling needed, no dependencies).
//
// The UI borrows from Oracle SQL Developer for VS Code: tabs (here "Overview" /
// "Columns", plus "Schema"/"Mapping" for the JSON and XML file types), a slim
// bordered toolbar above the grid, and a grid with a row number column, PK/FK
// checkbox columns, columns for the referenced table/column and the generator
// column (picker + parameter dialog). The overview tab additionally holds the
// output settings: the file name as a tag field (dynamic variables as clickable
// tags, similar to Power Automate) and the settings of the selected file type.
(function () {
	'use strict';

	/** @type {{ postMessage: (msg: any) => void }} */
	// eslint-disable-next-line no-undef
	const vscode = acquireVsCodeApi();

	// Shared, stateless building blocks from common.js (loaded before this
	// script, see getHtml in table/editorProvider.ts).
	// eslint-disable-next-line no-undef
	const {
		el,
		bindText,
		debounce,
		markdownToPlainText,
		renderMarkdownText,
		keepTabScroll,
		renderMarkdownField,
		renderTabButton: renderTabButtonCommon,
		renderToolbarButton,
		renderTextField: renderTextFieldCommon,
		renderLabeledMarkdownField,
		renderErrorState,
		variableLabel: variableLabelCommon,
		createDeferredRenderer,
		updateFieldError,
		renderSearchField,
		renderAutoSizeColumnsButton,
		wrapSelectWithChevron,
		populateSelectOptions,
		buildColGroup,
		attachColumnResizeHandle,
		fixColumnWidths,
		showFloatingMenu,
		renderTagField,
	} = window.DatenschmiedeCommon;

	const COLUMN_TYPES = [
		'string',
		'text',
		'integer',
		'float',
		'decimal',
		'boolean',
		'date',
		'datetime',
		'time',
		'uuid',
		'email',
		'json',
	];

	/** Built-in file name variables — the counterpart to FILE_NAME_VARIABLES in src/table/model.ts. */
	const FILE_NAME_VARIABLES = ['date', 'time', 'datetime', 'timestamp', 'schema', 'table', 'records'];

	/**
	 * `hidden` is the eye toggle in the actions column (the row is dimmed): the
	 * column stays visible everywhere in the extension and is generated as usual
	 * during a generator run (usable as an FK source, for example) — it is
	 * merely not written to the output file. Stored as `hidden` in the .td file
	 * (counterpart: Column in the extension host).
	 * @typedef {{id:string,params:Record<string,string>}} GeneratorConfig
	 * @typedef {{column:string,operator:string,value:string,connector?:string}} FkCondition One condition of a relationship on a foreign key (counterpart to FkCondition in src/table/model.ts).
	 * @typedef {{column:string,conditions:FkCondition[],createMissing?:boolean}} RelationKey What a relationship says about one foreign key column (counterpart to RelationKey in src/table/model.ts).
	 * @typedef {{name:string,share:string,keys:RelationKey[]}} Relation One relationship of the table: for all its foreign keys at once, which records each can point at (counterpart to Relation in src/table/model.ts).
	 * @typedef {{name:string,type:string,pk:boolean,fk:boolean,fkTable:string,fkColumn:string,fkDeferred?:boolean,description:string,hidden:boolean,unique:boolean,nullPercent:string,generator?:GeneratorConfig}} Column
	 */
	/** @typedef {{delimiter:string,quoteAll:boolean,decimal:string,dateFormat:string,datetimeFormat:string,includeHeader:boolean,encoding:string,lineEnding:string,nullToken:string,boolTrue:string,boolFalse:string}} CsvOptions */
	/** @typedef {{sheetName:string,startCell:string,includeHeader:boolean,freezeHeader:boolean,autoFilter:boolean,autoFitColumns:boolean,dateFormat:string,datetimeFormat:string}} XlsxOptions */
	/**
	 * One node of the JSON/XML target structure — the counterpart to
	 * StructureNode in src/table/model.ts. Structure (name/kind/valueType) is
	 * edited in the schema tab, the mapping (sourceKind/source) in the mapping
	 * tab; both live on the same node.
	 * @typedef {{name:string,kind:'object'|'array'|'value'|'attribute',valueType:string,sourceKind:'column'|'constant',source:string,children:StructureNode[]}} StructureNode
	 */
	/** @typedef {{rootName:string,indent:number,jsonLines:boolean,asciiOnly:boolean,dateFormat:string,datetimeFormat:string,encoding:string,omitNulls:boolean,nodes:StructureNode[]}} JsonOptions */
	/** @typedef {{rootElement:string,recordElement:string,indent:number,declaration:boolean,dateFormat:string,datetimeFormat:string,encoding:string,nullHandling:string,nodes:StructureNode[]}} XmlOptions */
	/**
	 * One field of a fixed-length record — the counterpart to FixedField in
	 * src/table/model.ts. The fields sit next to each other without a
	 * separator, so order and width alone decide where a value starts.
	 * @typedef {{column:string,width:number,align:'left'|'right',pad:string}} FixedField
	 */
	/** @typedef {{includeHeader:boolean,truncate:boolean,lineEnding:string,dateFormat:string,datetimeFormat:string,decimal:string,encoding:string,fields:FixedField[]}} FixedOptions */
	/** @typedef {{dialect:string,tableName:string,createTable:string,constraints:boolean,batchSize:number,transaction:boolean,lineEnding:string,encoding:string}} SqlOptions */
	/** @typedef {{compression:string,timestampUnit:string,decimalScale:string}} ParquetOptions */
	/** @typedef {{fileName:string,format:string,params:Record<string,string>,csv:CsvOptions,xlsx:XlsxOptions,json:JsonOptions,xml:XmlOptions,fixed:FixedOptions,sql:SqlOptions,parquet:ParquetOptions}} OutputConfig */
	/**
	 * One table of a set operation (counterpart to SetOperand in src/setop/model.ts): how it is combined with the ones
	 * before it, and the column it supplies each result column from, by position.
	 * @typedef {{operation:string,table:string,columns:string[]}} SetOperand
	 */
	/** @typedef {{label:string,columns:{name:string,type:string}[]}} SetTable A table of the workspace as a set operation sees it. */
	/** @typedef {{schema:string,name:string,description:string,drivingLookup:string,columns:Column[],relations?:Relation[],output:OutputConfig,operands?:SetOperand[]}} Table */
	/** @typedef {{label:string,columns:string[],drivingLookup?:string}} TableOption */
	/** @typedef {{name:string,type:string,description:string,choices?:string[],required?:boolean,placeholder?:string,atMost?:string}} GeneratorParameter */
	/** @typedef {{id:string,label:string,description:string,parameters:GeneratorParameter[],displayTemplate?:string,orderedPairs?:[string,string][],custom:boolean,fkOnly:boolean}} GeneratorOption */
	/** @typedef {{name:string,columns:string[]}} LookupOption */
	/** @typedef {import('../src/table/webviewStrings').WebviewStrings} WebviewStrings */

	/** @type {WebviewStrings | null} the strings arrive once via the 'init' message from the extension host */
	let strings = null;
	/** @type {Table} */
	let state = { schema: '', name: '', description: '', drivingLookup: '', columns: [], output: defaultOutput() };
	/** @type {string | null} */
	let parseError = null;
	/** @type {'overview' | 'columns' | 'relations' | 'structure' | 'fixed'} the last two only exist for their file type, the relationships only for a table */
	let activeTab = 'columns';
	/** @type {TableOption[]} Tables in the workspace (label + column names), for FK and generator references */
	let tableOptions = [];
	/** @type {GeneratorOption[]} Available generators (built-in + custom), supplied by the extension host */
	let generatorOptions = [];
	/** @type {LookupOption[]} Lookup lists (.lkp) in the workspace, for lookup parameters */
	let lookupOptions = [];
	/**
	 * Custom file generators (.filegen) in the workspace — they appear in the
	 * file type picker as `custom:<name>` and bring their own extension and
	 * (optionally) a structure tab, and the parameters a table sets in its file
	 * type card.
	 * @type {{name:string,description:string,extension:string,structure:string,parameters?:GeneratorParameter[],orderedPairs?:[string,string][],missing?:boolean}[]}
	 */
	let fileGeneratorOptions = [];
	/**
	 * `true` in the editor of a set operation (`.tdset`), which shares this
	 * webview: the form then holds the result columns as its columns and the
	 * tables it combines as `state.operands` (see the set tab below).
	 */
	let setMode = false;
	/** @type {SetTable[]} The tables of the workspace with the data types of their columns (set operations only). */
	let setTables = [];
	/**
	 * Manually dragged grid column widths (px), per column key. It arrives
	 * initially from the extension host (remembered per machine across all .td
	 * files via globalState, see table/editorProvider.ts) and is sent back there
	 * on every resize. Where an entry is missing, the column keeps sizing itself
	 * to its content.
	 * @type {Record<string, number>}
	 */
	let columnWidths = {};
	/** @type {(() => void) | null} set by renderColumnsTab: computes the final column widths once the table is in the DOM (see render()). */
	let pendingColumnSizing = null;

	/**
	 * Resizable grid columns with their minimum width (px), and the widest the
	 * description gets on its own (see fixColumnWidths) — dragged by hand, it
	 * gets as wide as wanted.
	 */
	const RESIZABLE_COLUMNS = [
		{ key: 'name', minWidth: 140 },
		{ key: 'type', minWidth: 120 },
		{ key: 'desc', minWidth: 180, maxWidth: 600 },
		{ key: 'gen', minWidth: 385 },
	];

	const app = document.getElementById('app');

	/**
	 * Available output file types — the counterpart to OUTPUT_FORMATS in
	 * src/table/model.ts. A proper name carries its `label`; the others name the
	 * catalog text that says what they are (`labelKey`).
	 */
	const OUTPUT_FORMATS = [
		{ value: 'csv', label: 'CSV' },
		{ value: 'xlsx', label: 'Excel (XLSX)' },
		{ value: 'json', label: 'JSON' },
		{ value: 'xml', label: 'XML' },
		{ value: 'fixed', labelKey: 'outputFormatFixed' },
		{ value: 'sql', label: 'SQL' },
		{ value: 'parquet', label: 'Parquet' },
		{ value: 'temp', labelKey: 'outputFormatTemp' },
	];

	/** File extension per format (counterpart to outputExtension in src/table/model.ts). */
	const OUTPUT_EXTENSIONS = { csv: 'csv', xlsx: 'xlsx', json: 'json', xml: 'xml', fixed: 'txt', sql: 'sql', parquet: 'parquet', temp: '' };

	/** Default width of a derived fixed-length field (see FIXED_DEFAULT_WIDTH in src/table/model.ts). */
	const FIXED_DEFAULT_WIDTH = 20;

	/** @returns {OutputConfig} Default output until the extension host sends the real state (counterpart to createDefaultOutput in src/table/model.ts). */
	function defaultOutput() {
		return {
			fileName: '',
			format: 'csv',
			params: {},
			csv: {
				delimiter: ';',
				quoteAll: true,
				decimal: '.',
				dateFormat: '%Y-%m-%d',
				datetimeFormat: '%Y-%m-%d %H:%M:%S',
				includeHeader: true,
				encoding: 'utf-8',
				lineEnding: '',
				nullToken: '',
				boolTrue: 'True',
				boolFalse: 'False',
			},
			xlsx: {
				sheetName: '{table}',
				startCell: 'A1',
				includeHeader: true,
				freezeHeader: true,
				autoFilter: false,
				autoFitColumns: true,
				dateFormat: '%Y-%m-%d',
				datetimeFormat: '%Y-%m-%d %H:%M:%S',
			},
			json: {
				rootName: '',
				indent: 2,
				jsonLines: false,
				asciiOnly: false,
				dateFormat: '%Y-%m-%d',
				datetimeFormat: '%Y-%m-%dT%H:%M:%S',
				encoding: 'utf-8',
				omitNulls: false,
				nodes: [],
			},
			xml: {
				rootElement: 'rows',
				recordElement: 'row',
				indent: 2,
				declaration: true,
				dateFormat: '%Y-%m-%d',
				datetimeFormat: '%Y-%m-%dT%H:%M:%S',
				encoding: 'utf-8',
				nullHandling: 'empty',
				nodes: [],
			},
			fixed: {
				includeHeader: false,
				truncate: true,
				lineEnding: 'lf',
				dateFormat: '%Y%m%d',
				datetimeFormat: '%Y%m%d%H%M%S',
				decimal: '.',
				encoding: 'utf-8',
				fields: [],
			},
			sql: {
				dialect: 'ansi',
				tableName: '',
				createTable: 'none',
				constraints: true,
				batchSize: 0,
				transaction: false,
				lineEnding: 'lf',
				encoding: 'utf-8',
			},
			parquet: { compression: 'snappy', timestampUnit: 'us', decimalScale: '' },
		};
	}

	/**
	 * Currently selected output file type — a built-in one, or `custom:<name>`
	 * pointing at a file generator ('csv' when nothing valid is set).
	 */
	function currentFormat() {
		const format = ((state.output && state.output.format) || 'csv').trim();
		if (format.toLowerCase().startsWith('custom:')) {
			return format;
		}
		const lower = format.toLowerCase();
		return OUTPUT_FORMATS.some((f) => f.value === lower) ? lower : 'csv';
	}

	/** The file generator behind a `custom:<name>` file type, or null. */
	function currentFileGenerator() {
		const format = currentFormat();
		if (!format.toLowerCase().startsWith('custom:')) {
			return null;
		}
		const name = format.slice('custom:'.length).trim();
		return fileGeneratorOptions.find((g) => g.name === name) || { name, description: '', extension: 'txt', structure: 'none', missing: true };
	}

	/**
	 * `true` for the file types that get the structure tab: JSON and XML
	 * directly, and a custom file generator that declares it needs one.
	 */
	function isStructuredFormat() {
		return structureFormat() !== '';
	}

	/** Which structure the current file type uses: 'json', 'xml' or '' for none. */
	function structureFormat() {
		const format = currentFormat();
		if (format === 'json' || format === 'xml') {
			return format;
		}
		const generator = currentFileGenerator();
		const structure = generator ? generator.structure : 'none';
		return structure === 'json' || structure === 'xml' ? structure : '';
	}

	/** File extension the selected format writes ('' for a temporary table). */
	function currentExtension() {
		const generator = currentFileGenerator();
		if (generator) {
			return (generator.extension || 'txt').replace(/^\./, '');
		}
		const format = currentFormat();
		return format in OUTPUT_EXTENSIONS ? OUTPUT_EXTENSIONS[format] : 'csv';
	}

	/**
	 * Fills in output blocks the extension host did not send (a `.td` file that
	 * predates a file type, or a hand-written one) — done ONCE per incoming
	 * state rather than on every access, so the render code can rely on the
	 * objects existing and keep editing them by reference.
	 */
	function normalizeState() {
		const defaults = defaultOutput();
		state.output = Object.assign({}, defaults, state.output || {});
		state.output.csv = Object.assign(defaults.csv, state.output.csv || {});
		state.output.xlsx = Object.assign(defaults.xlsx, state.output.xlsx || {});
		state.output.json = Object.assign(defaults.json, state.output.json || {});
		state.output.xml = Object.assign(defaults.xml, state.output.xml || {});
		state.output.fixed = Object.assign(defaults.fixed, state.output.fixed || {});
		state.output.sql = Object.assign(defaults.sql, state.output.sql || {});
		state.output.parquet = Object.assign(defaults.parquet, state.output.parquet || {});
		state.output.params = Object.assign({}, state.output.params || {});
		if (!Array.isArray(state.output.json.nodes)) {
			state.output.json.nodes = [];
		}
		if (!Array.isArray(state.output.xml.nodes)) {
			state.output.xml.nodes = [];
		}
		if (!Array.isArray(state.output.fixed.fields)) {
			state.output.fixed.fields = [];
		}
		if (!Array.isArray(state.columns)) {
			state.columns = [];
		}
		if (typeof state.drivingLookup !== 'string') {
			state.drivingLookup = '';
		}
		if (setMode) {
			syncSetColumns();
		} else {
			// The relationships as the tab edits them: a list of complete entries.
			state.relations = (Array.isArray(state.relations) ? state.relations : []).map((relation) => ({
				name: typeof relation.name === 'string' ? relation.name : '',
				share: typeof relation.share === 'string' ? relation.share : '',
				keys: (Array.isArray(relation.keys) ? relation.keys : []).map((key) => ({
					...key,
					column: typeof key.column === 'string' ? key.column : '',
					conditions: Array.isArray(key.conditions) ? key.conditions : [],
				})),
			}));
		}
	}

	/**
	 * The structure options block of the selected file type (JSON or XML).
	 * @returns {JsonOptions | XmlOptions}
	 */
	function structureOptions() {
		return structureFormat() === 'xml' ? state.output.xml : state.output.json;
	}

	/**
	 * Sends the table to the extension host, which writes it into the document.
	 * @param {boolean} [typing] The change is a pause in typing, not a finished
	 *   input: a field that is left sends once more, without this mark. The
	 *   extension host waits for that before it takes a changed name for a
	 *   rename (see detectTableRenames in src/refs/detect.ts) — "kund" on the
	 *   way to "kunden" is none.
	 */
	function postEdit(typing) {
		vscode.postMessage({ type: 'edit', table: state, typing: typing === true });
	}

	const postEditDebounced = debounce(() => postEdit(true), 250);

	/**
	 * Logical identity of the table currently being edited (`schema.name`, or
	 * just `name` without a schema) — empty while it has no name yet. A small
	 * counterpart to `logicalTableName` in src/table/model.ts, used to detect a
	 * self-reference in the FK "referenced table" select (see
	 * buildFkTree in openFkPicker, and generatorWarning).
	 */
	function ownTableLabel() {
		const name = (state.name || '').trim();
		if (!name) {
			return '';
		}
		const schema = (state.schema || '').trim();
		return schema ? `${schema}.${name}` : name;
	}

	/** Names of the columns of the table being edited, as they are in the form right now. */
	function ownColumnNames() {
		return state.columns.map((column) => (column.name || '').trim()).filter((name) => name !== '');
	}

	/**
	 * The maximum depth set for a foreign key to the table itself, as typed —
	 * the counterpart to selfReferenceDepth in src/table/validation.ts.
	 * @param {Column} column
	 */
	function selfReferenceDepth(column) {
		const generator = column.generator;
		return generator && (generator.id === 'foreign-key' || !generator.id) ? String(generator.params.max_depth || '').trim() : '';
	}

	/** Comparisons a condition of a foreign key can make — the counterpart to FK_CONDITION_OPERATORS in src/table/model.ts. */
	const FK_CONDITION_OPERATORS = ['=', '!=', '<', '<=', '>', '>=', 'in'];

	/**
	 * The relationships of the table being edited (counterpart to relationsOf
	 * in src/table/model.ts).
	 * @returns {Relation[]}
	 */
	function relationsOf() {
		return Array.isArray(state.relations) ? state.relations : [];
	}

	/**
	 * How a relationship is named where it has to be told from the others: by
	 * its name, or by its position from 1 (counterpart to relationLabel in
	 * src/table/model.ts).
	 * @param {Relation} relation
	 * @param {number} index
	 */
	function relationLabel(relation, index) {
		return (relation.name || '').trim() || String(index + 1);
	}

	/**
	 * What a relationship says about the foreign key column called
	 * `columnName`: its first entry for it (counterpart to relationKeyOf in
	 * src/table/model.ts).
	 * @param {Relation} relation
	 * @param {string} columnName
	 * @returns {RelationKey | undefined}
	 */
	function relationKeyOf(relation, columnName) {
		const name = (columnName || '').trim();
		return name === '' ? undefined : relation.keys.find((key) => (key.column || '').trim() === name);
	}

	/**
	 * `true` where an entry of a relationship asks for the records that are
	 * missing in the referenced table to be created — never without conditions
	 * (counterpart to relationCreatesMissing in src/table/model.ts).
	 * @param {RelationKey | undefined} key
	 */
	function relationCreatesMissing(key) {
		return !!key && key.conditions.length > 0 && key.createMissing === true;
	}

	/**
	 * What the relationships say about one foreign key column, relationship by
	 * relationship — only those that have conditions for it (counterpart to
	 * relationEntriesOf in src/table/model.ts).
	 * @param {Column} column
	 * @returns {{relationIndex:number,relation:Relation,key:RelationKey}[]}
	 */
	function relationEntriesOf(column) {
		if (!column.fk) {
			return [];
		}
		/** @type {{relationIndex:number,relation:Relation,key:RelationKey}[]} */
		const entries = [];
		relationsOf().forEach((relation, relationIndex) => {
			const key = relationKeyOf(relation, column.name);
			if (key && key.conditions.length > 0) {
				entries.push({ relationIndex, relation, key });
			}
		});
		return entries;
	}

	/**
	 * Takes what the relationships say about a column out of all of them: the
	 * column is no foreign key any more, or points at another table now — the
	 * conditions named columns of the table referenced so far.
	 * @param {string} columnName
	 */
	function dropRelationKeys(columnName) {
		const name = (columnName || '').trim();
		if (name === '') {
			return;
		}
		for (const relation of relationsOf()) {
			relation.keys = relation.keys.filter((key) => (key.column || '').trim() !== name);
		}
	}

	/**
	 * How a condition is joined with the one before it: `or` where it says so,
	 * otherwise `and` (counterpart to fkConditionConnector in src/table/model.ts).
	 * @param {FkCondition} condition
	 * @returns {'and' | 'or'}
	 */
	function fkConditionConnector(condition) {
		return (condition.connector || '').trim().toLowerCase() === 'or' ? 'or' : 'and';
	}

	/**
	 * Parses the share of a relationship: a number from 0 on, with a point or a
	 * comma — the counterpart to parseRelationShare in src/table/model.ts.
	 * @param {string} raw
	 * @returns {number | null}
	 */
	function parseRelationShare(raw) {
		const text = (raw || '').trim().replace(',', '.');
		if (!/^\d+(\.\d+)?$/.test(text)) {
			return null;
		}
		const share = Number(text);
		return Number.isFinite(share) ? share : null;
	}

	/**
	 * The part of the table's records every relationship gets, from 0 to 1: the
	 * shares are weights, and without any the records are shared out evenly.
	 * `null` while they cannot be read — one is missing, is no number, or all
	 * are 0 (counterpart to relationFractions in src/table/model.ts).
	 * @returns {number[] | null}
	 */
	function relationFractions() {
		const relations = relationsOf();
		const typed = relations.map((relation) => (relation.share || '').trim());
		if (typed.every((share) => share === '')) {
			return relations.map(() => 1 / relations.length);
		}
		const weights = typed.map((share) => (share === '' ? null : parseRelationShare(share)));
		const total = weights.reduce((sum, weight) => sum + (weight || 0), 0);
		if (weights.some((weight) => weight === null) || total <= 0) {
			return null;
		}
		return weights.map((weight) => (weight || 0) / total);
	}

	/**
	 * What is wrong with the share of a relationship, or nothing — the
	 * counterpart to the `relation-share-*` checks of validateRelations in
	 * src/table/validation.ts. A share nothing reads is a warning only.
	 * @param {Relation} relation
	 * @returns {{message:string,warning:boolean}}
	 */
	function relationShareProblem(relation) {
		const relations = relationsOf();
		const shares = relations.map((entry) => (entry.share || '').trim());
		const share = (relation.share || '').trim();
		if (relations.length < 2) {
			// Nothing to share the records with.
			return { message: share === '' ? '' : strings.relationShareSingleError, warning: true };
		}
		if (shares.every((entry) => entry === '')) {
			return { message: '', warning: false };
		}
		if (drivingFkColumn()) {
			return { message: share === '' ? '' : strings.relationShareUnusedError, warning: true };
		}
		if (share === '') {
			return { message: strings.relationShareMissingError, warning: false };
		}
		if (parseRelationShare(share) === null) {
			return { message: strings.relationShareInvalidError, warning: false };
		}
		const zero = shares.every((entry) => parseRelationShare(entry) === 0);
		return { message: zero ? strings.relationShareZeroError : '', warning: false };
	}

	/**
	 * The part of the table's records a relationship gets, as the text next to
	 * its share: `70 %` — empty where the shares are not read or cannot be.
	 * @param {Relation} relation
	 */
	function relationSharePercentText(relation) {
		const relations = relationsOf();
		const fractions = relations.length > 1 && !drivingFkColumn() ? relationFractions() : null;
		const index = relations.indexOf(relation);
		if (!fractions || index < 0) {
			return '';
		}
		const percent = Math.round(fractions[index] * 1000) / 10;
		const text = percent.toLocaleString(document.documentElement.lang || undefined, { maximumFractionDigits: 1 });
		return strings.relationSharePercent.replace('{0}', text);
	}

	/**
	 * `true` for a foreign key that is filled in afterwards: it gets its values
	 * only once the referenced table exists, which is what lets two tables
	 * reference each other (counterpart to fkDeferredOf in src/table/model.ts).
	 * @param {Column} column
	 */
	function fkDeferredOf(column) {
		return column.fk && column.fkDeferred === true;
	}

	/**
	 * Why an entry of a relationship cannot have the records it is missing
	 * created, or '' — the counterpart to validateCreateMissing in
	 * src/table/validation.ts.
	 * @param {Column} column The foreign key column the entry is about.
	 * @param {RelationKey | undefined} key
	 */
	function fkCreateMissingProblem(column, key) {
		if (!relationCreatesMissing(key)) {
			return '';
		}
		if (isSelfReference(column)) {
			return strings.fkCreateMissingSelfError;
		}
		// A table led by a lookup list has one record per list row, and no more.
		const known = tableOptions.find((t) => t.label === column.fkTable.trim());
		const list = known && typeof known.drivingLookup === 'string' ? known.drivingLookup.trim() : '';
		return list ? strings.fkCreateMissingLookupLedError.replace('{0}', column.fkTable.trim()).replace('{1}', list) : '';
	}

	/**
	 * A condition as one short text: `status = aktiv`, `email != ∅` (counterpart
	 * to fkConditionText in src/table/model.ts).
	 * @param {FkCondition} condition
	 */
	function fkConditionText(condition) {
		const value = (condition.value || '').trim();
		return `${(condition.column || '').trim() || '?'} ${(condition.operator || '').trim() || '='} ${value === '' ? '∅' : value}`;
	}

	/**
	 * Several conditions as one text, joined the way they are: `status = aktiv
	 * and land = DE or vip = true` (counterpart to fkConditionsText in
	 * src/table/model.ts) — with the words of the editor's language.
	 * @param {FkCondition[]} conditions
	 */
	function fkConditionsText(conditions) {
		return conditions
			.map((condition, index) => {
				const word = fkConditionConnector(condition) === 'or' ? strings.fkConditionConnectorOr : strings.fkConditionConnectorAnd;
				return (index === 0 ? '' : `${word} `) + fkConditionText(condition);
			})
			.join(' ');
	}

	/**
	 * `true` if a foreign key column points at the table being edited (a hierarchy).
	 * @param {Column} column
	 */
	function isSelfReference(column) {
		const ownLabel = ownTableLabel();
		return ownLabel !== '' && column.fkTable.trim() === ownLabel;
	}

	/**
	 * The columns of the table a foreign key column points at, as far as they
	 * are known: the ones of this form for the table itself, otherwise what the
	 * workspace list last saw (empty for a table that is not in it).
	 * @param {Column} column
	 * @returns {string[]}
	 */
	function fkReferencedColumns(column) {
		if (isSelfReference(column)) {
			return ownColumnNames();
		}
		const known = tableOptions.find((t) => t.label === column.fkTable.trim());
		return known ? known.columns : [];
	}

	/**
	 * What is wrong with one condition of a foreign key, each problem with the
	 * field it belongs to — the counterpart to validateFkConditions in
	 * src/table/validation.ts.
	 * @param {Column} column
	 * @param {FkCondition} condition
	 * @param {number} index Position of the condition among those of its entry: the first one is joined with nothing.
	 * @returns {{field:'connector'|'column'|'operator'|'value',message:string}[]}
	 */
	function fkConditionProblems(column, condition, index) {
		/** @type {{field:'connector'|'column'|'operator'|'value',message:string}[]} */
		const problems = [];
		const connector = (condition.connector || '').trim().toLowerCase();
		if (index > 0 && connector !== '' && connector !== 'and' && connector !== 'or') {
			problems.push({ field: 'connector', message: strings.fkConditionConnectorError.replace('{0}', (condition.connector || '').trim()) });
		}
		const referenced = fkReferencedColumns(column);
		const name = (condition.column || '').trim();
		if (!name) {
			problems.push({ field: 'column', message: strings.fkConditionColumnRequiredError });
		} else if (isSelfReference(column) && name === (column.name || '').trim()) {
			problems.push({ field: 'column', message: strings.fkConditionSelfColumnError });
		} else if (referenced.length > 0 && !referenced.includes(name)) {
			problems.push({ field: 'column', message: strings.fkConditionColumnNotFoundError.replace('{0}', name) });
		}
		const operator = (condition.operator || '').trim();
		const value = condition.value || '';
		if (!FK_CONDITION_OPERATORS.includes(operator)) {
			problems.push({ field: 'operator', message: strings.fkConditionOperatorError.replace('{0}', operator) });
		} else if (operator !== '=' && operator !== '!=' && (operator === 'in' ? splitList(value).length === 0 : value.trim() === '')) {
			problems.push({ field: 'value', message: strings.fkConditionValueRequiredError.replace('{0}', name || '?') });
		}
		return problems;
	}

	// Anti-flicker: option broadcasts from the extension host (after every file
	// change in the workspace) no longer trigger an immediate re-render.
	// Unchanged lists are ignored entirely; for real changes the re-render is
	// deferred while an input has focus (or the parameter dialog is open) —
	// otherwise the field would lose focus and cursor on every broadcast (the
	// former "flicker"). For the mechanism see createDeferredRenderer in
	// common.js.

	/** Last processed picker lists (JSON), used to ignore unchanged broadcasts. */
	let lastOptionsJson = '';

	const deferredRender = createDeferredRenderer(
		() => render(),
		() => !!closeParamDialog || !!closeFkPicker,
	);

	function render() {
		// Before the rebuild: an update from the extension host must not throw
		// the reader back to the top of a long description (see keepTabScroll).
		const restoreScroll = keepTabScroll(app, activeTab);
		app.innerHTML = '';
		deferredRender.clearPending();
		pendingColumnSizing = null;
		if (!strings) {
			return;
		}
		// Tab bar and content are separate: the bar stays at the top, only the
		// content area scrolls (.tab-content, see main.css).
		const content = el('div', { className: 'tab-content' });
		if (parseError) {
			// The same view for both editors; only the file it speaks of differs.
			content.appendChild(renderErrorState(setMode ? { ...strings, errorBody: strings.setErrorBody } : strings, parseError));
			app.appendChild(content);
			return;
		}
		app.appendChild(renderTabs());
		content.appendChild(renderActiveTab());
		app.appendChild(content);
		restoreScroll(content);

		// Only now (with the table in the real DOM) can the width actually
		// needed per column be measured — see renderColumnsTab.
		if (pendingColumnSizing) {
			pendingColumnSizing();
		}
	}

	/**
	 * Opens a file linked relatively from a description (see
	 * renderMarkdownInline in common.js) — only the extension host can resolve
	 * the path against this `.td` file and report a missing target.
	 * @param {string} target
	 */
	function openRelativeLink(target) {
		vscode.postMessage({ type: 'openRelative', target });
	}

	function renderTabs() {
		const bar = el('div', { className: 'tabbar' });
		bar.setAttribute('role', 'tablist');
		bar.appendChild(renderTabButton('overview', strings.tabOverview));
		// A set operation has its tables and result columns where a table has its columns.
		bar.appendChild(
			renderTabButton('columns', setMode ? `${strings.tabSet} (${setOperands().length})` : `${strings.tabColumns} (${state.columns.length})`),
		);
		if (!setMode) {
			// Which records the foreign keys of the table can point at — for all of them together.
			bar.appendChild(renderTabButton('relations', `${strings.tabRelations} (${relationsOf().length})`));
		}
		if (isStructuredFormat()) {
			// The target structure only exists for the record-shaped file types
			// (JSON/XML) — CSV and Excel write the columns as they are. The tab
			// is named after the file type, since the two keep separate
			// structures and only the selected one is shown.
			bar.appendChild(
				renderTabButton('structure', strings.tabStructure.replace('{0}', structureFormat().toUpperCase())),
			);
		} else if (currentFormat() === 'fixed') {
			bar.appendChild(renderTabButton('fixed', strings.tabFixedLayout));
		}
		return bar;
	}

	/** Content of the currently selected tab (falls back to the columns tab when the tab no longer exists). */
	function renderActiveTab() {
		if (activeTab === 'structure' && !isStructuredFormat()) {
			activeTab = 'columns';
		}
		if (activeTab === 'fixed' && currentFormat() !== 'fixed') {
			activeTab = 'columns';
		}
		if (activeTab === 'relations' && setMode) {
			activeTab = 'columns';
		}
		switch (activeTab) {
			case 'overview':
				return renderOverviewTab();
			case 'relations':
				return renderRelationsTab();
			case 'structure':
				return renderStructureTab();
			case 'fixed':
				return renderFixedLayoutTab();
			default:
				return setMode ? renderSetTab() : renderColumnsTab();
		}
	}

	/** @param {'overview'|'columns'|'relations'|'structure'|'fixed'} tab @param {string} label */
	function renderTabButton(tab, label) {
		return renderTabButtonCommon(
			label,
			() => activeTab === tab,
			() => {
				activeTab = tab;
				render();
			},
		);
	}

	function renderOverviewTab() {
		const stack = el('div', { className: 'tab-panel overview-stack' });

		const section = el('section', { className: 'field-group card' });
		section.appendChild(
			renderTextField(
				'f-name',
				strings.fieldNameLabel,
				state.name,
				strings.fieldNamePlaceholder,
				(v) => {
					state.name = v;
				},
				// Large title font, the same in all three editors.
				'title-input',
			),
		);
		section.appendChild(
			renderTextField(
				'f-schema',
				strings.fieldSchemaLabel,
				state.schema,
				strings.fieldSchemaPlaceholder,
				(v) => {
					state.schema = v;
				},
				// Same size as the name above it - both together form the table's
				// identity, so one must not look subordinate to the other.
				'title-input',
			),
		);
		section.appendChild(
			renderLabeledMarkdownField(
				strings.fieldDescriptionLabel,
				strings.fieldDescriptionPlaceholder,
				state.description,
				(v) => {
					state.description = v;
				},
				postEditDebounced,
				postEdit,
				openRelativeLink,
			),
		);
		stack.appendChild(section);

		if (!setMode) {
			// The records of a set operation follow from its tables: no list leads it.
			stack.appendChild(renderDrivingLookupCard());
		}
		stack.appendChild(renderOutputCard());
		stack.appendChild(renderFormatCard());

		return stack;
	}

	/**
	 * "Leading lookup list": the table then gets exactly one record per row of
	 * the list — each row used once, in list order — instead of a count from the
	 * project. Every lookup column of the table reads that same row, so a
	 * predefined list of IDs becomes one record each with matching attributes.
	 */
	function renderDrivingLookupCard() {
		const card = el('section', { className: 'field-group card' });
		// The card title IS the field's label — a second, identical label above the
		// select would only repeat it, so the name lives on the select instead.
		card.appendChild(el('h3', { className: 'card-title', text: strings.fieldDrivingLookupLabel }));
		const field = el('div', { className: 'field field-narrow' });
		const select = /** @type {HTMLSelectElement} */ (el('select', { className: 'text-input' }));
		select.setAttribute('aria-label', strings.fieldDrivingLookupLabel);
		const names = lookupOptions.map((l) => l.name);
		populateSelectOptions(
			select,
			names,
			(state.drivingLookup || '').trim(),
			strings.fieldDrivingLookupEmptyOption,
			strings.mappingColumnNotFoundSuffix,
		);
		const refreshError = () => {
			const value = select.value.trim();
			updateFieldError(select, strings.fieldDrivingLookupNotFoundError, !!value && !names.includes(value));
		};
		select.addEventListener('change', () => {
			state.drivingLookup = select.value;
			postEdit();
			refreshError();
		});
		refreshError();
		field.appendChild(wrapSelectWithChevron(select));
		card.appendChild(field);
		card.appendChild(el('p', { className: 'hint', text: strings.fieldDrivingLookupHint }));
		return card;
	}

	/** Thin wrapper around the shared text field (common.js), using this editor's commit functions. */
	function renderTextField(id, labelText, value, placeholder, onChange, extraClass) {
		return renderTextFieldCommon(id, labelText, value, placeholder, onChange, postEditDebounced, postEdit, extraClass);
	}

	/** Display name of a file name variable (the `{…}` token without braces) — the labels are shared, see common.js. @param {string} token */
	function variableLabel(token) {
		return variableLabelCommon(strings, token);
	}

	function renderOutputCard() {
		const card = el('section', { className: 'field-group card' });
		card.appendChild(el('h3', { className: 'card-title', text: strings.outputSectionTitle }));

		// --- File name as a tag field ---
		const nameField = el('div', { className: 'field' });
		nameField.appendChild(el('label', { text: strings.outputFileNameLabel }));

		const row = el('div', { className: 'filename-row' });
		const tagField = renderTagField({
			value: state.output.fileName || '',
			placeholder: strings.outputFileNamePlaceholder,
			ariaLabel: strings.outputFileNameLabel,
			labelFor: variableLabel,
			iconFor: (token) => (token.startsWith('column:') ? 'symbol-field' : 'symbol-variable'),
			onChange: (value, immediate) => {
				state.output.fileName = value;
				if (immediate) {
					postEdit();
				} else {
					postEditDebounced();
				}
			},
		});
		row.appendChild(tagField.element);
		row.appendChild(el('span', { className: 'filename-ext', text: `.${currentExtension()}` }));
		nameField.appendChild(row);

		// "Insert dynamic value" on its own line below the field (the same
		// layout as the output folder in the project editor).
		const actionsRow = el('div', { className: 'filename-actions' });
		const addBtn = el('button', { className: 'toolbar-btn' });
		addBtn.type = 'button';
		addBtn.appendChild(el('i', { className: 'codicon codicon-add' }));
		addBtn.appendChild(document.createTextNode(strings.outputAddVariableButton));
		addBtn.addEventListener('click', (event) => {
			const rect = addBtn.getBoundingClientRect();
			event.stopPropagation();
			showVariableMenu(rect.left, rect.bottom + 2, (token) => tagField.insertVariable(token));
		});
		actionsRow.appendChild(addBtn);
		nameField.appendChild(actionsRow);

		nameField.appendChild(el('p', { className: 'hint', text: strings.outputFileNameHint }));
		card.appendChild(nameField);
		return card;
	}

	/**
	 * File type and everything that depends on it. Its own card, because the
	 * settings below the selection can grow long (structure, fixed layout) and
	 * would otherwise bury the file name at the top of the same box.
	 */
	function renderFormatCard() {
		const card = el('section', { className: 'field-group card' });
		card.appendChild(el('h3', { className: 'card-title', text: strings.outputFormatSectionTitle }));

		const formatField = el('div', { className: 'field field-narrow' });
		const formatLabel = el('label', { text: strings.outputFormatLabel });
		formatLabel.htmlFor = 'f-format';
		formatField.appendChild(formatLabel);
		const formatSelect = /** @type {HTMLSelectElement} */ (el('select', { className: 'text-input' }));
		formatSelect.id = 'f-format';
		for (const format of OUTPUT_FORMATS) {
			const option = /** @type {HTMLOptionElement} */ (
				el('option', { text: format.labelKey ? strings[format.labelKey] : format.label })
			);
			option.value = format.value;
			formatSelect.appendChild(option);
		}
		if (fileGeneratorOptions.length > 0) {
			// Custom file generators (.filegen) write the file themselves — see
			// the group label; the value is `custom:<name>`.
			const group = /** @type {HTMLOptGroupElement} */ (el('optgroup'));
			group.label = strings.outputCustomGroupLabel;
			for (const generator of fileGeneratorOptions) {
				const option = /** @type {HTMLOptionElement} */ (el('option', { text: generator.name }));
				option.value = `custom:${generator.name}`;
				option.title = markdownToPlainText(generator.description, 600);
				group.appendChild(option);
			}
			formatSelect.appendChild(group);
		}
		const format = currentFormat();
		if (format.toLowerCase().startsWith('custom:') && !fileGeneratorOptions.some((g) => `custom:${g.name}` === format)) {
			// The configured generator is gone (file deleted or renamed) — keep
			// showing it instead of silently switching to CSV.
			const option = /** @type {HTMLOptionElement} */ (
				el('option', { text: format.slice('custom:'.length) + strings.generatorNotFoundSuffix })
			);
			option.value = format;
			formatSelect.appendChild(option);
		}
		formatSelect.value = format;
		formatSelect.addEventListener('change', () => {
			state.output.format = formatSelect.value;
			// The values set for the parameters of a file generator belong to
			// that one: another file type starts without them.
			state.output.params = {};
			postEdit();
			// The file extension, the settings section and the tab bar (schema
			// and mapping only exist for JSON/XML) all follow the file type.
			render();
		});
		formatField.appendChild(wrapSelectWithChevron(formatSelect));
		card.appendChild(formatField);

		// --- Settings of the selected file type ---
		card.appendChild(renderFormatSettings());
		return card;
	}

	/** Settings section of the currently selected file type. */
	function renderFormatSettings() {
		switch (currentFormat()) {
			case 'xlsx':
				return renderXlsxSettings();
			case 'json':
				return renderJsonSettings();
			case 'xml':
				return renderXmlSettings();
			case 'fixed':
				return renderFixedSettings();
			case 'sql':
				return renderSqlSettings();
			case 'parquet':
				return renderParquetSettings();
			case 'temp':
				return renderTempSettings();
			default:
				if (currentFileGenerator()) {
					return renderCustomSettings();
				}
				return renderCsvSettings();
		}
	}

	/** A temporary table writes nothing — there is nothing to configure. */
	function renderTempSettings() {
		const section = el('div', { className: 'csv-settings' });
		section.appendChild(el('p', { className: 'hint', text: strings.outputTempHint }));
		return section;
	}

	/**
	 * A custom file generator brings its own writing code, so the only settings
	 * shown are the ones it can still read through `ctx` (the CSV block, which
	 * ctx.as_csv() uses, plus encoding).
	 */
	function renderCustomSettings() {
		const generator = currentFileGenerator();
		const section = el('div', { className: 'csv-settings' });
		section.appendChild(el('h4', { className: 'csv-settings-title', text: strings.outputCustomSectionLabel }));
		if (generator && generator.missing) {
			section.appendChild(el('p', { className: 'hint has-warning-text', text: strings.outputCustomMissingHint }));
			return section;
		}
		if (generator && generator.description) {
			// A file generator documents itself in markdown, like a custom
			// column generator in its parameter dialog.
			section.appendChild(renderMarkdownText('hint md-preview md-static', generator.description));
		}
		if (generator && (generator.parameters || []).length > 0) {
			section.appendChild(renderFileGeneratorParams(generator));
		}
		section.appendChild(el('p', { className: 'hint', text: strings.outputCustomHint }));
		section.appendChild(renderCsvSettings());
		return section;
	}

	/**
	 * The parameters a file generator declares (its parameters cell), each with
	 * the control of its type — the same ones a column generator's dialog shows
	 * (see createParamControls). The values go to `[output.params]` and reach
	 * the generator's code as `ctx.params`.
	 * @param {{parameters?: GeneratorParameter[], orderedPairs?: [string,string][]}} generator
	 */
	function renderFileGeneratorParams(generator) {
		const holder = el('div', { className: 'filegen-params' });
		holder.appendChild(el('h4', { className: 'csv-settings-title', text: strings.outputCustomParamsLabel }));
		const option = { parameters: generator.parameters || [], orderedPairs: generator.orderedPairs || [] };
		const warning = el('p', { className: 'hint has-warning-text' });
		const refreshWarning = () => {
			const text = fileGeneratorWarning();
			warning.textContent = text || '';
			warning.hidden = !text;
		};
		const controls = createParamControls({
			option,
			params: state.output.params,
			ownColumns: writtenColumnNames,
			templates: false,
			onChanged: refreshWarning,
		});
		const grid = el('div', { className: 'csv-settings-grid filegen-params-grid' });
		for (const parameter of option.parameters) {
			grid.appendChild(controls.field(parameter));
		}
		holder.appendChild(grid);
		holder.appendChild(warning);
		refreshWarning();
		return holder;
	}

	/**
	 * Names of the columns that reach the file — every named one that is not
	 * hidden (counterpart to writtenColumnNames in src/table/model.ts): what an
	 * `own_column` parameter of a file generator can name.
	 */
	function writtenColumnNames() {
		return state.columns.filter((c) => !c.hidden && (c.name || '').trim() !== '').map((c) => (c.name || '').trim());
	}

	/**
	 * First warning about the values set for the file generator's parameters, or
	 * null — the same rules produce the Problems view entry (see
	 * validateOutputStructure in src/table/validation.ts).
	 */
	function fileGeneratorWarning() {
		const generator = currentFileGenerator();
		if (!generator || generator.missing) {
			return null;
		}
		return paramValuesWarning(
			{ parameters: generator.parameters || [], orderedPairs: generator.orderedPairs || [] },
			state.output.params || {},
			{ ownColumnName: '', ownColumns: writtenColumnNames(), templates: false },
		);
	}

	/** Frame of a settings section: a title plus the grid its fields go into. */
	function renderSettingsSection(title) {
		const section = el('div', { className: 'csv-settings' });
		section.appendChild(el('h4', { className: 'csv-settings-title', text: title }));
		const grid = el('div', { className: 'csv-settings-grid' });
		section.appendChild(grid);
		return { section, grid };
	}

	/** Shared encoding picker of the file types that write text files. */
	function renderEncodingSelect(current, onChange) {
		return renderCsvSelect(strings.formatEncodingLabel, current, [
			{ value: 'utf-8', label: 'UTF-8' },
			{ value: 'utf-8-sig', label: 'UTF-8 (BOM)' },
			{ value: 'latin-1', label: 'Latin-1' },
			{ value: 'cp1252', label: 'Windows-1252' },
		], onChange);
	}

	/** Shared indentation picker of the JSON/XML settings. */
	function renderIndentSelect(labelText, current, compactLabel, onChange) {
		return renderCsvSelect(labelText, String(current), [
			{ value: '0', label: compactLabel },
			{ value: '2', label: '2' },
			{ value: '4', label: '4' },
			{ value: '8', label: '8' },
		], (value) => onChange(Number(value) || 0));
	}

	function renderCsvSettings() {
		const csv = state.output.csv;
		const { section, grid } = renderSettingsSection(strings.outputCsvSectionLabel);

		grid.appendChild(
			renderCsvSelect(strings.csvDelimiterLabel, csv.delimiter, [
				{ value: ';', label: ';' },
				{ value: ',', label: ',' },
				{ value: '|', label: '|' },
				{ value: '\t', label: strings.csvDelimiterTab },
			], (v) => {
				csv.delimiter = v;
			}),
		);
		grid.appendChild(
			renderCsvSelect(strings.csvDecimalLabel, csv.decimal, [
				{ value: '.', label: '.' },
				{ value: ',', label: ',' },
			], (v) => {
				csv.decimal = v;
			}),
		);
		grid.appendChild(
			renderCsvTextInput(strings.csvDateFormatLabel, csv.dateFormat, '%Y-%m-%d', (v) => {
				csv.dateFormat = v;
			}),
		);
		grid.appendChild(
			renderCsvTextInput(strings.csvDatetimeFormatLabel, csv.datetimeFormat, '%Y-%m-%d %H:%M:%S', (v) => {
				csv.datetimeFormat = v;
			}),
		);
		grid.appendChild(renderEncodingSelect(csv.encoding, (v) => {
			csv.encoding = v;
		}));

		section.appendChild(
			renderCsvCheckbox(strings.csvQuoteAllLabel, csv.quoteAll, (v) => {
				csv.quoteAll = v;
			}),
		);
		grid.appendChild(
			renderCsvSelect(strings.csvLineEndingLabel, csv.lineEnding || '', [
				// Empty: whatever ends a line on the system the run happens on.
				{ value: '', label: strings.csvLineEndingSystem },
				{ value: 'lf', label: strings.fixedLineEndingLf },
				{ value: 'crlf', label: strings.fixedLineEndingCrlf },
			], (v) => {
				csv.lineEnding = v;
			}),
		);
		grid.appendChild(
			renderCsvTextInput(
				strings.csvNullTokenLabel,
				csv.nullToken || '',
				strings.csvNullTokenPlaceholder,
				(v) => {
					csv.nullToken = v;
				},
				strings.csvNullTokenHint,
			),
		);
		renderCsvBooleanFields(csv, grid);

		section.appendChild(
			renderCsvCheckbox(strings.csvIncludeHeaderLabel, csv.includeHeader, (v) => {
				csv.includeHeader = v;
			}),
		);
		return section;
	}

	/** Common pairs of words for true and false; anything else is typed in (see renderCsvBooleanFields). */
	const BOOLEAN_PRESETS = [
		['True', 'False'],
		['true', 'false'],
		['TRUE', 'FALSE'],
		['1', '0'],
		['Y', 'N'],
		['J', 'N'],
	];

	/**
	 * How a boolean value is written: a select over the common pairs, and for
	 * any other pair two text fields that appear with "Other…".
	 * @param {CsvOptions} csv
	 * @param {HTMLElement} grid
	 */
	function renderCsvBooleanFields(csv, grid) {
		const pairKey = (/** @type {string} */ t, /** @type {string} */ f) => `${t}/${f}`;
		const current = pairKey(csv.boolTrue || 'True', csv.boolFalse || 'False');
		const isPreset = BOOLEAN_PRESETS.some(([t, f]) => pairKey(t, f) === current);
		// No pair can be mistaken for it: a pair always holds the slash.
		const CUSTOM = 'custom';

		const options = BOOLEAN_PRESETS.map(([t, f]) => ({ value: pairKey(t, f), label: `${t} / ${f}` }));
		options.push({ value: CUSTOM, label: strings.csvBooleanCustom });
		grid.appendChild(
			renderCsvSelect(strings.csvBooleanLabel, isPreset ? current : CUSTOM, options, (value) => {
				const preset = BOOLEAN_PRESETS.find(([t, f]) => pairKey(t, f) === value);
				if (preset) {
					[csv.boolTrue, csv.boolFalse] = preset;
				} else if (isPreset) {
					// "Other…" starts from a pair that is none of the presets, so that
					// the two text fields have something to show for it.
					csv.boolTrue = 'yes';
					csv.boolFalse = 'no';
				}
				// The two text fields come and go with the choice.
				render();
			}),
		);
		if (!isPreset) {
			grid.appendChild(
				renderCsvTextInput(strings.csvBoolTrueLabel, csv.boolTrue, 'True', (v) => {
					csv.boolTrue = v;
				}),
			);
			grid.appendChild(
				renderCsvTextInput(strings.csvBoolFalseLabel, csv.boolFalse, 'False', (v) => {
					csv.boolFalse = v;
				}),
			);
		}
	}

	function renderXlsxSettings() {
		const xlsx = state.output.xlsx;
		const { section, grid } = renderSettingsSection(strings.outputXlsxSectionLabel);

		grid.appendChild(
			renderCsvTextInput(
				strings.xlsxSheetNameLabel,
				xlsx.sheetName,
				strings.xlsxSheetNamePlaceholder,
				(v) => {
					xlsx.sheetName = v;
				},
				strings.xlsxSheetNameHint,
			),
		);
		grid.appendChild(
			renderCsvTextInput(
				strings.xlsxStartCellLabel,
				xlsx.startCell,
				'A1',
				(v) => {
					xlsx.startCell = v;
				},
				strings.xlsxStartCellHint,
			),
		);
		grid.appendChild(
			renderCsvTextInput(strings.formatDateFormatLabel, xlsx.dateFormat, '%Y-%m-%d', (v) => {
				xlsx.dateFormat = v;
			}),
		);
		grid.appendChild(
			renderCsvTextInput(strings.formatDatetimeFormatLabel, xlsx.datetimeFormat, '%Y-%m-%d %H:%M:%S', (v) => {
				xlsx.datetimeFormat = v;
			}),
		);

		section.appendChild(
			renderCsvCheckbox(strings.xlsxIncludeHeaderLabel, xlsx.includeHeader, (v) => {
				xlsx.includeHeader = v;
			}),
		);
		section.appendChild(
			renderCsvCheckbox(strings.xlsxFreezeHeaderLabel, xlsx.freezeHeader, (v) => {
				xlsx.freezeHeader = v;
			}),
		);
		section.appendChild(
			renderCsvCheckbox(strings.xlsxAutoFilterLabel, xlsx.autoFilter, (v) => {
				xlsx.autoFilter = v;
			}),
		);
		section.appendChild(
			renderCsvCheckbox(strings.xlsxAutoFitColumnsLabel, xlsx.autoFitColumns, (v) => {
				xlsx.autoFitColumns = v;
			}),
		);
		return section;
	}

	function renderJsonSettings() {
		const json = state.output.json;
		const { section, grid } = renderSettingsSection(strings.outputJsonSectionLabel);

		grid.appendChild(
			renderCsvTextInput(
				strings.jsonRootNameLabel,
				json.rootName,
				strings.jsonRootNamePlaceholder,
				(v) => {
					json.rootName = v;
				},
				strings.jsonRootNameHint,
			),
		);
		grid.appendChild(
			renderIndentSelect(strings.jsonIndentLabel, json.indent, strings.jsonIndentCompact, (v) => {
				json.indent = v;
			}),
		);
		grid.appendChild(
			renderCsvTextInput(strings.formatDateFormatLabel, json.dateFormat, '%Y-%m-%d', (v) => {
				json.dateFormat = v;
			}),
		);
		grid.appendChild(
			renderCsvTextInput(strings.formatDatetimeFormatLabel, json.datetimeFormat, '%Y-%m-%dT%H:%M:%S', (v) => {
				json.datetimeFormat = v;
			}),
		);
		grid.appendChild(renderEncodingSelect(json.encoding, (v) => {
			json.encoding = v;
		}));

		section.appendChild(
			renderCsvCheckbox(strings.jsonLinesLabel, json.jsonLines, (v) => {
				json.jsonLines = v;
			}),
		);
		section.appendChild(
			renderCsvCheckbox(strings.jsonAsciiOnlyLabel, json.asciiOnly, (v) => {
				json.asciiOnly = v;
			}),
		);
		section.appendChild(
			renderCsvCheckbox(strings.jsonOmitNullsLabel, !!json.omitNulls, (v) => {
				json.omitNulls = v;
			}),
		);
		return section;
	}

	function renderXmlSettings() {
		const xml = state.output.xml;
		const { section, grid } = renderSettingsSection(strings.outputXmlSectionLabel);

		grid.appendChild(
			renderCsvTextInput(strings.xmlRootElementLabel, xml.rootElement, 'rows', (v) => {
				xml.rootElement = v;
			}),
		);
		grid.appendChild(
			renderCsvTextInput(strings.xmlRecordElementLabel, xml.recordElement, 'row', (v) => {
				xml.recordElement = v;
			}),
		);
		grid.appendChild(
			renderIndentSelect(strings.xmlIndentLabel, xml.indent, strings.jsonIndentCompact, (v) => {
				xml.indent = v;
			}),
		);
		grid.appendChild(
			renderCsvTextInput(strings.formatDateFormatLabel, xml.dateFormat, '%Y-%m-%d', (v) => {
				xml.dateFormat = v;
			}),
		);
		grid.appendChild(
			renderCsvTextInput(strings.formatDatetimeFormatLabel, xml.datetimeFormat, '%Y-%m-%dT%H:%M:%S', (v) => {
				xml.datetimeFormat = v;
			}),
		);
		grid.appendChild(renderEncodingSelect(xml.encoding, (v) => {
			xml.encoding = v;
		}));
		grid.appendChild(
			renderCsvSelect(strings.xmlNullHandlingLabel, xml.nullHandling || 'empty', [
				{ value: 'empty', label: strings.xmlNullHandlingEmpty },
				{ value: 'omit', label: strings.xmlNullHandlingOmit },
				{ value: 'nil', label: strings.xmlNullHandlingNil },
			], (v) => {
				xml.nullHandling = v;
			}),
		);

		section.appendChild(
			renderCsvCheckbox(strings.xmlDeclarationLabel, xml.declaration, (v) => {
				xml.declaration = v;
			}),
		);
		return section;
	}

	function renderFixedSettings() {
		const fixed = state.output.fixed;
		const { section, grid } = renderSettingsSection(strings.outputFixedSectionLabel);

		grid.appendChild(
			renderCsvSelect(strings.fixedLineEndingLabel, fixed.lineEnding, [
				{ value: 'lf', label: strings.fixedLineEndingLf },
				{ value: 'crlf', label: strings.fixedLineEndingCrlf },
			], (v) => {
				fixed.lineEnding = v;
			}),
		);
		grid.appendChild(
			renderCsvSelect(strings.csvDecimalLabel, fixed.decimal, [
				{ value: '.', label: '.' },
				{ value: ',', label: ',' },
			], (v) => {
				fixed.decimal = v;
			}),
		);
		grid.appendChild(
			renderCsvTextInput(strings.formatDateFormatLabel, fixed.dateFormat, '%Y%m%d', (v) => {
				fixed.dateFormat = v;
			}),
		);
		grid.appendChild(
			renderCsvTextInput(strings.formatDatetimeFormatLabel, fixed.datetimeFormat, '%Y%m%d%H%M%S', (v) => {
				fixed.datetimeFormat = v;
			}),
		);
		grid.appendChild(renderEncodingSelect(fixed.encoding, (v) => {
			fixed.encoding = v;
		}));

		section.appendChild(
			renderCsvCheckbox(strings.fixedIncludeHeaderLabel, fixed.includeHeader, (v) => {
				fixed.includeHeader = v;
			}),
		);
		section.appendChild(
			renderCsvCheckbox(strings.fixedTruncateLabel, fixed.truncate, (v) => {
				fixed.truncate = v;
			}),
		);
		return section;
	}

	/** SQL flavours with their names — the counterpart to SQL_DIALECTS in src/table/model.ts. */
	const SQL_DIALECTS = [
		{ value: 'ansi', labelKey: 'sqlDialectAnsi' },
		{ value: 'bigquery', label: 'BigQuery' },
		{ value: 'postgres', label: 'PostgreSQL' },
		{ value: 'sqlserver', label: 'SQL Server' },
		{ value: 'mysql', label: 'MySQL / MariaDB' },
	];

	function renderSqlSettings() {
		const sql = state.output.sql;
		const { section, grid } = renderSettingsSection(strings.outputSqlSectionLabel);

		grid.appendChild(
			renderCsvSelect(
				strings.sqlDialectLabel,
				sql.dialect,
				SQL_DIALECTS.map((d) => ({ value: d.value, label: d.label || strings[d.labelKey] })),
				(v) => {
					sql.dialect = v;
				},
			),
		);
		grid.appendChild(
			renderCsvSelect(strings.sqlCreateTableLabel, sql.createTable, [
				{ value: 'none', label: strings.sqlCreateNone },
				{ value: 'create', label: strings.sqlCreateCreate },
				{ value: 'drop_create', label: strings.sqlCreateDropCreate },
			], (v) => {
				sql.createTable = v;
				// The constraints only exist in CREATE TABLE.
				render();
			}),
		);
		grid.appendChild(
			renderCsvTextInput(
				strings.sqlTableNameLabel,
				sql.tableName,
				strings.sqlTableNamePlaceholder,
				(v) => {
					sql.tableName = v;
				},
				strings.sqlTableNameHint,
			),
		);
		grid.appendChild(
			renderCsvTextInput(
				strings.sqlBatchSizeLabel,
				sql.batchSize ? String(sql.batchSize) : '',
				strings.sqlBatchSizePlaceholder,
				(v) => {
					const digits = v.replace(/[^0-9]/g, '');
					sql.batchSize = digits ? Number(digits) : 0;
				},
				strings.sqlBatchSizeHint,
			),
		);
		grid.appendChild(
			renderCsvSelect(strings.fixedLineEndingLabel, sql.lineEnding, [
				{ value: 'lf', label: strings.fixedLineEndingLf },
				{ value: 'crlf', label: strings.fixedLineEndingCrlf },
			], (v) => {
				sql.lineEnding = v;
			}),
		);
		grid.appendChild(renderEncodingSelect(sql.encoding, (v) => {
			sql.encoding = v;
		}));

		if (sql.createTable !== 'none') {
			section.appendChild(
				renderCsvCheckbox(strings.sqlConstraintsLabel, sql.constraints, (v) => {
					sql.constraints = v;
				}),
			);
		}
		section.appendChild(
			renderCsvCheckbox(strings.sqlTransactionLabel, sql.transaction, (v) => {
				sql.transaction = v;
			}),
		);
		section.appendChild(el('p', { className: 'hint', text: strings.sqlLoadOrderHint }));
		return section;
	}

	function renderParquetSettings() {
		const parquet = state.output.parquet;
		const { section, grid } = renderSettingsSection(strings.outputParquetSectionLabel);

		grid.appendChild(
			renderCsvSelect(strings.parquetCompressionLabel, parquet.compression, [
				{ value: 'snappy', label: 'Snappy' },
				{ value: 'zstd', label: 'Zstandard' },
				{ value: 'gzip', label: 'Gzip' },
				{ value: 'none', label: strings.parquetCompressionNone },
			], (v) => {
				parquet.compression = v;
			}),
		);
		grid.appendChild(
			renderCsvSelect(strings.parquetTimestampUnitLabel, parquet.timestampUnit, [
				{ value: 'us', label: strings.parquetTimestampMicros },
				{ value: 'ms', label: strings.parquetTimestampMillis },
				{ value: 'ns', label: strings.parquetTimestampNanos },
			], (v) => {
				parquet.timestampUnit = v;
			}),
		);
		grid.appendChild(
			renderCsvTextInput(
				strings.parquetDecimalScaleLabel,
				parquet.decimalScale || '',
				strings.parquetDecimalScalePlaceholder,
				(v) => {
					parquet.decimalScale = v.trim();
				},
				strings.parquetDecimalScaleHint,
			),
		);
		section.appendChild(el('p', { className: 'hint', text: strings.parquetHint }));
		return section;
	}

	/**
	 * Labelled dropdown of the CSV settings.
	 * @param {string} labelText
	 * @param {string} current
	 * @param {{value:string,label:string}[]} options
	 * @param {(value: string) => void} onChange
	 */
	function renderCsvSelect(labelText, current, options, onChange) {
		const field = el('div', { className: 'field' });
		field.appendChild(el('label', { text: labelText }));
		const select = /** @type {HTMLSelectElement} */ (el('select', { className: 'text-input' }));
		const values = options.map((o) => o.value);
		// Still display a value hand-written into the TOML that is unknown here,
		// instead of silently replacing it.
		if (current && !values.includes(current)) {
			const opt = /** @type {HTMLOptionElement} */ (el('option', { text: current }));
			opt.value = current;
			select.appendChild(opt);
		}
		for (const option of options) {
			const opt = /** @type {HTMLOptionElement} */ (el('option', { text: option.label }));
			opt.value = option.value;
			select.appendChild(opt);
		}
		select.value = current;
		select.addEventListener('change', () => {
			onChange(select.value);
			postEdit();
		});
		field.appendChild(wrapSelectWithChevron(select));
		return field;
	}

	/**
	 * Labelled text input of a file type's settings.
	 * @param {string} labelText
	 * @param {string} current
	 * @param {string} placeholder
	 * @param {(value: string) => void} onChange
	 * @param {string} [hint] Explanatory text below the field.
	 */
	function renderCsvTextInput(labelText, current, placeholder, onChange, hint) {
		const field = el('div', { className: 'field' });
		field.appendChild(el('label', { text: labelText }));
		const input = /** @type {HTMLInputElement} */ (el('input', { className: 'text-input' }));
		input.type = 'text';
		input.placeholder = placeholder;
		input.value = current || '';
		bindText(input, onChange, postEditDebounced, postEdit);
		field.appendChild(input);
		if (hint) {
			field.appendChild(el('p', { className: 'hint', text: hint }));
		}
		return field;
	}

	/**
	 * Labelled checkbox of the CSV settings.
	 * @param {string} labelText
	 * @param {boolean} current
	 * @param {(value: boolean) => void} onChange
	 */
	function renderCsvCheckbox(labelText, current, onChange) {
		const wrap = el('label', { className: 'checkbox-field' });
		const checkbox = /** @type {HTMLInputElement} */ (el('input'));
		checkbox.type = 'checkbox';
		checkbox.checked = current;
		checkbox.addEventListener('change', () => {
			onChange(checkbox.checked);
			postEdit();
		});
		wrap.appendChild(checkbox);
		wrap.appendChild(el('span', { text: labelText }));
		return wrap;
	}

	/**
	 * The file name field's "insert dynamic value" menu: built-in variables plus
	 * this table's columns (value taken from the first generated record) — built
	 * on the shared floating menu (see showFloatingMenu in common.js).
	 * @param {number} x
	 * @param {number} y
	 * @param {(token: string) => void} onPick
	 */
	function showVariableMenu(x, y, onPick) {
		/** @type {any[]} */
		const entries = [{ kind: 'label', text: strings.outputVariableGroupLabel }];
		for (const variable of FILE_NAME_VARIABLES) {
			entries.push({ kind: 'item', text: variableLabel(variable), icon: 'symbol-variable', onPick: () => onPick(variable) });
		}
		const columnNames = state.columns.map((c) => (c.name || '').trim()).filter((n) => n.length > 0);
		if (columnNames.length > 0) {
			entries.push({ kind: 'separator' });
			entries.push({ kind: 'label', text: strings.outputColumnGroupLabel });
			for (const name of columnNames) {
				entries.push({ kind: 'item', text: name, icon: 'symbol-field', onPick: () => onPick(`column:${name}`) });
			}
		}
		showFloatingMenu(x, y, entries);
	}

	// "Structure" tab: the JSON/XML target structure AND the value mapping of
	// its leaves in ONE indented tree grid — shape and mapping belong to the
	// same node, so keeping them in separate tabs only meant switching back and
	// forth to see which column fills which element. The tree describes ONE
	// record; the writer repeats it for every generated row (see
	// python/generate.py).

	/** Indentation per nesting level (px) in the grid's name column. */
	const STRUCTURE_INDENT = 24;

	/**
	 * Fixed column widths (px) of the structure grid. The name column carries
	 * the indented tree and gets the room; the rest hold short selects and only
	 * need to fit their longest option (see buildColGroup in common.js — the
	 * width-less filler column at the end absorbs whatever is left).
	 */
	const STRUCTURE_COLUMN_WIDTHS = {
		name: 300,
		kind: 120,
		valueType: 130,
		// Wide enough for the table of a child-records node (`shop.sales.positionen`),
		// which sits here instead of the short "Column" / "Constant".
		sourceKind: 210,
		source: 190,
		actions: 118,
	};

	/**
	 * Flattens the structure tree into grid rows in document order, each with
	 * its nesting depth and its sibling list (which the move/remove actions
	 * operate on).
	 * @param {StructureNode[]} nodes
	 * @param {number} [depth]
	 * @param {string} [owner] Logical name of the table the leaves of this level
	 *   read from: empty for the table being edited, and below a `children`
	 *   node the table whose records it nests.
	 * @returns {{node:StructureNode,depth:number,siblings:StructureNode[],index:number,owner:string}[]}
	 */
	function flattenStructure(nodes, depth, owner) {
		const level = depth || 0;
		const table = owner || '';
		const rows = [];
		nodes.forEach((node, index) => {
			rows.push({ node, depth: level, siblings: nodes, index, owner: table });
			if (node.kind === 'object' || node.kind === 'array') {
				rows.push(...flattenStructure(node.children || [], level + 1, table));
			} else if (node.kind === 'children') {
				rows.push(...flattenStructure(node.children || [], level + 1, (node.table || '').trim() || CHILDREN_UNSET));
			}
		});
		return rows;
	}

	/** Stands for "the table of a `children` node that has none chosen yet" — its leaves have no columns to pick from. */
	const CHILDREN_UNSET = '\u0000unset';

	/**
	 * The columns a leaf can be filled from: those of the table being edited
	 * (as they are in the form), or of the table a `children` node nests.
	 * @param {string} owner See flattenStructure.
	 */
	function structureColumns(owner) {
		if (!owner || owner === ownTableLabel()) {
			return ownColumnNames();
		}
		const known = tableOptions.find((option) => option.label === owner);
		return known ? known.columns : [];
	}

	/**
	 * The tables whose records can be nested below a record of `owner`: those
	 * with a foreign key to it — each with the columns that are such a key.
	 * @param {string} owner See flattenStructure.
	 * @returns {{label:string, via:string[]}[]}
	 */
	function childTableOptions(owner) {
		const target = owner || ownTableLabel();
		if (!target || target === CHILDREN_UNSET) {
			return [];
		}
		const result = [];
		for (const option of tableOptions) {
			const keys = option.foreignKeys || {};
			const via = Object.keys(keys).filter((name) => keys[name] === target);
			if (via.length > 0) {
				result.push({ label: option.label, via });
			}
		}
		return result;
	}

	/** @returns {StructureNode} A blank node (counterpart to createStructureNode in src/table/model.ts). */
	function createStructureNode(kind) {
		return { name: '', kind: kind || 'value', valueType: 'auto', sourceKind: 'column', source: '', children: [] };
	}

	/** Node kinds available for the current file type — attributes only exist in XML. */
	function structureKindOptions() {
		const kinds = [
			{ value: 'value', label: strings.schemaKindValue },
			{ value: 'object', label: strings.schemaKindObject },
			{ value: 'array', label: strings.schemaKindArray },
			{ value: 'children', label: strings.schemaKindChildren },
		];
		if (currentFormat() === 'xml') {
			kinds.push({ value: 'attribute', label: strings.schemaKindAttribute });
		}
		return kinds;
	}

	/** `true` for the node kinds that carry a mapped value (rather than children). */
	function isLeafKind(kind) {
		return kind === 'value' || kind === 'attribute';
	}

	function renderStructureTab() {
		const section = el('section', { className: 'tab-panel columns-section' });
		const options = structureOptions();

		const toolbar = el('div', { className: 'toolbar' });
		toolbar.appendChild(
			renderToolbarButton('add', strings.schemaAddNodeButton, () => {
				options.nodes.push(createStructureNode('value'));
				postEdit();
				render();
				focusLastStructureName();
			}),
		);
		toolbar.appendChild(
			renderToolbarButton('list-tree', strings.schemaFromColumnsButton, () => {
				options.nodes = structureFromColumns();
				postEdit();
				render();
			}),
		);
		if (options.nodes.length > 0) {
			toolbar.appendChild(
				renderToolbarButton('clear-all', strings.schemaClearButton, () => {
					options.nodes = [];
					postEdit();
					render();
				}),
			);
		}
		section.appendChild(toolbar);
		section.appendChild(
			el('p', { className: 'hint', text: currentFormat() === 'xml' ? strings.schemaHintXml : strings.schemaHintJson }),
		);
		if (childTableOptions('').length > 0 || options.nodes.some((node) => node.kind === 'children')) {
			// Only said where it can be used: a table nothing points at has no child records to nest.
			section.appendChild(el('p', { className: 'hint', text: strings.schemaChildrenHint }));
		}

		if (options.nodes.length === 0) {
			section.appendChild(
				renderStructureEmptyState('symbol-structure', strings.schemaEmptyText, strings.schemaEmptyAction, () => {
					options.nodes = structureFromColumns();
					postEdit();
					render();
				}),
			);
			return section;
		}

		const showValueType = currentFormat() === 'json';
		const wrap = el('div', { className: 'columns-table-wrap' });
		const table = el('table', { className: 'columns-table structure-table' });

		// Fixed widths rather than the columns grid's measure-then-freeze dance:
		// every cell here holds a short select or a name, so there is nothing to
		// measure — the width-less filler column at the end takes the rest
		// instead of stretching the selects across the whole panel.
		const order = showValueType
			? ['num', 'name', 'kind', 'valueType', 'sourceKind', 'source', 'actions']
			: ['num', 'name', 'kind', 'sourceKind', 'source', 'actions'];
		table.appendChild(buildColGroup(order, STRUCTURE_COLUMN_WIDTHS).colgroup);

		const thead = el('thead');
		const headRow = el('tr');
		headRow.appendChild(el('th', { className: 'col-num' }));
		headRow.appendChild(el('th', { className: 'col-node-name', text: strings.schemaColHeaderName }));
		headRow.appendChild(el('th', { className: 'col-kind', text: strings.schemaColHeaderKind }));
		if (showValueType) {
			// XML writes every leaf as text — a value type would have no effect
			// there, so the column only exists for JSON.
			headRow.appendChild(el('th', { className: 'col-kind', text: strings.schemaColHeaderType }));
		}
		headRow.appendChild(el('th', { className: 'col-source-kind', text: strings.mappingColHeaderSourceKind }));
		headRow.appendChild(el('th', { className: 'col-source', text: strings.mappingColHeaderSource }));
		headRow.appendChild(el('th', { className: 'col-actions col-actions-wide' }));
		headRow.appendChild(el('th', { className: 'col-spacer' }));
		thead.appendChild(headRow);
		table.appendChild(thead);

		const tbody = el('tbody');
		flattenStructure(options.nodes).forEach((row, position) => {
			tbody.appendChild(renderStructureRow(row, position, showValueType));
		});
		table.appendChild(tbody);

		wrap.appendChild(table);
		section.appendChild(wrap);
		return section;
	}

	/**
	 * One row of the structure grid: name, kind and (for JSON) value type
	 * describe the shape; "filled from" and the value below it are the mapping
	 * and only apply to the leaves.
	 * @param {{node:StructureNode,depth:number,siblings:StructureNode[],index:number}} entry
	 * @param {number} position Running number across the whole (flattened) tree.
	 * @param {boolean} showValueType
	 */
	function renderStructureRow(entry, position, showValueType) {
		const { node, depth, siblings, index, owner } = entry;
		const row = el('tr');
		row.appendChild(el('td', { className: 'col-num', text: String(position + 1) }));

		// --- Name (indented by nesting depth) ---
		const nameTd = el('td');
		const nameWrap = el('div', { className: 'structure-name' });
		nameWrap.style.paddingLeft = `${depth * STRUCTURE_INDENT}px`;
		nameWrap.appendChild(el('i', { className: `codicon codicon-${structureIcon(node.kind)} structure-icon` }));
		const nameInput = /** @type {HTMLInputElement} */ (el('input', { className: 'text-input cell-input' }));
		nameInput.type = 'text';
		nameInput.placeholder = strings.schemaNamePlaceholder;
		nameInput.value = node.name || '';
		nameInput.setAttribute('data-role', 'structure-name');
		const refreshNameError = () => updateFieldError(nameInput, strings.schemaNameRequiredError, !nameInput.value.trim());
		bindText(
			nameInput,
			(v) => {
				node.name = v;
				refreshNameError();
			},
			postEditDebounced,
			postEdit,
		);
		refreshNameError();
		nameWrap.appendChild(nameInput);
		nameTd.appendChild(nameWrap);
		row.appendChild(nameTd);

		// --- Kind ---
		const kindTd = el('td', { className: 'col-kind' });
		const kindSelect = /** @type {HTMLSelectElement} */ (el('select', { className: 'text-input cell-input' }));
		const kinds = structureKindOptions();
		if (!kinds.some((k) => k.value === node.kind)) {
			// A kind that this file type does not offer (only reachable from
			// hand-edited TOML) still has to be displayed rather than silently
			// showing the first option instead.
			kinds.unshift({ value: node.kind, label: node.kind + strings.generatorNotFoundSuffix });
		}
		for (const kind of kinds) {
			const option = /** @type {HTMLOptionElement} */ (el('option', { text: kind.label }));
			option.value = kind.value;
			kindSelect.appendChild(option);
		}
		kindSelect.value = node.kind;
		kindSelect.addEventListener('change', () => {
			const before = node.kind;
			node.kind = /** @type {StructureNode['kind']} */ (kindSelect.value);
			if (isLeafKind(node.kind) || node.kind === 'children' || before === 'children') {
				// A leaf carries a mapping instead of children — and the nodes
				// below nested records read another table's columns than the
				// ones below an object. Either way the subtree would not mean
				// what it meant: drop it rather than keep it around.
				node.children = [];
			}
			if (node.kind === 'children') {
				// The only table that can be nested is chosen right away.
				const candidates = childTableOptions(owner);
				node.table = candidates.length === 1 ? candidates[0].label : '';
				node.via = candidates.length === 1 && candidates[0].via.length === 1 ? candidates[0].via[0] : '';
			} else {
				delete node.table;
				delete node.via;
			}
			postEdit();
			render();
		});
		kindTd.appendChild(wrapSelectWithChevron(kindSelect));
		row.appendChild(kindTd);

		// --- Value type (JSON only, leaves only) ---
		if (showValueType) {
			const typeTd = el('td', { className: 'col-kind' });
			if (isLeafKind(node.kind)) {
				const typeSelect = /** @type {HTMLSelectElement} */ (el('select', { className: 'text-input cell-input' }));
				for (const type of [
					{ value: 'auto', label: strings.schemaValueTypeAuto },
					{ value: 'string', label: strings.schemaValueTypeString },
					{ value: 'number', label: strings.schemaValueTypeNumber },
					{ value: 'integer', label: strings.schemaValueTypeInteger },
					{ value: 'boolean', label: strings.schemaValueTypeBoolean },
				]) {
					const option = /** @type {HTMLOptionElement} */ (el('option', { text: type.label }));
					option.value = type.value;
					typeSelect.appendChild(option);
				}
				typeSelect.value = node.valueType || 'auto';
				typeSelect.addEventListener('change', () => {
					node.valueType = typeSelect.value;
					postEdit();
				});
				typeTd.appendChild(wrapSelectWithChevron(typeSelect));
			}
			row.appendChild(typeTd);
		}

		// --- Mapping: where the value comes from, and the value itself ---
		const sourceKindTd = el('td', { className: 'col-source-kind' });
		const sourceTd = el('td', { className: 'col-source' });
		if (isLeafKind(node.kind)) {
			const sourceKindSelect = /** @type {HTMLSelectElement} */ (el('select', { className: 'text-input cell-input' }));
			for (const kind of [
				{ value: 'column', label: strings.mappingSourceKindColumn },
				{ value: 'constant', label: strings.mappingSourceKindConstant },
			]) {
				const option = /** @type {HTMLOptionElement} */ (el('option', { text: kind.label }));
				option.value = kind.value;
				sourceKindSelect.appendChild(option);
			}
			sourceKindSelect.value = node.sourceKind === 'constant' ? 'constant' : 'column';
			sourceKindTd.appendChild(wrapSelectWithChevron(sourceKindSelect));

			const rebuildSource = () => {
				sourceTd.innerHTML = '';
				sourceTd.appendChild(node.sourceKind === 'constant' ? buildConstantInput(node) : buildColumnSelect(node, owner));
			};
			sourceKindSelect.addEventListener('change', () => {
				node.sourceKind = /** @type {StructureNode['sourceKind']} */ (sourceKindSelect.value);
				// The two source kinds mean completely different things —
				// keeping the old text as a column name (or vice versa) would
				// only produce a confusing "not found".
				node.source = '';
				postEdit();
				rebuildSource();
			});
			rebuildSource();
		} else if (node.kind === 'children') {
			// Nested records: the two mapping cells say whose records they are
			// and by which of their foreign keys they belong to the record
			// being written.
			const candidates = childTableOptions(owner);
			const tableSelect = /** @type {HTMLSelectElement} */ (el('select', { className: 'text-input cell-input' }));
			tableSelect.setAttribute('aria-label', strings.schemaChildrenTableLabel);
			populateSelectOptions(
				tableSelect,
				candidates.map((candidate) => candidate.label),
				(node.table || '').trim(),
				candidates.length > 0 ? strings.schemaChildrenTableEmptyOption : strings.schemaChildrenNoTables,
				strings.mappingColumnNotFoundSuffix,
			);
			const viaSelect = /** @type {HTMLSelectElement} */ (el('select', { className: 'text-input cell-input' }));
			viaSelect.setAttribute('aria-label', strings.schemaChildrenViaLabel);
			const linksOf = (label) => (candidates.find((candidate) => candidate.label === label) || { via: [] }).via;
			const refresh = () => {
				const table = (node.table || '').trim();
				const links = linksOf(table);
				// The cell is narrow and a logical name long: the whole of it as a tooltip.
				tableSelect.title = table;
				updateFieldError(
					tableSelect,
					table ? strings.schemaChildrenTableNotFoundError : strings.schemaChildrenTableRequiredError,
					!table || !candidates.some((candidate) => candidate.label === table),
				);
				populateSelectOptions(viaSelect, links, (node.via || '').trim(), strings.schemaChildrenViaEmptyOption, strings.mappingColumnNotFoundSuffix);
				viaSelect.disabled = !table;
				updateFieldError(viaSelect, strings.schemaChildrenViaRequiredError, !!table && !links.includes((node.via || '').trim()));
			};
			tableSelect.addEventListener('change', () => {
				node.table = tableSelect.value;
				const links = linksOf(node.table);
				node.via = links.length === 1 ? links[0] : '';
				// What lay below read the columns of the table chosen before.
				node.children = [];
				postEdit();
				render();
			});
			viaSelect.addEventListener('change', () => {
				node.via = viaSelect.value;
				postEdit();
				refresh();
			});
			refresh();
			sourceKindTd.appendChild(wrapSelectWithChevron(tableSelect));
			sourceTd.appendChild(wrapSelectWithChevron(viaSelect));
		}
		row.appendChild(sourceKindTd);
		row.appendChild(sourceTd);

		// --- Actions ---
		const actionsTd = el('td', { className: 'col-actions col-actions-wide' });
		const actions = el('div', { className: 'row-actions' });
		actions.appendChild(
			renderRowActionButton('add', strings.schemaAddChildLabel, () => {
				node.children = (node.children || []).concat([createStructureNode('value')]);
				postEdit();
				render();
				focusLastStructureName();
			}, { disabled: isLeafKind(node.kind) }),
		);
		actions.appendChild(
			renderRowActionButton('chevron-up', strings.schemaMoveNodeUpLabel, () => moveStructureNode(siblings, index, -1), {
				disabled: index === 0,
			}),
		);
		actions.appendChild(
			renderRowActionButton('chevron-down', strings.schemaMoveNodeDownLabel, () => moveStructureNode(siblings, index, 1), {
				disabled: index === siblings.length - 1,
			}),
		);
		actions.appendChild(
			renderRowActionButton('trash', strings.schemaRemoveNodeLabel, () => {
				siblings.splice(index, 1);
				postEdit();
				render();
			}, { danger: true }),
		);
		actionsTd.appendChild(actions);
		row.appendChild(actionsTd);
		row.appendChild(el('td', { className: 'col-spacer' }));
		return row;
	}

	/**
	 * Icon of a node kind: the literal notation for each concept, so the tree
	 * reads at a glance — braces for an object, brackets for an array, the `@`
	 * that marks an attribute in XPath, and quotes for a text value.
	 */
	function structureIcon(kind) {
		switch (kind) {
			case 'object':
				return 'symbol-namespace';
			case 'array':
				return 'symbol-array';
			case 'attribute':
				return 'mention';
			case 'children':
				return 'type-hierarchy-sub';
			default:
				return 'symbol-string';
		}
	}

	/** Moves a node one position up (-1) or down (+1) among its siblings. */
	function moveStructureNode(siblings, index, delta) {
		const target = index + delta;
		if (target < 0 || target >= siblings.length) {
			return;
		}
		const [node] = siblings.splice(index, 1);
		siblings.splice(target, 0, node);
		postEdit();
		render();
	}

	/** Flat structure with one mapped leaf per written column (see structureFromColumns in src/table/model.ts). */
	function structureFromColumns() {
		return state.columns
			.filter((column) => !column.hidden && (column.name || '').trim() !== '')
			.map((column) => ({
				name: column.name.trim(),
				kind: /** @type {StructureNode['kind']} */ ('value'),
				valueType: 'auto',
				sourceKind: /** @type {StructureNode['sourceKind']} */ ('column'),
				source: column.name.trim(),
				children: [],
			}));
	}

	/** Focuses the name field of the row just added, so it can be typed straight away. */
	function focusLastStructureName() {
		const inputs = app.querySelectorAll('input[data-role="structure-name"]');
		const last = inputs[inputs.length - 1];
		if (last instanceof HTMLInputElement) {
			last.focus();
		}
	}

	/** Empty state of the structure tab (same layout as the columns tab's). */
	function renderStructureEmptyState(icon, text, actionLabel, onAction) {
		const empty = el('div', { className: 'empty-state' });
		empty.appendChild(el('i', { className: `codicon codicon-${icon}` }));
		empty.appendChild(el('p', { text }));
		const link = el('button', { className: 'link-button', text: actionLabel });
		link.type = 'button';
		link.addEventListener('click', onAction);
		empty.appendChild(link);
		return empty;
	}

	/**
	 * Column picker of a leaf. Deliberately offers hidden columns too:
	 * `hidden` keeps a column out of the *default* structure, but an explicitly
	 * mapped one is written — the mapping is the deliberate choice.
	 * @param {StructureNode} node
	 * @param {string} [owner] The table the leaf reads from (see flattenStructure): below nested records, theirs.
	 */
	function buildColumnSelect(node, owner) {
		const select = /** @type {HTMLSelectElement} */ (el('select', { className: 'text-input cell-input' }));
		const columnNames = structureColumns(owner || '');
		populateSelectOptions(
			select,
			columnNames,
			(node.source || '').trim(),
			strings.mappingColumnEmptyOption,
			strings.mappingColumnNotFoundSuffix,
		);
		const refreshError = () => {
			const value = select.value.trim();
			const notFound = !!value && !columnNames.includes(value);
			updateFieldError(
				select,
				value ? strings.mappingColumnNotFoundError : strings.mappingColumnRequiredError,
				!value || notFound,
			);
		};
		select.addEventListener('change', () => {
			node.source = select.value;
			postEdit();
			refreshError();
		});
		refreshError();
		return wrapSelectWithChevron(select);
	}

	// "Record layout" tab: the fixed-length field list. The fields sit next to
	// each other without a separator, so their order and widths alone decide
	// where a value starts and ends — which is why the grid also shows each
	// field's start offset and the resulting record length.

	/** Fixed column widths (px) of the layout grid — see STRUCTURE_COLUMN_WIDTHS. */
	const FIXED_COLUMN_WIDTHS = { column: 260, start: 80, width: 110, align: 130, pad: 140, actions: 118 };

	/** @returns {FixedField} A blank field (counterpart to createFixedField in src/table/model.ts). */
	function createFixedField(column) {
		return { column: column || '', width: FIXED_DEFAULT_WIDTH, align: 'left', pad: ' ' };
	}

	/** Layout with one field per written column (see fixedFieldsFromColumns in src/table/model.ts). */
	function fixedFieldsFromColumns() {
		return state.columns
			.filter((column) => !column.hidden && (column.name || '').trim() !== '')
			.map((column) => createFixedField(column.name.trim()));
	}

	/** Total record length in characters. */
	function fixedRecordLength(fields) {
		return fields.reduce((total, field) => total + Math.max(0, Math.trunc(field.width) || 0), 0);
	}

	function renderFixedLayoutTab() {
		const section = el('section', { className: 'tab-panel columns-section' });
		const fixed = state.output.fixed;

		const toolbar = el('div', { className: 'toolbar' });
		toolbar.appendChild(
			renderToolbarButton('add', strings.fixedAddFieldButton, () => {
				fixed.fields.push(createFixedField(''));
				postEdit();
				render();
				const inputs = app.querySelectorAll('select[data-role="fixed-column"]');
				const last = inputs[inputs.length - 1];
				if (last instanceof HTMLSelectElement) {
					last.focus();
				}
			}),
		);
		toolbar.appendChild(
			renderToolbarButton('list-tree', strings.fixedFromColumnsButton, () => {
				fixed.fields = fixedFieldsFromColumns();
				postEdit();
				render();
			}),
		);
		if (fixed.fields.length > 0) {
			toolbar.appendChild(
				renderToolbarButton('clear-all', strings.fixedClearButton, () => {
					fixed.fields = [];
					postEdit();
					render();
				}),
			);
		}
		section.appendChild(toolbar);
		section.appendChild(el('p', { className: 'hint', text: strings.fixedLayoutHint }));

		if (fixed.fields.length === 0) {
			section.appendChild(
				renderStructureEmptyState('symbol-ruler', strings.fixedEmptyText, strings.fixedEmptyAction, () => {
					fixed.fields = fixedFieldsFromColumns();
					postEdit();
					render();
				}),
			);
			return section;
		}

		const wrap = el('div', { className: 'columns-table-wrap' });
		const table = el('table', { className: 'columns-table structure-table' });
		table.appendChild(
			buildColGroup(['num', 'column', 'start', 'width', 'align', 'pad', 'actions'], FIXED_COLUMN_WIDTHS).colgroup,
		);

		const thead = el('thead');
		const headRow = el('tr');
		headRow.appendChild(el('th', { className: 'col-num' }));
		headRow.appendChild(el('th', { text: strings.fixedColHeaderColumn }));
		headRow.appendChild(el('th', { className: 'col-num-value', text: strings.fixedColHeaderStart }));
		headRow.appendChild(el('th', { text: strings.fixedColHeaderWidth }));
		headRow.appendChild(el('th', { text: strings.fixedColHeaderAlign }));
		headRow.appendChild(el('th', { text: strings.fixedColHeaderPad }));
		headRow.appendChild(el('th', { className: 'col-actions col-actions-wide' }));
		headRow.appendChild(el('th', { className: 'col-spacer' }));
		thead.appendChild(headRow);
		table.appendChild(thead);

		const tbody = el('tbody');
		let offset = 0;
		fixed.fields.forEach((field, index) => {
			tbody.appendChild(renderFixedFieldRow(field, index, offset));
			offset += Math.max(0, Math.trunc(field.width) || 0);
		});
		table.appendChild(tbody);

		wrap.appendChild(table);
		section.appendChild(wrap);
		section.appendChild(
			el('p', {
				className: 'hint record-length',
				text: strings.fixedRecordLengthLabel.replace('{0}', String(fixedRecordLength(fixed.fields))),
			}),
		);
		return section;
	}

	/**
	 * One row of the layout grid.
	 * @param {FixedField} field
	 * @param {number} index
	 * @param {number} offset 0-based start position of this field in the line.
	 */
	function renderFixedFieldRow(field, index, offset) {
		const fields = state.output.fixed.fields;
		const row = el('tr');
		row.appendChild(el('td', { className: 'col-num', text: String(index + 1) }));

		// --- Column ---
		const columnTd = el('td');
		const columnSelect = /** @type {HTMLSelectElement} */ (el('select', { className: 'text-input cell-input' }));
		columnSelect.setAttribute('data-role', 'fixed-column');
		const columnNames = state.columns.map((c) => (c.name || '').trim()).filter((name) => name !== '');
		populateSelectOptions(
			columnSelect,
			columnNames,
			(field.column || '').trim(),
			strings.mappingColumnEmptyOption,
			strings.mappingColumnNotFoundSuffix,
		);
		const refreshColumnError = () => {
			const value = columnSelect.value.trim();
			const notFound = !!value && !columnNames.includes(value);
			updateFieldError(
				columnSelect,
				value ? strings.mappingColumnNotFoundError : strings.mappingColumnRequiredError,
				!value || notFound,
			);
		};
		columnSelect.addEventListener('change', () => {
			field.column = columnSelect.value;
			postEdit();
			refreshColumnError();
		});
		refreshColumnError();
		columnTd.appendChild(wrapSelectWithChevron(columnSelect));
		row.appendChild(columnTd);

		// --- Start offset (derived from the widths before this field) ---
		// 1-based, because that is how fixed-length layouts are always
		// documented ("positions 1-10").
		row.appendChild(el('td', { className: 'col-num-value', text: String(offset + 1) }));

		// --- Width ---
		const widthTd = el('td');
		const widthInput = /** @type {HTMLInputElement} */ (el('input', { className: 'text-input cell-input' }));
		widthInput.type = 'text';
		widthInput.inputMode = 'numeric';
		widthInput.value = String(field.width);
		const refreshWidthError = () =>
			updateFieldError(widthInput, strings.fixedWidthInvalidError, !(Number(widthInput.value) > 0));
		bindText(
			widthInput,
			(v) => {
				// Keep whatever was typed as a number; the validation marks a
				// zero or unparseable width rather than silently correcting it.
				field.width = Math.max(0, Math.trunc(Number(v)) || 0);
				refreshWidthError();
			},
			// A width change moves every following field, so the whole grid is
			// rebuilt on commit rather than only this row.
			postEditDebounced,
			() => {
				postEdit();
				render();
			},
		);
		refreshWidthError();
		widthTd.appendChild(widthInput);
		row.appendChild(widthTd);

		// --- Alignment ---
		const alignTd = el('td');
		const alignSelect = /** @type {HTMLSelectElement} */ (el('select', { className: 'text-input cell-input' }));
		for (const option of [
			{ value: 'left', label: strings.fixedAlignLeft },
			{ value: 'right', label: strings.fixedAlignRight },
		]) {
			const opt = /** @type {HTMLOptionElement} */ (el('option', { text: option.label }));
			opt.value = option.value;
			alignSelect.appendChild(opt);
		}
		alignSelect.value = field.align === 'right' ? 'right' : 'left';
		alignSelect.addEventListener('change', () => {
			field.align = /** @type {FixedField['align']} */ (alignSelect.value);
			postEdit();
		});
		alignTd.appendChild(wrapSelectWithChevron(alignSelect));
		row.appendChild(alignTd);

		// --- Padding character ---
		const padTd = el('td');
		const padSelect = /** @type {HTMLSelectElement} */ (el('select', { className: 'text-input cell-input' }));
		const padOptions = [
			{ value: ' ', label: strings.fixedPadSpace },
			{ value: '0', label: strings.fixedPadZero },
		];
		// A character hand-written into the TOML that is not on offer here is
		// still shown, instead of being silently replaced.
		if (field.pad && !padOptions.some((o) => o.value === field.pad)) {
			padOptions.push({ value: field.pad, label: field.pad });
		}
		for (const option of padOptions) {
			const opt = /** @type {HTMLOptionElement} */ (el('option', { text: option.label }));
			opt.value = option.value;
			padSelect.appendChild(opt);
		}
		padSelect.value = field.pad || ' ';
		padSelect.addEventListener('change', () => {
			field.pad = padSelect.value;
			postEdit();
		});
		padTd.appendChild(wrapSelectWithChevron(padSelect));
		row.appendChild(padTd);

		// --- Actions ---
		const actionsTd = el('td', { className: 'col-actions col-actions-wide' });
		const actions = el('div', { className: 'row-actions' });
		actions.appendChild(
			renderRowActionButton('chevron-up', strings.fixedMoveFieldUpLabel, () => moveFixedField(index, -1), {
				disabled: index === 0,
			}),
		);
		actions.appendChild(
			renderRowActionButton('chevron-down', strings.fixedMoveFieldDownLabel, () => moveFixedField(index, 1), {
				disabled: index === fields.length - 1,
			}),
		);
		actions.appendChild(
			renderRowActionButton('trash', strings.fixedRemoveFieldLabel, () => {
				fields.splice(index, 1);
				postEdit();
				render();
			}, { danger: true }),
		);
		actionsTd.appendChild(actions);
		row.appendChild(actionsTd);
		row.appendChild(el('td', { className: 'col-spacer' }));
		return row;
	}

	/** Moves a field one position up (-1) or down (+1) — this shifts every offset behind it. */
	function moveFixedField(index, delta) {
		const fields = state.output.fixed.fields;
		const target = index + delta;
		if (target < 0 || target >= fields.length) {
			return;
		}
		const [field] = fields.splice(index, 1);
		fields.splice(target, 0, field);
		postEdit();
		render();
	}

	/** Fixed-text input of a leaf. @param {StructureNode} node */
	function buildConstantInput(node) {
		const input = /** @type {HTMLInputElement} */ (el('input', { className: 'text-input cell-input' }));
		input.type = 'text';
		input.placeholder = strings.mappingConstantPlaceholder;
		input.value = node.source || '';
		bindText(
			input,
			(v) => {
				node.source = v;
			},
			postEditDebounced,
			postEdit,
		);
		return input;
	}

	// Generators: display text + warning checks (a small counterpart to
	// GeneratorBase.displayString/validate in src/generator/base.ts — the
	// webview works without module bundling, hence the duplication)

	/** @param {string} template @param {Record<string,string>} params */
	function fillDisplayTemplate(template, params) {
		return template.replace(/\{([^}]+)\}/g, (_m, name) => {
			const value = (params[name] || '').trim();
			return value === '' ? '?' : value;
		});
	}

	/**
	 * Parameter types that take free text and may therefore reference other
	 * columns of this table as `{column}` — the reference types pick an existing
	 * name from a list, `boolean` only knows true/false (counterpart to
	 * isTemplatableParameterType in src/generator/types.ts).
	 * @param {string} type
	 */
	function isTemplatableParamType(type) {
		return !['table', 'lookup', 'column', 'own_column', 'boolean'].includes(type);
	}

	/** `true` if a parameter value references a column instead of being one fixed value. @param {string} value */
	function hasParamTemplate(value) {
		return /\{[^{}]+\}/.test(value);
	}

	/** @param {string} id */
	function findGeneratorOption(id) {
		return generatorOptions.find((o) => o.id === id) || null;
	}

	/** Display text of a column's generator configuration (empty without a generator). @param {Column} column */
	function generatorDisplayString(column) {
		const config = column.generator;
		// FK columns show WHAT they reference — the grid has no reference columns
		// any more, so this is the only place the target is visible. Applies
		// without a stored generator too (older files): the foreign key generator
		// then applies implicitly.
		if ((config && config.id === 'foreign-key') || (!config?.id && column.fk)) {
			const table = column.fkTable.trim();
			const target = column.fkColumn.trim();
			if (!table || !target) {
				return strings.fkGeneratorUnset;
			}
			// A dashed arrow for a foreign key that is filled in afterwards.
			const text = (fkDeferredOf(column) ? strings.fkGeneratorDisplayDeferred : strings.fkGeneratorDisplay)
				.replace('{0}', table)
				.replace('{1}', target);
			// ...and which of its records: what the relationships say about it
			// (see the relationships tab). The conditions themselves where one
			// relationship has some, their number where several do.
			const entries = relationEntriesOf(column);
			if (entries.length === 0) {
				return text;
			}
			if (entries.length > 1) {
				return `${text} (${strings.fkGeneratorRelations.replace('{0}', String(entries.length))})`;
			}
			// ...and that such records are created where they are missing.
			const creates = relationCreatesMissing(entries[0].key) ? `; ${strings.fkGeneratorCreatesMissing}` : '';
			return `${text} (${fkConditionsText(entries[0].key.conditions)}${creates})`;
		}
		if (!config || !config.id) {
			return '';
		}
		const option = findGeneratorOption(config.id);
		if (!option) {
			return config.id + strings.generatorNotFoundSuffix;
		}
		if (config.id === 'combine') {
			// The template itself contains {column} placeholders — show it raw
			// instead of wrongly filling them as parameter placeholders.
			const template = (config.params.template || '').trim();
			return template ? `${option.label}: ${template}` : option.label;
		}
		if (config.id === 'sequence') {
			// Its pattern may hold {column} placeholders as well — the counterpart
			// to displayString in src/generator/builtins/sequence.ts.
			const value = (/** @type {string} */ name) => (config.params[name] || '').trim();
			const parts = [value('pattern') || `${value('start') || '1'}, ${Number(value('start') || '1') + Number(value('step') || '1')}, …`];
			if (value('restart_by')) {
				parts.push(`↻ ${value('restart_by')}`);
			}
			return `${option.label}: ${parts.join(' ')}`;
		}
		if (option.displayTemplate) {
			return `${option.label}: ${fillDisplayTemplate(option.displayTemplate, config.params)}`;
		}
		const parts = option.parameters
			.map((p) => {
				const value = (config.params[p.name] || '').trim();
				return value ? `${p.name}: ${value}` : '';
			})
			.filter((part) => part !== '');
		return parts.length > 0 ? `${option.label} (${parts.join(', ')})` : option.label;
	}

	/**
	 * What a `column` parameter refers to: the value of the nearest preceding
	 * `table`/`lookup` parameter (see boundReferenceValue in
	 * src/generator/base.ts).
	 * @param {GeneratorOption} option
	 * @param {GeneratorParameter} parameter
	 * @param {Record<string,string>} params
	 * @returns {{kind:'table'|'lookup',value:string} | null}
	 */
	function boundReference(option, parameter, params) {
		const index = option.parameters.indexOf(parameter);
		for (let i = index - 1; i >= 0; i--) {
			const candidate = option.parameters[i];
			const value = (params[candidate.name] || '').trim();
			if (candidate.type === 'table' || candidate.type === 'lookup') {
				return value ? { kind: candidate.type, value } : null;
			}
			if (candidate.type === 'own_column') {
				// A foreign key column of this table: the columns on offer are the
				// ones of the table it points at.
				const target = foreignKeyTarget(value);
				return target ? { kind: 'table', value: target } : null;
			}
		}
		return null;
	}

	/**
	 * The table a foreign key column of this table points at, or '' if `name`
	 * is no (complete) foreign key column — the counterpart to ownForeignKeysOf
	 * in src/generator/types.ts.
	 * @param {string} name
	 */
	function foreignKeyTarget(name) {
		const column = state.columns.find((c) => (c.name || '').trim() === name);
		return column && column.fk ? (column.fkTable || '').trim() : '';
	}

	// Dates as generator parameters — small counterparts to src/dateText.ts.

	/** A date, optionally with a time (`2026-01-31`, `2026-01-31T14:30`), normalized; null if it is none. @param {string} raw */
	function parseDateTimeText(raw) {
		const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(raw.trim());
		if (!match) {
			return null;
		}
		const [year, month, day, hour, minute, second] = match.slice(1).map((part) => Number(part || '0'));
		const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
		const real =
			date.getUTCFullYear() === year &&
			date.getUTCMonth() === month - 1 &&
			date.getUTCDate() === day &&
			hour < 24 &&
			minute < 60 &&
			second < 60;
		if (!real) {
			return null;
		}
		const two = (/** @type {number} */ n) => String(n).padStart(2, '0');
		return `${match[1]}-${match[2]}-${match[3]}T${two(hour)}:${two(minute)}:${two(second)}`;
	}

	/** A time of day as `HH:MM:SS`; null if it is none. @param {string} raw */
	function parseTimeText(raw) {
		const match = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(raw.trim());
		return match ? `${match[1]}:${match[2]}:${match[3] || '00'}` : null;
	}

	/** `today`, `now` and their shifted forms such as `today-90d`. @param {string} raw */
	function isRelativeMoment(raw) {
		return /^(today|now)\s*(?:[+-]\s*\d+\s*[dwmyh])?$/i.test(raw.trim());
	}

	/**
	 * `false` if two fixed values of the same kind (numbers, dates, times) are
	 * in the wrong order — the counterpart to isOrderedPair in
	 * src/generator/base.ts.
	 * @param {string} first
	 * @param {string} second
	 */
	function isOrderedPair(first, second) {
		const number = (/** @type {string} */ text) =>
			/^-?\d+([.,]\d+)?$/.test(text.trim()) ? Number(text.trim().replace(',', '.')) : null;
		const a = number(first);
		const b = number(second);
		if (a !== null && b !== null) {
			return a <= b;
		}
		const dateA = parseDateTimeText(first);
		const dateB = parseDateTimeText(second);
		if (dateA !== null && dateB !== null) {
			return dateA <= dateB;
		}
		const timeA = parseTimeText(first);
		const timeB = parseTimeText(second);
		if (timeA !== null && timeB !== null) {
			return timeA <= timeB;
		}
		return true;
	}

	/** Entries of a comma-separated value; "\," is a comma inside an entry (see splitList in src/generator/types.ts). @param {string} text */
	function splitList(text) {
		return text
			.split(/(?<!\\),/)
			.map((entry) => entry.replace(/\\,/g, ',').trim())
			.filter((entry) => entry !== '');
	}

	/**
	 * The parameter a built-in generator rejects beyond the checks every
	 * generator gets, or '' — the counterpart to the `validate` overrides in
	 * src/generator/builtins/ (date ranges, normal, choice, related).
	 * @param {GeneratorConfig} config
	 */
	function builtinParamProblem(config) {
		const value = (/** @type {string} */ name) => (config.params[name] || '').trim();
		const fixed = (/** @type {string} */ name) => value(name) !== '' && !hasParamTemplate(value(name));
		switch (config.id) {
			case 'date-range':
			case 'datetime-range':
				for (const name of ['min', 'max']) {
					const date = parseDateTimeText(value(name));
					const readable = isRelativeMoment(value(name)) || (date !== null && (config.id === 'datetime-range' || date.endsWith('T00:00:00')));
					if (fixed(name) && !readable) {
						return name;
					}
				}
				return '';
			case 'time-range':
				return ['min', 'max'].find((name) => fixed(name) && parseTimeText(value(name)) === null) || '';
			case 'normal':
				return fixed('stddev') && Number(value('stddev').replace(',', '.')) < 0 ? 'stddev' : '';
			case 'choice': {
				if (hasParamTemplate(value('values')) || hasParamTemplate(value('weights'))) {
					return '';
				}
				if (value('values') !== '' && splitList(value('values')).length === 0) {
					return 'values';
				}
				if (value('weights') === '') {
					return '';
				}
				const weights = splitList(value('weights'));
				const usable =
					weights.every((weight) => /^\d+([.,]\d+)?$/.test(weight)) &&
					weights.length === splitList(value('values')).length &&
					weights.some((weight) => Number(weight.replace(',', '.')) > 0);
				return usable ? '' : 'weights';
			}
			case 'related':
				return value('fk') !== '' && !foreignKeyTarget(value('fk')) ? 'fk' : '';
			default:
				return '';
		}
	}

	/**
	 * First warning about a column's generator configuration, or null — the same
	 * rules produce the Problems view diagnostics in the extension host (see
	 * validateTable in src/table/validation.ts).
	 * @param {Column} column
	 */
	function generatorWarning(column) {
		if (column.fk) {
			// The reference used to be checked on its own two selects; with those
			// gone the generator cell carries the message (the same rules produce
			// the Problems view entry, see src/table/validation.ts).
			const table = column.fkTable.trim();
			const ownLabel = ownTableLabel();
			if (!table) {
				return strings.fkTableRequiredError;
			}
			// A reference to the table itself is a hierarchy; its columns are the
			// ones in this form, not what the workspace list last saw of them.
			const toItself = ownLabel !== '' && table === ownLabel;
			const known = toItself ? { label: ownLabel, columns: ownColumnNames() } : tableOptions.find((t) => t.label === table);
			if (!known) {
				return strings.fkTableNotFoundError;
			}
			const target = column.fkColumn.trim();
			if (!target) {
				return strings.fkColumnRequiredError;
			}
			if (toItself && target === column.name.trim()) {
				return strings.fkSelfColumnError;
			}
			if (selfReferenceDepth(column) !== '' && !/^[1-9]\d*$/.test(selfReferenceDepth(column))) {
				return strings.fkMaxDepthError;
			}
			if (known.columns.length > 0 && !known.columns.includes(target)) {
				return strings.fkColumnNotFoundError;
			}
			for (const { key } of relationEntriesOf(column)) {
				for (let index = 0; index < key.conditions.length; index++) {
					const problems = fkConditionProblems(column, key.conditions[index], index);
					if (problems.length > 0) {
						return problems[0].message;
					}
				}
				const missingProblem = fkCreateMissingProblem(column, key);
				if (missingProblem) {
					return missingProblem;
				}
			}
			if (toItself && fkDeferredOf(column)) {
				// Not reachable through the dialog, which does not offer the box
				// for a hierarchy — a file edited by hand, or a table renamed.
				return strings.fkDeferredSelfError;
			}
		}
		const config = column.generator;
		if (!config || !config.id) {
			// Every column is expected to have a generator selected and
			// configured — the same rule produces the warning in the Problems
			// view. FK columns are exempt: they implicitly always use the
			// foreign key generator.
			return column.fk ? null : strings.genWarnNoGenerator;
		}
		const option = findGeneratorOption(config.id);
		if (!option) {
			return strings.genWarnNotFound;
		}
		if (option.fkOnly && !column.fk) {
			return strings.genWarnFkOnly;
		}
		if (column.fk && config.id !== 'foreign-key') {
			// No longer reachable through the UI (the picker is locked) — this
			// can only come from hand-edited TOML.
			return strings.genWarnFkMismatch;
		}
		const warning = paramValuesWarning(option, config.params, {
			ownColumnName: (column.name || '').trim(),
			ownColumns: state.columns.map((c) => (c.name || '').trim()),
			templates: true,
		});
		if (warning) {
			return warning;
		}
		const rejected = builtinParamProblem(config);
		return rejected ? strings.genWarnParamInvalid.replace('{0}', rejected) : null;
	}

	/**
	 * First warning about the values set for a generator's parameters, or null
	 * — for the generator of a column and for the file generator of the file
	 * type card alike (the counterpart to GeneratorBase.validate in
	 * src/generator/base.ts).
	 * @param {{parameters: GeneratorParameter[], orderedPairs?: [string,string][]}} option
	 * @param {Record<string,string>} params
	 * @param {{ownColumnName: string, ownColumns: string[], templates: boolean}} ctx
	 *   The column the values belong to ('' for a file generator), the columns of
	 *   this table a value may name, and whether a `{column}` in a value refers
	 *   to one — not for a file generator, whose values hold for the whole file.
	 */
	function paramValuesWarning(option, params, ctx) {
		for (const parameter of option.parameters) {
			const value = (params[parameter.name] || '').trim();
			if (value === '') {
				if (parameter.required) {
					return strings.genWarnParamMissing.replace('{0}', parameter.name);
				}
				continue;
			}
			// A value with {column} placeholders is not one fixed value but one
			// per record: only the referenced columns can be checked here, the
			// data type applies to the resolved value and is checked during the
			// run. This also covers the combine generator, whose template is
			// exactly such a value.
			if (ctx.templates && isTemplatableParamType(parameter.type) && hasParamTemplate(value)) {
				for (const match of value.matchAll(/\{([^{}]+)\}/g)) {
					const name = match[1].trim();
					if (name === ctx.ownColumnName || !ctx.ownColumns.includes(name)) {
						return strings.genWarnRefNotFound.replace('{0}', parameter.name).replace('{1}', name);
					}
				}
				continue;
			}
			switch (parameter.type) {
				case 'integer':
					if (!/^-?\d+$/.test(value)) {
						return strings.genWarnParamInvalid.replace('{0}', parameter.name);
					}
					break;
				case 'float':
				case 'decimal':
					if (!/^-?\d+([.,]\d+)?$/.test(value)) {
						return strings.genWarnParamInvalid.replace('{0}', parameter.name);
					}
					break;
				case 'boolean':
					if (value !== 'true' && value !== 'false') {
						return strings.genWarnParamInvalid.replace('{0}', parameter.name);
					}
					break;
				case 'table':
					if (!tableOptions.some((t) => t.label === value)) {
						return strings.genWarnRefNotFound.replace('{0}', parameter.name).replace('{1}', value);
					}
					break;
				case 'lookup':
					if (!lookupOptions.some((l) => l.name === value)) {
						return strings.genWarnRefNotFound.replace('{0}', parameter.name).replace('{1}', value);
					}
					break;
				case 'column': {
					const target = boundReference(option, parameter, params);
					if (!target) {
						break;
					}
					const columns =
						target.kind === 'table'
							? (tableOptions.find((t) => t.label === target.value) || { columns: [] }).columns
							: (lookupOptions.find((l) => l.name === target.value) || { columns: [] }).columns;
					if (columns.length > 0 && !columns.includes(value)) {
						return strings.genWarnRefNotFound.replace('{0}', parameter.name).replace('{1}', value);
					}
					break;
				}
				case 'own_column': {
					// A column of the own table: must exist and must not be the
					// generated column itself.
					if (value === ctx.ownColumnName || !ctx.ownColumns.includes(value)) {
						return strings.genWarnRefNotFound.replace('{0}', parameter.name).replace('{1}', value);
					}
					break;
				}
				default:
					if (parameter.choices && parameter.choices.length > 0 && !parameter.choices.includes(value)) {
						return strings.genWarnParamInvalid.replace('{0}', parameter.name);
					}
					break;
			}
		}
		// Pairs that have to be in order (min not above max) — declared by the
		// generator, so this needs no list of generators (see orderedPairs).
		for (const [first, second] of option.orderedPairs || []) {
			const a = (params[first] || '').trim();
			const b = (params[second] || '').trim();
			if (a !== '' && b !== '' && !hasParamTemplate(a) && !hasParamTemplate(b) && !isOrderedPair(a, b)) {
				return strings.genWarnParamInvalid.replace('{0}', first);
			}
		}
		return null;
	}

	/** Fixed column order of the grid, for buildColGroup (see common.js). */
	const COLUMN_ORDER = ['num', 'name', 'type', 'desc', 'pk', 'fk', 'uq', 'null', 'gen', 'actions'];

	function renderColumnsTab() {
		const section = el('section', { className: 'tab-panel columns-section' });

		const toolbar = el('div', { className: 'toolbar' });
		const addBtn = el('button', { className: 'toolbar-btn' });
		addBtn.type = 'button';
		addBtn.appendChild(el('i', { className: 'codicon codicon-add' }));
		addBtn.appendChild(document.createTextNode(strings.addColumnButton));
		addBtn.addEventListener('click', addColumn);
		toolbar.appendChild(addBtn);
		toolbar.appendChild(renderPreviewButton());
		toolbar.appendChild(
			renderAutoSizeColumnsButton({
				label: strings.autoSizeColumnsLabel,
				widths: columnWidths,
				onReset: (widths) => {
					vscode.postMessage({ type: 'columnWidths', columnWidths: widths });
					render();
				},
			}),
		);
		section.appendChild(toolbar);

		if (state.columns.length === 0) {
			const empty = el('div', { className: 'empty-state' });
			empty.appendChild(el('i', { className: 'codicon codicon-table' }));
			empty.appendChild(el('p', { text: strings.emptyStateText }));
			const link = el('button', { className: 'link-button', text: strings.emptyStateAction });
			link.type = 'button';
			link.addEventListener('click', addColumn);
			empty.appendChild(link);
			section.appendChild(empty);
			return section;
		}

		keyMarkRefreshers = [];
		section.appendChild(renderCompositeKeyHint());

		const wrap = el('div', { className: 'columns-table-wrap' });
		const table = el('table', { className: 'columns-table' });

		const { colgroup, cols } = buildColGroup(COLUMN_ORDER, columnWidths);
		table.appendChild(colgroup);

		const thead = el('thead');
		const headRow = el('tr');
		headRow.appendChild(el('th', { className: 'col-num' }));

		const thName = el('th', { className: 'col-name', text: strings.colHeaderName });
		const thType = el('th', { className: 'col-type', text: strings.colHeaderType });
		const thDesc = el('th', { className: 'col-desc', text: strings.colHeaderDescription });
		headRow.appendChild(thName);
		headRow.appendChild(thType);
		headRow.appendChild(thDesc);

		headRow.appendChild(el('th', { className: 'col-flag', text: strings.colHeaderPk }));
		headRow.appendChild(el('th', { className: 'col-flag', text: strings.colHeaderFk }));
		const thUnique = el('th', { className: 'col-flag', text: strings.colHeaderUnique });
		thUnique.title = strings.uniqueLabel;
		headRow.appendChild(thUnique);
		const thNull = el('th', { className: 'col-null', text: strings.colHeaderNull });
		thNull.title = strings.nullPercentLabel;
		headRow.appendChild(thNull);

		const thGen = el('th', { className: 'col-generator', text: strings.generatorColumnHeader });
		headRow.appendChild(thGen);

		headRow.appendChild(el('th', { className: 'col-actions col-actions-wide col-actions-columns' }));
		headRow.appendChild(el('th', { className: 'col-spacer' }));
		thead.appendChild(headRow);
		table.appendChild(thead);

		const resizableHeaders = {
			name: thName,
			type: thType,
			desc: thDesc,
			gen: thGen,
		};
		for (const { key, minWidth } of RESIZABLE_COLUMNS) {
			attachColumnResizeHandle(resizableHeaders[key], cols[key], key, minWidth, columnWidths, (widths) =>
				vscode.postMessage({ type: 'columnWidths', columnWidths: widths }),
			);
		}

		const tbody = el('tbody');
		state.columns.forEach((column, index) => {
			tbody.appendChild(renderColumnRow(column, index));
		});
		// Once all rows exist: a row built earlier could not yet see the keys of
		// the ones after it.
		refreshKeyMarks();
		table.appendChild(tbody);

		wrap.appendChild(table);
		section.appendChild(wrap);

		// Up to this point table-layout stays "auto" (see CSS) so that columns
		// without a manually set width can still settle on a content-based
		// width. Only once the table is really in the DOM (in the real layout,
		// not in this still-detached tree) can the width actually needed be
		// measured. Afterwards it switches to table-layout: fixed — only then
		// does a manually set <col> width reliably take effect (under "auto" a
		// specified <col> width is merely a hint that form fields in the cells,
		// for example, can override).
		pendingColumnSizing = () => fixColumnWidths(table, RESIZABLE_COLUMNS, resizableHeaders, cols, columnWidths);

		return section;
	}

	/**
	 * Re-checks what depends on the keys of the whole table, in every row: the
	 * "unique" checkbox (see renderUniqueCell), the "empty %" field (see
	 * renderNullPercentCell) and the line about a composite key. None of them
	 * depends on its own column alone: ticking a key or picking a foreign key
	 * target on one row can make another row's column the only primary key, or
	 * its foreign key the one that decides the records — or stop it from
	 * being that.
	 * @type {(() => void)[]}
	 */
	let keyMarkRefreshers = [];

	function refreshKeyMarks() {
		for (const refresh of keyMarkRefreshers) {
			refresh();
		}
	}

	/**
	 * The foreign key whose parent decides this table's records: the first one
	 * pointing at another table, unless a lookup list leads the table — the
	 * counterpart to outgoingFkColumn in src/table/model.ts. A foreign key that
	 * is filled in afterwards is passed over: the table it points at does not
	 * exist yet when the records are counted.
	 * @returns {Column | undefined}
	 */
	function drivingFkColumn() {
		if ((state.drivingLookup || '').trim()) {
			return undefined;
		}
		const name = state.name.trim();
		const schema = state.schema.trim();
		const ownLabel = name ? (schema ? `${schema}.${name}` : name) : '';
		return state.columns.find((c) => c.fk && !fkDeferredOf(c) && c.fkTable.trim() !== '' && c.fkTable.trim() !== ownLabel);
	}

	/**
	 * Why a column's share of empty values cannot be used, or '' if it can — the
	 * counterpart to validateNullShare in src/table/validation.ts.
	 * @param {Column} column
	 */
	function nullPercentError(column) {
		const raw = (column.nullPercent || '').trim();
		if (raw === '') {
			return '';
		}
		const text = raw.replace(',', '.');
		const percent = /^\d+(\.\d+)?$/.test(text) ? Number(text) : NaN;
		if (!(percent >= 0 && percent <= 100)) {
			return strings.nullPercentInvalidError;
		}
		if (percent === 0) {
			return '';
		}
		if (column.pk) {
			return strings.nullOnPkError;
		}
		return column === drivingFkColumn() ? strings.nullOnDrivingFkError : '';
	}

	/** The columns of the primary key, in grid order. */
	function primaryKeyColumns() {
		return state.columns.filter((c) => c.pk);
	}

	/**
	 * The grid cell saying that a column's values must be distinct. The table's
	 * only primary key column is unique whether marked or not, which the
	 * checkbox shows by being ticked and locked — the counterpart to
	 * uniqueColumns in src/table/model.ts.
	 * @param {Column} column
	 */
	function renderUniqueCell(column) {
		const cell = el('td', { className: 'col-flag' });
		const checkbox = renderFlagCheckbox(column, 'unique', strings.uniqueLabel);
		const refresh = () => {
			const keys = primaryKeyColumns();
			const implied = keys.length === 1 && keys[0] === column;
			checkbox.disabled = implied;
			checkbox.checked = implied || !!column.unique;
			checkbox.title = implied ? strings.uniqueImpliedLabel : strings.uniqueLabel;
		};
		keyMarkRefreshers.push(refresh);
		refresh();
		cell.appendChild(checkbox);
		return cell;
	}

	/**
	 * The line above the grid that says what a composite primary key means:
	 * its columns repeat on their own, only their combination is unique. Empty
	 * (and without height) while the key has fewer than two columns.
	 */
	function renderCompositeKeyHint() {
		const hint = el('p', { className: 'hint composite-key-hint' });
		const refresh = () => {
			const names = primaryKeyColumns().map((c) => (c.name || '').trim() || '?');
			hint.textContent = names.length > 1 ? strings.compositeKeyHint.replace('{0}', names.join(', ')) : '';
			hint.hidden = names.length < 2;
		};
		keyMarkRefreshers.push(refresh);
		refresh();
		return hint;
	}

	/**
	 * The grid cell for a column's share of empty values (NULL), in percent.
	 * @param {Column} column
	 */
	function renderNullPercentCell(column) {
		const cell = el('td', { className: 'col-null' });
		const input = /** @type {HTMLInputElement} */ (el('input', { className: 'text-input cell-input' }));
		input.type = 'text';
		input.inputMode = 'decimal';
		input.placeholder = '0';
		input.value = column.nullPercent || '';
		input.setAttribute('aria-label', strings.nullPercentLabel);
		const refresh = () => {
			const error = nullPercentError(column);
			updateFieldError(input, error, error !== '');
			if (!error) {
				// Without a problem to show, the tooltip says what the field is.
				input.title = strings.nullPercentLabel;
			}
		};
		keyMarkRefreshers.push(refresh);
		refresh();
		bindText(
			input,
			(v) => {
				column.nullPercent = v.trim();
				refresh();
			},
			postEditDebounced,
			postEdit,
		);
		cell.appendChild(input);
		return cell;
	}

	/**
	 * @param {Column} column
	 * @param {number} index
	 */
	function renderColumnRow(column, index) {
		const row = el('tr');

		row.appendChild(el('td', { className: 'col-num', text: String(index + 1) }));

		const nameTd = el('td');
		const nameInput = /** @type {HTMLInputElement} */ (el('input', { className: 'text-input cell-input' }));
		nameInput.type = 'text';
		nameInput.placeholder = strings.columnNamePlaceholder;
		nameInput.value = column.name || '';
		nameInput.setAttribute('data-role', 'column-name');
		bindText(
			nameInput,
			(v) => {
				column.name = v;
				// The line about a composite key names its columns.
				refreshKeyMarks();
			},
			postEditDebounced,
			postEdit,
		);
		nameTd.appendChild(nameInput);
		row.appendChild(nameTd);

		const typeTd = el('td');
		const select = /** @type {HTMLSelectElement} */ (el('select', { className: 'text-input cell-input' }));
		const types = COLUMN_TYPES.includes(column.type) ? COLUMN_TYPES : [column.type, ...COLUMN_TYPES];
		for (const type of types) {
			const opt = /** @type {HTMLOptionElement} */ (el('option', { text: type }));
			opt.value = type;
			if (type === column.type) {
				opt.selected = true;
			}
			select.appendChild(opt);
		}
		select.addEventListener('change', () => {
			column.type = select.value;
			postEdit();
		});
		typeTd.appendChild(wrapSelectWithChevron(select));
		row.appendChild(typeTd);

		const descTd = el('td');
		descTd.appendChild(
			renderMarkdownField(
				column.description,
				strings.columnDescriptionPlaceholder,
				(v) => {
					column.description = v;
				},
				postEditDebounced,
				postEdit,
				{
					autoGrow: true,
					rows: 1,
					ariaLabel: strings.colHeaderDescription,
					gridCell: true,
					onOpenLink: openRelativeLink,
				},
			),
		);
		row.appendChild(descTd);

		// Built before the two key checkboxes: whether a column may have empty
		// values depends on both, so both refresh its mark.
		const nullCell = renderNullPercentCell(column);

		const pkTd = el('td', { className: 'col-flag' });
		pkTd.appendChild(renderFlagCheckbox(column, 'pk', strings.primaryKeyLabel, refreshKeyMarks));
		row.appendChild(pkTd);

		// Build the generator cell first: the FK picker and the FK checkbox both
		// refresh it, since the reference is shown as the generator's display
		// text (there are no reference columns in the grid any more).
		const genCell = renderGeneratorCell(column);

		const fkTd = el('td', { className: 'col-flag' });
		fkTd.appendChild(
			renderFlagCheckbox(column, 'fk', strings.foreignKeyLabel, () => {
				if (column.fk) {
					// Ticking FK automatically (and permanently) assigns the foreign
					// key generator — the generator picker is locked for FK columns.
					column.generator = { id: 'foreign-key', params: {} };
					postEdit();
					genCell.rebuild();
					// …and asks straight away what it points at; cancelling without
					// a target unticks again, so the click simply had no effect.
					openFkPicker(
						column,
						() => {
							genCell.rebuild();
							refreshKeyMarks();
						},
						() => {
							if (!column.fkTable.trim()) {
								column.fk = false;
								delete column.generator;
								postEdit();
								render();
							}
						},
					);
					return;
				}
				// Unticking drops both the generator and the (now meaningless) target.
				if (column.generator && column.generator.id === 'foreign-key') {
					delete column.generator;
				}
				column.fkTable = '';
				column.fkColumn = '';
				// What the relationships said about it named columns of the table it pointed at.
				dropRelationKeys(column.name);
				delete column.fkDeferred;
				postEdit();
				genCell.rebuild();
				refreshKeyMarks();
			}, true),
		);
		row.appendChild(fkTd);
		row.appendChild(renderUniqueCell(column));
		row.appendChild(nullCell);
		row.appendChild(genCell.element);

		const actionsTd = el('td', { className: 'col-actions col-actions-wide col-actions-columns' });
		const actions = el('div', { className: 'row-actions' });
		actions.appendChild(genCell.pencil);
		actions.appendChild(
			renderRowActionButton('chevron-up', strings.moveColumnUpLabel, () => moveColumn(index, -1), {
				disabled: index === 0,
				action: 'move-up',
			}),
		);
		actions.appendChild(
			renderRowActionButton('chevron-down', strings.moveColumnDownLabel, () => moveColumn(index, 1), {
				disabled: index === state.columns.length - 1,
				action: 'move-down',
			}),
		);
		actions.appendChild(renderHideToggle(column, row));
		actions.appendChild(
			renderRowActionButton('trash', strings.removeColumnLabel, () => removeColumn(index), { danger: true }),
		);
		actionsTd.appendChild(actions);
		row.appendChild(actionsTd);

		// Empty filler cell matching the filler column in the header (see
		// renderColGroup): it absorbs the remaining space instead of stretching
		// the content columns.
		row.appendChild(el('td', { className: 'col-spacer' }));

		return row;
	}

	/**
	 * Builds a column's generator cell: a select over all applicable generators
	 * (the selected option shows the configuration's display text rather than
	 * just the name) plus a pencil button that opens the parameter dialog. On
	 * warnings (see generatorWarning) the cell is marked; the full message lives
	 * in the Problems view and as a tooltip on the cell.
	 * @param {Column} column
	 */
	function renderGeneratorCell(column) {
		const td = el('td', { className: 'col-generator' });
		const wrap = el('span', { className: 'generator-cell-row' });
		td.appendChild(wrap);

		const select = /** @type {HTMLSelectElement} */ (el('select', { className: 'text-input cell-input' }));
		const pencil = /** @type {HTMLButtonElement} */ (el('button', { className: 'icon-button generator-edit-btn' }));
		pencil.type = 'button';
		pencil.title = strings.generatorEditParamsLabel;
		pencil.setAttribute('aria-label', strings.generatorEditParamsLabel);
		pencil.appendChild(el('i', { className: 'codicon codicon-edit' }));

		/** Rebuilds the select to match the column's current FK state. */
		function rebuildSelect() {
			select.innerHTML = '';
			const emptyOption = /** @type {HTMLOptionElement} */ (el('option', { text: strings.generatorEmptyOption }));
			emptyOption.value = '';
			select.appendChild(emptyOption);

			const available = generatorOptions.filter((o) => !o.fkOnly || column.fk);
			const builtins = available.filter((o) => !o.custom);
			const customs = available.filter((o) => o.custom);

			const appendGroup = (label, options) => {
				if (options.length === 0) {
					return;
				}
				const group = /** @type {HTMLOptGroupElement} */ (el('optgroup'));
				group.label = label;
				for (const option of options) {
					const opt = /** @type {HTMLOptionElement} */ (el('option', { text: option.label }));
					opt.value = option.id;
					// The dropdown is drawn natively, so its tooltip cannot render
					// Markdown - it gets the description as readable plain text
					// rather than raw asterisks and backticks (the sidebar shows
					// the same text rendered).
					opt.title = markdownToPlainText(option.description, 600);
					group.appendChild(opt);
				}
				select.appendChild(group);
			};
			appendGroup(strings.generatorBuiltinGroupLabel, builtins);
			appendGroup(strings.generatorCustomGroupLabel, customs);

			// Still display a generator that is set but no longer available (e.g.
			// its .tdgen was deleted or renamed) instead of discarding it. FK
			// columns without a stored generator show the (implicitly applied)
			// foreign key generator rather than "— none —".
			const currentId = column.generator ? column.generator.id : column.fk ? 'foreign-key' : '';
			if (currentId && !available.some((o) => o.id === currentId)) {
				const opt = /** @type {HTMLOptionElement} */ (
					el('option', { text: currentId + strings.generatorNotFoundSuffix })
				);
				opt.value = currentId;
				select.appendChild(opt);
			}
			select.value = currentId;
			// FK columns always use the foreign key generator (assigned
			// automatically via the FK checkbox) — the picker is locked.
			select.disabled = column.fk;
		}

		/** Refreshes the display text, the pencil state and the warning marker. */
		function refresh() {
			// FK columns without a stored generator implicitly use the foreign
			// key generator (see rebuildSelect).
			const effectiveId = column.generator ? column.generator.id : column.fk ? 'foreign-key' : '';
			const option = effectiveId ? findGeneratorOption(effectiveId) : null;
			// The selected option shows the configuration's display text
			// (displayString) rather than just the generator name.
			for (const opt of select.options) {
				if (opt.value === '') {
					continue;
				}
				const optOption = findGeneratorOption(opt.value);
				if (effectiveId && opt.value === effectiveId) {
					opt.textContent = generatorDisplayString(column) || (optOption ? optOption.label : opt.value);
				} else if (optOption) {
					opt.textContent = optOption.label;
				}
			}
			// On an FK column the pencil edits the REFERENCE (the picker); for any
			// other generator it opens the parameter dialog, and is disabled when
			// there is nothing to configure.
			pencil.disabled = column.fk ? false : !option || option.parameters.length === 0;
			pencil.title = column.fk ? strings.fkPickerTitle : strings.generatorEditParamsLabel;
			const warning = generatorWarning(column);
			wrap.classList.toggle('has-warning-cell', !!warning);
			select.classList.toggle('has-warning', !!warning);
			if (warning) {
				select.title = warning;
			} else {
				select.title = effectiveId ? generatorDisplayString(column) : '';
			}
		}

		function rebuild() {
			rebuildSelect();
			refresh();
		}

		select.addEventListener('change', () => {
			const id = select.value;
			// Deep copy: the configuration in place beforehand must survive the
			// switch unchanged, so Cancel can put it back exactly as it was.
			const before = column.generator
				? { id: column.generator.id, params: { ...column.generator.params } }
				: null;
			if (!id) {
				delete column.generator;
			} else {
				column.generator = { id, params: before && before.id === id ? before.params : {} };
			}
			postEdit();
			refresh();
			// Offer the parameter dialog right away if the new generator has
			// parameters — it saves the second click on the pencil.
			const option = id ? findGeneratorOption(id) : null;
			if (option && option.parameters.length > 0) {
				openParamDialog(column, option, refresh, { restore: before, onRestored: rebuild });
			}
		});

		pencil.addEventListener('click', () => {
			if (column.fk) {
				openFkPicker(column, refresh);
				return;
			}
			const config = column.generator;
			const option = config ? findGeneratorOption(config.id) : null;
			if (option) {
				openParamDialog(column, option, refresh);
			}
		});

		wrap.appendChild(wrapSelectWithChevron(select));

		rebuild();
		// The pencil belongs to this cell in meaning, but is rendered with the
		// row actions (see renderColumnRow): only that column sticks to the
		// right edge of the grid, so the button stays reachable on wide tables
		// instead of scrolling out of sight with the generator column.
		return { element: td, pencil, refresh, rebuild };
	}

	/** Tears down an open parameter dialog (at most one at a time); `true` keeps the changes, otherwise they are discarded. @type {((keepChanges?: boolean) => void) | null} */
	let closeParamDialog = null;
	/**
	 * Closes the dialog without writing anything back — for the case where the
	 * document was replaced externally (e.g. undo/git): the dialog would then be
	 * editing a stale column state, and further input would go nowhere.
	 * @type {(() => void) | null}
	 */
	let abandonParamDialog = null;

	/** Closes the dialog like "Cancel" (discarding the changes). */
	function dismissParamDialog() {
		if (closeParamDialog) {
			closeParamDialog(false);
		}
	}

	/**
	 * Remembers which element has the focus and returns a function that gives it
	 * back — a dialog calls it when it closes, so the keyboard continues where
	 * the dialog was opened. An element that a re-render has replaced in the
	 * meantime is left alone.
	 */
	function rememberFocus() {
		const previous = document.activeElement;
		return () => {
			if (previous instanceof HTMLElement && previous.isConnected) {
				previous.focus();
			}
		};
	}

	/**
	 * A generator's parameter dialog (a VS-Code-style modal inside the
	 * webview): one input per parameter matching its data type — a picker for
	 * predefined value lists and reference types (table/lookup/column),
	 * date/time fields, number fields, otherwise free input. Values are written
	 * straight into the column configuration; **Done** keeps them, **Cancel**
	 * (including X/Escape/clicking outside) restores the state at opening time.
	 * @param {Column} column
	 * @param {GeneratorOption} option
	 * @param {() => void} onChanged Refreshes the generator cell (display text + warning).
	 * @param {{restore?: GeneratorConfig | null, onRestored?: () => void}} [revert]
	 *   What Cancel restores when the dialog was opened by SWITCHING generator:
	 *   `restore` is the configuration in place beforehand (`null` = none was
	 *   set). Without it, Cancel only takes back the parameters, which would
	 *   leave the newly chosen generator standing - not what "cancel" means
	 *   when the choice itself is what opened the dialog.
	 */
	function openParamDialog(column, option, onChanged, revert) {
		dismissParamDialog();
		if (!column.generator) {
			return;
		}
		const params = column.generator.params;
		// State at opening time, to restore it on cancel.
		const originalParams = JSON.parse(JSON.stringify(params));
		const restoreFocus = rememberFocus();

		const overlay = el('div', { className: 'dialog-overlay' });
		const dialog = el('div', { className: 'param-dialog card' });
		dialog.setAttribute('role', 'dialog');
		dialog.setAttribute('aria-modal', 'true');
		dialog.setAttribute('aria-label', option.label);

		const titleRow = el('div', { className: 'param-dialog-title' });
		const heading = el('h3');
		heading.appendChild(el('i', { className: 'codicon codicon-settings-gear param-dialog-icon' }));
		heading.appendChild(document.createTextNode(option.label));
		titleRow.appendChild(heading);
		const closeBtn = el('button', { className: 'icon-button param-dialog-close' });
		closeBtn.type = 'button';
		closeBtn.title = strings.generatorCancelLabel;
		closeBtn.setAttribute('aria-label', strings.generatorCancelLabel);
		closeBtn.appendChild(el('i', { className: 'codicon codicon-close' }));
		closeBtn.addEventListener('click', () => dismissParamDialog());
		titleRow.appendChild(closeBtn);
		dialog.appendChild(titleRow);

		if (option.description) {
			// A custom generator documents itself in markdown (the same text the
			// picker shows as a tooltip) — rendered, not raw, so its paragraphs
			// and lists stay readable instead of collapsing into one blob.
			dialog.appendChild(renderMarkdownText('hint param-dialog-desc md-preview md-static', option.description));
		}

		const controls = createParamControls({
			option,
			params,
			// Columns of the own table — excluding the column being configured;
			// their values apply to the same records.
			ownColumns: () => state.columns.map((c) => (c.name || '').trim()).filter((name) => name && name !== (column.name || '').trim()),
			templates: true,
			onChanged,
		});

		if (option.parameters.length === 0) {
			dialog.appendChild(el('p', { className: 'hint', text: strings.generatorDialogNoParams }));
		} else if (option.parameters.some((parameter) => isTemplatableParamType(parameter.type))) {
			dialog.appendChild(el('p', { className: 'hint param-dialog-desc', text: strings.generatorTemplateHint }));
		}

		for (const parameter of option.parameters) {
			dialog.appendChild(controls.field(parameter));
		}

		// Footer: Done keeps the values, Cancel restores the state at opening
		// time (X/Escape/clicking outside act as Cancel).
		const footer = el('div', { className: 'param-dialog-footer' });
		const cancelBtn = el('button', { className: 'toolbar-btn', text: strings.generatorCancelLabel });
		cancelBtn.type = 'button';
		cancelBtn.addEventListener('click', () => dismissParamDialog());
		const doneBtn = el('button', { className: 'button-primary', text: strings.generatorDoneLabel });
		doneBtn.type = 'button';
		doneBtn.addEventListener('click', () => {
			if (closeParamDialog) {
				closeParamDialog(true);
			}
		});
		footer.appendChild(cancelBtn);
		footer.appendChild(doneBtn);
		dialog.appendChild(footer);

		overlay.appendChild(dialog);
		document.body.appendChild(overlay);

		overlay.addEventListener('mousedown', (event) => {
			if (event.target === overlay) {
				dismissParamDialog();
			}
		});
		/** @param {KeyboardEvent} event */
		const onKeyDown = (event) => {
			if (event.key === 'Escape') {
				event.stopPropagation();
				dismissParamDialog();
			}
		};
		document.addEventListener('keydown', onKeyDown, true);

		const cleanup = () => {
			closeParamDialog = null;
			abandonParamDialog = null;
			document.removeEventListener('keydown', onKeyDown, true);
			overlay.remove();
			restoreFocus();
		};
		abandonParamDialog = cleanup;
		closeParamDialog = (keepChanges) => {
			cleanup();
			if (!keepChanges) {
				if (revert) {
					// The dialog was opened by switching generator: take the whole
					// switch back, not just the parameters.
					if (revert.restore) {
						column.generator = { id: revert.restore.id, params: { ...revert.restore.params } };
					} else {
						delete column.generator;
					}
				} else {
					// Cancel: discard every change made in this dialog.
					for (const key of Object.keys(params)) {
						delete params[key];
					}
					Object.assign(params, originalParams);
				}
			}
			postEdit();
			if (!keepChanges && revert && revert.onRestored) {
				// The select still shows the discarded choice - it has to be
				// rebuilt, not merely refreshed.
				revert.onRestored();
			}
			onChanged();
			// Perform a re-render that was deferred while the dialog was open.
			deferredRender.flushIfIdle();
		};

		// Focus the first input so the dialog can be filled in from the keyboard
		// right away.
		const firstControl = dialog.querySelector('input, select');
		if (firstControl instanceof HTMLElement) {
			firstControl.focus();
		}
	}

	/**
	 * The input controls of a generator's parameters: predefined value lists,
	 * reference types (table/lookup/column), date/time fields, number fields,
	 * otherwise free input. Shared by the parameter dialog of a column and by
	 * the file type card, which shows the parameters of a file generator. Values
	 * are written straight into `params`.
	 * @param {object} setup
	 * @param {{parameters: GeneratorParameter[]}} setup.option The generator whose parameters these are.
	 * @param {Record<string,string>} setup.params The values, by parameter name; an emptied one is removed.
	 * @param {() => string[]} setup.ownColumns The columns of this table an `own_column` parameter offers.
	 * @param {boolean} setup.templates Whether a value may reference other columns as `{column}` (not for a file generator).
	 * @param {() => void} setup.onChanged Invoked after every change of a value.
	 * @returns {{field: (parameter: GeneratorParameter) => HTMLElement}}
	 */
	function createParamControls(setup) {
		const { option, params } = setup;
		/** Refill callbacks of the `column` parameter selects, invoked when their bound parameter changes. @type {(() => void)[]} */
		const dependentRefreshers = [];
		const refreshDependents = () => {
			for (const refresh of dependentRefreshers) {
				refresh();
			}
		};

		/**
		 * One parameter as a form field: its name, its control, its description.
		 * @param {GeneratorParameter} parameter
		 */
		function field(parameter) {
			const holder = el('div', { className: 'field param-field' });
			holder.appendChild(el('label', { text: parameter.name + (parameter.required ? strings.generatorRequiredSuffix : '') }));
			holder.appendChild(renderParamControl(parameter));
			if (parameter.description) {
				holder.appendChild(renderMarkdownText('hint param-hint md-preview md-static', parameter.description));
			}
			return holder;
		}

		/**
		 * Input control of a parameter — plus, for parameters whose control is a
		 * picker (fixed choices, date/time), the toggle that switches it to free
		 * text: only there can a value reference other columns as `{column}`
		 * (see isTemplatableParamType).
		 * @param {GeneratorParameter} parameter
		 */
		function renderParamControl(parameter) {
			if (!isTemplatableParamType(parameter.type)) {
				return buildParamControl(parameter, false);
			}
			const usesPicker =
				(parameter.choices && parameter.choices.length > 0) || ['date', 'datetime', 'time'].includes(parameter.type);
			if (!usesPicker) {
				// A plain text field accepts "{country}" as it is.
				return buildParamControl(parameter, false);
			}

			// A picker cannot display "{country}", so a value that already is a
			// template opens as free text — and so does a date that is no fixed
			// one ("today-90d"), which a date field would show as empty.
			const current = (params[parameter.name] || '').trim();
			const isDateField = ['date', 'datetime', 'time'].includes(parameter.type) && !(parameter.choices && parameter.choices.length > 0);
			const fixedDate = parameter.type === 'time' ? parseTimeText(current) : parseDateTimeText(current);
			if (!setup.templates) {
				// No templates, so no toggle: the picker — or, for a date typed
				// as something a date field cannot show, the text as it is.
				return buildParamControl(parameter, isDateField && current !== '' && fixedDate === null);
			}
			const holder = el('div', { className: 'param-control' });
			let asText = hasParamTemplate(current) || (isDateField && current !== '' && fixedDate === null);
			const toggle = el('button', { className: 'icon-button param-template-toggle' });
			toggle.type = 'button';
			toggle.title = strings.generatorTemplateToggleLabel;
			toggle.setAttribute('aria-label', strings.generatorTemplateToggleLabel);
			toggle.appendChild(el('i', { className: 'codicon codicon-symbol-variable' }));
			const build = () => {
				holder.textContent = '';
				toggle.classList.toggle('is-active', asText);
				toggle.setAttribute('aria-pressed', asText ? 'true' : 'false');
				holder.appendChild(buildParamControl(parameter, asText));
				holder.appendChild(toggle);
			};
			toggle.addEventListener('click', () => {
				asText = !asText;
				build();
				const input = holder.querySelector('input');
				if (input) {
					input.focus();
				}
			});
			build();
			return holder;
		}

		/**
		 * The input field matching a parameter's data type.
		 * @param {GeneratorParameter} parameter
		 * @param {boolean} asText Forces a free text field (a template with `{column}`) instead of a picker or date field.
		 */
		function buildParamControl(parameter, asText) {
			const commit = (value, immediate) => {
				if (value.trim() === '') {
					delete params[parameter.name];
				} else {
					params[parameter.name] = value;
				}
				if (immediate) {
					postEdit();
				} else {
					postEditDebounced();
				}
				setup.onChanged();
			};

			/** @param {string[]} values @param {boolean} notFoundSuffix */
			const buildSelect = (values, notFoundSuffix) => {
				const select = /** @type {HTMLSelectElement} */ (el('select', { className: 'text-input' }));
				populateSelectOptions(
					select,
					values,
					(params[parameter.name] || '').trim(),
					strings.generatorParamEmptyOption,
					notFoundSuffix ? strings.generatorNotFoundSuffix : '',
				);
				select.addEventListener('change', () => {
					commit(select.value, true);
					refreshDependents();
				});
				return wrapSelectWithChevron(select);
			};

			switch (parameter.type) {
				case 'lookup':
					return buildSelect(lookupOptions.map((l) => l.name), true);
				case 'table':
					return buildSelect(tableOptions.map((t) => t.label), true);
				case 'own_column':
					return buildSelect(setup.ownColumns(), true);
				case 'column': {
					const select = /** @type {HTMLSelectElement} */ (el('select', { className: 'text-input' }));
					const populate = () => {
						const target = boundReference(option, parameter, params);
						const columns = !target
							? []
							: target.kind === 'table'
								? (tableOptions.find((t) => t.label === target.value) || { columns: [] }).columns
								: (lookupOptions.find((l) => l.name === target.value) || { columns: [] }).columns;
						populateSelectOptions(
							select,
							columns,
							(params[parameter.name] || '').trim(),
							strings.generatorParamEmptyOption,
							strings.generatorNotFoundSuffix,
						);
					};
					populate();
					dependentRefreshers.push(populate);
					select.addEventListener('change', () => commit(select.value, true));
					return wrapSelectWithChevron(select);
				}
				case 'boolean': {
					const select = /** @type {HTMLSelectElement} */ (el('select', { className: 'text-input' }));
					for (const { value, label: optLabel } of [
						{ value: '', label: strings.generatorParamEmptyOption },
						{ value: 'true', label: strings.generatorTrueLabel },
						{ value: 'false', label: strings.generatorFalseLabel },
					]) {
						const opt = /** @type {HTMLOptionElement} */ (el('option', { text: optLabel }));
						opt.value = value;
						select.appendChild(opt);
					}
					select.value = ['true', 'false'].includes((params[parameter.name] || '').trim())
						? (params[parameter.name] || '').trim()
						: '';
					select.addEventListener('change', () => commit(select.value, true));
					return wrapSelectWithChevron(select);
				}
				default: {
					if (!asText && parameter.choices && parameter.choices.length > 0) {
						return buildSelect(parameter.choices, false);
					}
					const input = /** @type {HTMLInputElement} */ (el('input', { className: 'text-input' }));
					if (asText) {
						// Template mode: a date/time field would reject "{start}".
						input.type = 'text';
					} else if (parameter.type === 'date') {
						input.type = 'date';
					} else if (parameter.type === 'datetime') {
						input.type = 'datetime-local';
					} else if (parameter.type === 'time') {
						input.type = 'time';
					} else {
						input.type = 'text';
						if (parameter.type === 'integer') {
							input.inputMode = 'numeric';
						} else if (parameter.type === 'float' || parameter.type === 'decimal') {
							input.inputMode = 'decimal';
						}
					}
					input.placeholder = asText && setup.templates ? strings.generatorTemplatePlaceholder : parameter.placeholder || '';
					input.value = params[parameter.name] || '';
					input.addEventListener('input', () => commit(input.value, false));
					input.addEventListener('blur', () => commit(input.value, true));
					return input;
				}
			}
		}

		return { field };
	}

	/**
	 * Checkbox for PK/FK.
	 * @param {Column} column
	 * @param {'pk'|'fk'} key
	 * @param {string} label
	 * @param {() => void} [onToggle] Additionally invoked when FK is toggled (to enable/disable the reference columns).
	 * @param {boolean} [posts] `true` if `onToggle` posts the edit itself, together with what follows from the
	 * toggle (the target and the relationship entries of an unticked FK): one edit, and one step to undo, per click.
	 */
	function renderFlagCheckbox(column, key, label, onToggle, posts) {
		const checkbox = /** @type {HTMLInputElement} */ (el('input'));
		checkbox.type = 'checkbox';
		checkbox.checked = !!column[key];
		checkbox.title = label;
		checkbox.setAttribute('aria-label', label);
		checkbox.addEventListener('change', () => {
			column[key] = checkbox.checked;
			if (!posts) {
				postEdit();
			}
			if (onToggle) {
				onToggle();
			}
		});
		return checkbox;
	}

	// Foreign key picker: the referenced table AND column are chosen together
	// in one dialog, opened by the FK checkbox (and re-opened by the pencil of
	// the generator cell). The grid therefore no longer carries two reference
	// columns — the target is shown as the foreign key generator's display text.
	//
	// The tree groups the workspace's tables by the dot-separated segments of
	// their schema (`shop.core.customers` -> shop > core > customers), the same
	// grouping the project editor's table picker uses; below each table sit its
	// columns, and picking one completes the reference.

	/** Tears down an open FK picker (at most one at a time). @type {((picked: boolean) => void) | null} */
	let closeFkPicker = null;

	/**
	 * Builds the namespace tree of all referenceable tables.
	 * @param {string} exclude Label of the own table (a table cannot reference itself).
	 * @returns {{segment:string, path:string, groups:any[], tables:{label:string,name:string,columns:string[]}[]}}
	 */
	function buildFkTree(ownLabel, ownColumns) {
		const root = { segment: '', path: '', groups: [], tables: [] };
		// The table being edited stands in the list with the columns of the form
		// (the workspace list may lag behind a rename typed a moment ago), or is
		// added to it if it was never saved.
		const options = tableOptions.filter((option) => option.label !== ownLabel);
		if (ownLabel) {
			options.push({ label: ownLabel, columns: ownColumns });
			options.sort((a, b) => a.label.localeCompare(b.label));
		}
		for (const option of options) {
			const parts = option.label.split('.');
			const name = parts.pop() || option.label;
			let node = root;
			for (const segment of parts) {
				let child = node.groups.find((g) => g.segment === segment);
				if (!child) {
					child = { segment, path: node.path ? `${node.path}.${segment}` : segment, groups: [], tables: [] };
					node.groups.push(child);
				}
				node = child;
			}
			node.tables.push({ label: option.label, name, columns: option.columns, own: option.label === ownLabel && ownLabel !== '' });
		}
		return root;
	}

	/**
	 * Opens the picker for one column.
	 * @param {Column} column
	 * @param {() => void} onChanged Refreshes the row (generator display + warning).
	 * @param {() => void} [onCancelled] Runs when the dialog closes without a pick.
	 */
	function openFkPicker(column, onChanged, onCancelled) {
		if (closeFkPicker) {
			closeFkPicker(false);
		}
		const restoreFocus = rememberFocus();

		const overlay = el('div', { className: 'dialog-overlay' });
		const dialog = el('div', { className: 'param-dialog fk-dialog card' });
		dialog.setAttribute('role', 'dialog');
		dialog.setAttribute('aria-modal', 'true');
		dialog.setAttribute('aria-label', strings.fkPickerTitle);

		const titleRow = el('div', { className: 'param-dialog-title' });
		const heading = el('h3');
		heading.appendChild(el('i', { className: 'codicon codicon-references param-dialog-icon' }));
		heading.appendChild(document.createTextNode(strings.fkPickerTitle));
		titleRow.appendChild(heading);
		const closeBtn = el('button', { className: 'icon-button param-dialog-close' });
		closeBtn.type = 'button';
		closeBtn.title = strings.generatorCancelLabel;
		closeBtn.setAttribute('aria-label', strings.generatorCancelLabel);
		closeBtn.appendChild(el('i', { className: 'codicon codicon-close' }));
		closeBtn.addEventListener('click', () => closeFkPicker && closeFkPicker(false));
		titleRow.appendChild(closeBtn);
		dialog.appendChild(titleRow);

		dialog.appendChild(el('p', { className: 'hint param-dialog-desc', text: strings.fkPickerHint }));

		// Current reference, so re-opening the picker shows what is set today.
		const current = column.fkTable.trim();
		if (current) {
			const badge = el('p', { className: 'fk-current' });
			badge.appendChild(el('span', { className: 'fk-current-label', text: `${strings.fkPickerCurrent}: ` }));
			badge.appendChild(
				el('code', { text: column.fkColumn.trim() ? `${current}.${column.fkColumn.trim()}` : current }),
			);
			const clear = el('button', { className: 'link-button', text: strings.fkPickerClear });
			clear.type = 'button';
			clear.addEventListener('click', () => {
				column.fkTable = '';
				column.fkColumn = '';
				// The conditions named columns of the table that is no longer referenced.
				dropRelationKeys(column.name);
				delete column.fkDeferred;
				postEdit();
				if (closeFkPicker) {
					closeFkPicker(true);
				}
				onChanged();
			});
			badge.appendChild(clear);
			dialog.appendChild(badge);

			if (current === ownTableLabel()) {
				// A reference to the table itself: how deep the hierarchy may get.
				const depthField = el('div', { className: 'field fk-depth' });
				const depthLabel = el('label', { text: strings.fkMaxDepthLabel });
				const depthInput = /** @type {HTMLInputElement} */ (el('input', { className: 'text-input' }));
				depthInput.type = 'text';
				depthInput.inputMode = 'numeric';
				depthInput.id = 'fk-max-depth';
				depthLabel.htmlFor = depthInput.id;
				depthInput.placeholder = strings.fkMaxDepthPlaceholder;
				depthInput.value = selfReferenceDepth(column);
				const applyDepth = () => {
					const value = depthInput.value.trim();
					const invalid = value !== '' && !/^[1-9]\d*$/.test(value);
					updateFieldError(depthInput, strings.fkMaxDepthError, invalid);
					// Kept with the foreign key generator, which is the one that reads it.
					const params = { ...(column.generator && column.generator.id === 'foreign-key' ? column.generator.params : {}) };
					if (value === '') {
						delete params.max_depth;
					} else {
						params.max_depth = value;
					}
					column.generator = { id: 'foreign-key', params };
					onChanged();
				};
				bindText(depthInput, applyDepth, postEditDebounced, postEdit);
				depthField.appendChild(depthLabel);
				depthField.appendChild(depthInput);
				depthField.appendChild(el('p', { className: 'hint', text: strings.fkMaxDepthHint }));
				dialog.appendChild(depthField);
			}

			// Filled in afterwards: for two tables that reference each other.
			// A hierarchy has no use for it — there the box only shows while
			// the flag is set (a file edited by hand), so that it can be removed.
			if (current !== ownTableLabel() || fkDeferredOf(column)) {
				dialog.appendChild(renderFkDeferred(column, onChanged));
			}

			// Which records of the referenced table can be pointed at is said
			// for all foreign keys of the table together, on a tab of its own.
			const relationsNote = el('p', { className: 'hint fk-relations-note' });
			relationsNote.appendChild(document.createTextNode(`${strings.fkPickerRelationsHint} `));
			const relationsLink = el('button', { className: 'link-button', text: strings.fkPickerRelationsLink });
			relationsLink.type = 'button';
			relationsLink.addEventListener('click', () => {
				if (closeFkPicker) {
					closeFkPicker(true);
				}
				activeTab = 'relations';
				render();
			});
			relationsNote.appendChild(relationsLink);
			dialog.appendChild(relationsNote);
		}

		const search = renderSearchField({
			placeholder: strings.fkPickerSearchPlaceholder,
			clearLabel: strings.searchClearLabel,
			extraClass: 'fk-search',
			onChange: () => renderTree(),
		});
		dialog.appendChild(search.element);

		const treeWrap = el('div', { className: 'fk-tree' });
		dialog.appendChild(treeWrap);

		/** Namespace groups collapsed by the user — those start expanded. */
		const collapsed = new Set();
		/**
		 * Tables expanded by the user. Tables start COLLAPSED (a workspace can
		 * hold dozens, each with a dozen columns), except the one currently
		 * referenced — so re-opening the picker shows the present pick in place.
		 * A search expands everything it matches, so typing stays a one-click path.
		 */
		const expandedTables = new Set(column.fkTable.trim() ? [column.fkTable.trim()] : []);

		/** Applies the reference and closes. */
		const pick = (label, columnName) => {
			if (label !== column.fkTable.trim()) {
				// The conditions name columns of the table referenced so far.
				dropRelationKeys(column.name);
			}
			if (label === ownTableLabel()) {
				// A hierarchy is generated within its own table: nothing to wait for.
				delete column.fkDeferred;
			}
			column.fkTable = label;
			column.fkColumn = columnName;
			postEdit();
			if (closeFkPicker) {
				closeFkPicker(true);
			}
			onChanged();
		};

		function renderTree() {
			treeWrap.innerHTML = '';
			const query = search.input.value.trim().toLowerCase();
			// Every column of the own table but this one: a record is not found by
			// the value that is to say where to look.
			const root = buildFkTree(
				ownTableLabel(),
				ownColumnNames().filter((name) => name !== column.name.trim()),
			);

			if (root.groups.length === 0 && root.tables.length === 0) {
				treeWrap.appendChild(el('p', { className: 'hint', text: strings.fkPickerNoTables }));
				return;
			}

			let shown = 0;

			/**
			 * @param {any} node
			 * @param {HTMLElement} parent
			 * @param {number} depth
			 */
			const renderGroup = (node, parent, depth) => {
				for (const group of node.groups) {
					// A group survives the filter when anything inside it does.
					const holder = el('div');
					const before = shown;
					renderGroup(group, holder, depth + 1);
					renderTables(group, holder, depth + 1);
					if (shown === before) {
						continue;
					}
					const row = el('div', { className: 'fk-node fk-group' });
					row.style.paddingLeft = `${depth * 16}px`;
					const isCollapsed = collapsed.has(group.path) && !query;
					const twisty = el('i', {
						className: `codicon codicon-chevron-${isCollapsed ? 'right' : 'down'} fk-twisty`,
					});
					row.appendChild(twisty);
					row.appendChild(el('i', { className: 'codicon codicon-symbol-namespace fk-icon' }));
					row.appendChild(el('span', { text: group.segment }));
					row.tabIndex = 0;
					const toggle = () => {
						if (collapsed.has(group.path)) {
							collapsed.delete(group.path);
						} else {
							collapsed.add(group.path);
						}
						renderTree();
					};
					row.addEventListener('click', toggle);
					row.addEventListener('keydown', (event) => {
						if (event.key === 'Enter' || event.key === ' ') {
							event.preventDefault();
							toggle();
						}
					});
					parent.appendChild(row);
					if (!isCollapsed) {
						parent.appendChild(holder);
					}
				}
			};

			/**
			 * @param {any} node
			 * @param {HTMLElement} parent
			 * @param {number} depth
			 */
			const renderTables = (node, parent, depth) => {
				for (const table of node.tables) {
					const tableMatches = !query || table.label.toLowerCase().includes(query);
					const columns = table.columns.filter(
						(name) => tableMatches || name.toLowerCase().includes(query),
					);
					if (!tableMatches && columns.length === 0) {
						continue;
					}
					shown++;

					const hasColumns = columns.length > 0;
					const open = !!query || expandedTables.has(table.label);
					const tableRow = el('div', { className: `fk-node fk-table${hasColumns ? ' fk-expandable' : ''}` });
					tableRow.style.paddingLeft = `${depth * 16}px`;
					if (hasColumns) {
						tableRow.appendChild(
							el('i', { className: `codicon codicon-chevron-${open ? 'down' : 'right'} fk-twisty` }),
						);
					} else {
						// Keeps the name aligned with the expandable rows above it.
						tableRow.appendChild(el('span', { className: 'fk-twisty' }));
					}
					tableRow.appendChild(el('i', { className: 'codicon codicon-table fk-icon' }));
					tableRow.appendChild(el('span', { text: table.name }));
					if (table.own) {
						tableRow.appendChild(el('span', { className: 'fk-own', text: strings.fkPickerOwnTable }));
					}
					if (table.columns.length === 0) {
						// Nothing to reference — shown, but not selectable.
						tableRow.appendChild(el('span', { className: 'fk-empty', text: strings.fkColumnEmptyOption }));
					} else {
						tableRow.appendChild(el('span', { className: 'fk-count', text: String(table.columns.length) }));
					}
					if (hasColumns) {
						tableRow.tabIndex = 0;
						const toggleTable = () => {
							if (expandedTables.has(table.label)) {
								expandedTables.delete(table.label);
							} else {
								expandedTables.add(table.label);
							}
							renderTree();
						};
						tableRow.addEventListener('click', toggleTable);
						tableRow.addEventListener('keydown', (event) => {
							if (event.key === 'Enter' || event.key === ' ') {
								event.preventDefault();
								toggleTable();
							}
						});
					}
					parent.appendChild(tableRow);

					for (const name of open ? columns : []) {
						const isCurrent = table.label === column.fkTable.trim() && name === column.fkColumn.trim();
						const columnRow = el('div', {
							className: `fk-node fk-column${isCurrent ? ' fk-selected' : ''}`,
						});
						columnRow.style.paddingLeft = `${(depth + 1) * 16}px`;
						columnRow.tabIndex = 0;
						columnRow.setAttribute('role', 'button');
						// Empty twisty slot: every row reserves the same width for it, so
						// a column's icon lines up one level right of its table's icon
						// instead of drifting back to the left.
						columnRow.appendChild(el('span', { className: 'fk-twisty' }));
						columnRow.appendChild(el('i', { className: 'codicon codicon-symbol-field fk-icon' }));
						columnRow.appendChild(el('span', { text: name }));
						columnRow.addEventListener('click', () => pick(table.label, name));
						columnRow.addEventListener('keydown', (event) => {
							if (event.key === 'Enter' || event.key === ' ') {
								event.preventDefault();
								pick(table.label, name);
							}
						});
						parent.appendChild(columnRow);
					}
				}
			};

			const body = el('div');
			renderGroup(root, body, 0);
			renderTables(root, body, 0);
			if (shown === 0) {
				treeWrap.appendChild(el('p', { className: 'hint', text: strings.fkPickerNoMatches }));
				return;
			}
			treeWrap.appendChild(body);
		}

		renderTree();

		if (current) {
			// With a reference in place the dialog is also where its depth and
			// its conditions are edited — written as they are typed, so there is
			// nothing to cancel, only a way out that says so.
			const footer = el('div', { className: 'param-dialog-footer' });
			const doneBtn = el('button', { className: 'button-primary', text: strings.generatorDoneLabel });
			doneBtn.type = 'button';
			doneBtn.addEventListener('click', () => closeFkPicker && closeFkPicker(false));
			footer.appendChild(doneBtn);
			dialog.appendChild(footer);
		}

		overlay.appendChild(dialog);
		document.body.appendChild(overlay);

		overlay.addEventListener('mousedown', (event) => {
			if (event.target === overlay && closeFkPicker) {
				closeFkPicker(false);
			}
		});
		/** @param {KeyboardEvent} event */
		const onKeyDown = (event) => {
			if (event.key === 'Escape' && closeFkPicker) {
				event.stopPropagation();
				closeFkPicker(false);
			}
		};
		document.addEventListener('keydown', onKeyDown, true);

		closeFkPicker = (picked) => {
			closeFkPicker = null;
			document.removeEventListener('keydown', onKeyDown, true);
			overlay.remove();
			restoreFocus();
			if (!picked && onCancelled) {
				onCancelled();
			}
			deferredRender.flushIfIdle();
		};

		search.input.focus();
	}

	/**
	 * The "fill in afterwards" box of a foreign key inside its picker (see
	 * Column.fkDeferred in src/table/model.ts): ticked, the foreign key gets its
	 * values only once the referenced table exists and no longer decides the
	 * number of records — so the rows that depend on which foreign key does
	 * (the "empty %" fields) are refreshed along with the row itself.
	 * @param {Column} column
	 * @param {() => void} onChanged Refreshes the row of the grid (display text + warning).
	 */
	function renderFkDeferred(column, onChanged) {
		const field = el('div', { className: 'field fk-deferred' });
		const wrap = el('label', { className: 'checkbox-field' });
		// Only as wide as its text, so that a click next to it does not tick the box.
		wrap.style.alignSelf = 'flex-start';
		const checkbox = /** @type {HTMLInputElement} */ (el('input'));
		checkbox.type = 'checkbox';
		checkbox.id = 'fk-deferred';
		checkbox.checked = fkDeferredOf(column);
		wrap.appendChild(checkbox);
		wrap.appendChild(el('span', { text: strings.fkDeferredLabel }));
		field.appendChild(wrap);
		const hint = el('p', { className: 'hint' });
		// Directly below the box it explains, as the hints of the conditions are.
		hint.style.margin = '0';
		hint.id = 'fk-deferred-hint';
		checkbox.setAttribute('aria-describedby', hint.id);
		field.appendChild(hint);
		const showProblem = () => {
			// On a hierarchy the box is only there to be unticked — said in place of the hint.
			const misplaced = isSelfReference(column) && fkDeferredOf(column);
			hint.textContent = misplaced ? strings.fkDeferredSelfError : strings.fkDeferredHint;
			updateFieldError(checkbox, strings.fkDeferredSelfError, misplaced);
		};
		checkbox.addEventListener('change', () => {
			if (checkbox.checked) {
				column.fkDeferred = true;
			} else {
				delete column.fkDeferred;
			}
			postEdit();
			showProblem();
			onChanged();
			refreshKeyMarks();
		});
		showProblem();
		return field;
	}

	/**
	 * The relationships tab: for all foreign keys of the table at once, which
	 * records each of them can point at (see Relation in src/table/model.ts).
	 * One card per relationship — its name, its share of the table's records
	 * where there are several and no foreign key decides them, and per foreign
	 * key column the conditions the referenced record has to meet. Like everywhere in the editor, a change is
	 * written as it is made.
	 */
	function renderRelationsTab() {
		const section = el('section', { className: 'tab-panel relations-section' });
		const relations = relationsOf();
		const foreignKeys = state.columns.filter((column) => column.fk && (column.name || '').trim() !== '');

		const addRelation = () => {
			state.relations = [...relations, { name: '', share: '', keys: [] }];
			postEdit();
			render();
			const names = app.querySelectorAll('input[data-role="relation-name"]');
			const last = names[names.length - 1];
			if (last instanceof HTMLInputElement) {
				last.focus();
			}
		};

		const toolbar = el('div', { className: 'toolbar' });
		const addBtn = renderToolbarButton('add', strings.relationAddButton, addRelation);
		// Without a foreign key there is nothing a relationship could say.
		addBtn.disabled = foreignKeys.length === 0;
		toolbar.appendChild(addBtn);
		section.appendChild(toolbar);
		section.appendChild(el('p', { className: 'hint', text: strings.relationsHint }));

		if (relations.length === 0) {
			section.appendChild(
				foreignKeys.length === 0
					? renderStructureEmptyState('references', strings.relationsNoForeignKeysText, strings.tabColumns, () => {
							activeTab = 'columns';
							render();
						})
					: renderStructureEmptyState('references', strings.relationsEmptyText, strings.relationAddButton, addRelation),
			);
			return section;
		}

		section.appendChild(el('p', { className: 'hint', text: strings.relationsValueHint }));
		const driving = drivingFkColumn();
		if (relations.length > 1) {
			// How the records of the table come to the relationships: by their
			// shares — or, where a foreign key decides the records, by what it
			// can point at in each of them.
			section.appendChild(
				el('p', {
					className: 'hint',
					text: driving
						? // The column is named twice in it.
							strings.relationShareDrivingHint.replace(/\{0\}/g, () => driving.name.trim()).replace('{1}', () => driving.fkTable.trim())
						: strings.relationShareHint,
				}),
			);
		}
		// Every share says something about the others: all of them are marked anew when one changes.
		/** @type {(() => void)[]} */
		const shareMarks = [];
		relations.forEach((relation, index) => {
			section.appendChild(renderRelationCard(relation, index, foreignKeys, driving, shareMarks));
		});
		return section;
	}

	/**
	 * One relationship of the relationships tab.
	 * @param {Relation} relation
	 * @param {number} index
	 * @param {Column[]} foreignKeys The foreign key columns of the table, in grid order.
	 * @param {Column | undefined} driving The foreign key that decides the records of the table, if one does.
	 * @param {(() => void)[]} shareMarks What marks the share fields of the tab anew; the card adds its own.
	 */
	function renderRelationCard(relation, index, foreignKeys, driving, shareMarks) {
		const card = el('section', { className: 'card relation-card' });
		const title = strings.relationTitle.replace('{0}', String(index + 1));
		card.setAttribute('role', 'group');
		card.setAttribute('aria-label', title);

		const head = el('div', { className: 'relation-head' });
		head.appendChild(el('h3', { className: 'relation-title', text: title }));

		const nameField = el('div', { className: 'field relation-name' });
		const nameLabel = el('label', { text: strings.relationNameLabel });
		const nameInput = /** @type {HTMLInputElement} */ (el('input', { className: 'text-input' }));
		nameInput.type = 'text';
		nameInput.id = `relation-name-${index}`;
		nameInput.dataset.role = 'relation-name';
		nameLabel.htmlFor = nameInput.id;
		nameInput.placeholder = strings.relationNamePlaceholder;
		nameInput.value = relation.name || '';
		bindText(
			nameInput,
			(v) => {
				relation.name = v;
			},
			postEditDebounced,
			postEdit,
		);
		nameField.appendChild(nameLabel);
		nameField.appendChild(nameInput);
		head.appendChild(nameField);

		// Its share of the table's records: read where there are several
		// relationships and no foreign key decides the records. Elsewhere the
		// field is shown only while it holds something — so that it can be emptied.
		if ((relationsOf().length > 1 && !driving) || (relation.share || '').trim() !== '') {
			const shareField = el('div', { className: 'field relation-share' });
			const shareLabel = el('label', { text: strings.relationShareLabel });
			const shareRow = el('div', { className: 'relation-share-row' });
			const shareInput = /** @type {HTMLInputElement} */ (el('input', { className: 'text-input' }));
			shareInput.type = 'text';
			shareInput.inputMode = 'decimal';
			shareInput.id = `relation-share-${index}`;
			shareLabel.htmlFor = shareInput.id;
			shareInput.placeholder = strings.relationSharePlaceholder;
			shareInput.value = relation.share || '';
			// What the share comes to among the others: "70 %".
			const sharePercent = el('span', { className: 'relation-share-percent' });
			const markShare = () => {
				const problem = relationShareProblem(relation);
				updateFieldError(shareInput, problem.message, problem.message !== '' && !problem.warning);
				shareInput.classList.toggle('has-warning', problem.message !== '' && problem.warning);
				if (problem.message !== '') {
					shareInput.title = problem.message;
				}
				sharePercent.textContent = problem.message === '' ? relationSharePercentText(relation) : '';
			};
			shareMarks.push(markShare);
			bindText(
				shareInput,
				(v) => {
					relation.share = v.trim();
					shareMarks.forEach((mark) => mark());
				},
				postEditDebounced,
				postEdit,
			);
			shareRow.appendChild(shareInput);
			shareRow.appendChild(sharePercent);
			shareField.appendChild(shareLabel);
			shareField.appendChild(shareRow);
			head.appendChild(shareField);
			markShare();
		}

		const removeBtn = /** @type {HTMLButtonElement} */ (el('button', { className: 'icon-button icon-button-danger relation-remove' }));
		removeBtn.type = 'button';
		removeBtn.title = strings.relationRemoveLabel;
		removeBtn.setAttribute('aria-label', strings.relationRemoveLabel);
		removeBtn.appendChild(el('i', { className: 'codicon codicon-trash' }));
		removeBtn.addEventListener('click', () => {
			state.relations = relationsOf().filter((entry) => entry !== relation);
			postEdit();
			render();
		});
		head.appendChild(removeBtn);
		card.appendChild(head);

		for (const column of foreignKeys) {
			card.appendChild(renderRelationKey(relation, index, column, column === driving));
		}

		// What is left of a column that is no foreign key (any more), or said
		// twice: shown so that it can be seen — and removed.
		const known = new Set();
		for (const key of relation.keys) {
			const name = (key.column || '').trim();
			const stale = known.has(name) || !foreignKeys.some((column) => column.name.trim() === name);
			known.add(name);
			if (!stale || key.conditions.length === 0) {
				continue;
			}
			const row = el('div', { className: 'relation-key relation-key-stale' });
			const message = el('p', { className: 'has-warning-text' });
			message.appendChild(el('i', { className: 'codicon codicon-warning' }));
			message.appendChild(
				document.createTextNode(` ${strings.relationKeyStaleError.replace('{0}', name || '?')} (${fkConditionsText(key.conditions)}) `),
			);
			const drop = el('button', { className: 'link-button', text: strings.relationKeyStaleRemoveButton });
			drop.type = 'button';
			drop.addEventListener('click', () => {
				relation.keys = relation.keys.filter((entry) => entry !== key);
				postEdit();
				render();
			});
			message.appendChild(drop);
			row.appendChild(message);
			card.appendChild(row);
		}
		return card;
	}

	/**
	 * What one relationship says about one foreign key column: one row per
	 * condition — how it is joined with the one before it, a column of the
	 * referenced table, a comparison and the value to compare with — the button
	 * that adds one, and whether the records that are missing are created.
	 * @param {Relation} relation
	 * @param {number} relationIndex
	 * @param {Column} column The foreign key column.
	 * @param {boolean} isDriving It is the foreign key that decides the records of the table.
	 */
	function renderRelationKey(relation, relationIndex, column, isDriving) {
		const toItself = isSelfReference(column);
		const target = column.fkTable.trim();
		const block = el('div', { className: 'relation-key fk-conditions' });
		block.setAttribute('role', 'group');
		block.setAttribute('aria-label', column.name.trim());

		const title = el('div', { className: 'relation-key-title' });
		title.appendChild(el('i', { className: 'codicon codicon-references' }));
		title.appendChild(el('code', { text: column.name.trim() }));
		if (target) {
			title.appendChild(el('span', { className: 'relation-key-arrow', text: fkDeferredOf(column) ? '⇢' : '→' }));
			title.appendChild(el('code', { text: column.fkColumn.trim() ? `${target}.${column.fkColumn.trim()}` : target }));
		}
		if (isDriving) {
			const badge = el('span', { className: 'relation-key-badge', text: strings.relationKeyDrivingBadge });
			badge.title = strings.relationKeyDrivingTitle;
			title.appendChild(badge);
		}
		block.appendChild(title);

		if (!target) {
			// Nothing to name columns of yet.
			block.appendChild(el('p', { className: 'hint', text: strings.relationKeyNoTarget }));
			return block;
		}

		const note = el('p', { className: 'hint' });
		block.appendChild(note);
		const list = el('div', { className: 'fk-conditions-list' });
		block.appendChild(list);

		/** The entry of the relationship for this column, if it has one. */
		const entry = () => relationKeyOf(relation, column.name);
		const conditionsOf = () => {
			const key = entry();
			return key ? key.conditions : [];
		};
		/** Sets the conditions; an entry without any is not kept (it says nothing). */
		const setConditions = (conditions) => {
			const key = entry();
			if (conditions.length === 0) {
				if (key) {
					relation.keys = relation.keys.filter((candidate) => candidate !== key);
				}
				return;
			}
			// The first condition is joined with nothing.
			delete conditions[0].connector;
			if (key) {
				key.conditions = conditions;
			} else {
				relation.keys = [...relation.keys, { column: column.name.trim(), conditions }];
			}
		};

		/** @param {number} [focusIndex] Row whose column select gets the focus (the one just added). */
		const renderRows = (focusIndex) => {
			list.textContent = '';
			// Of the own table every column but this one: whether a record can be
			// pointed at cannot depend on what it points at itself.
			const offered = fkReferencedColumns(column).filter((name) => !toItself || name !== (column.name || '').trim());
			conditionsOf().forEach((condition, index) => {
				const row = el('div', { className: 'fk-condition' });

				/** @type {HTMLSelectElement | null} */
				let connectorSelect = null;
				if (index === 0) {
					row.appendChild(el('span', { className: 'fk-condition-first', text: strings.fkConditionFirstLabel }));
				} else {
					connectorSelect = /** @type {HTMLSelectElement} */ (el('select', { className: 'text-input' }));
					// A connector nobody knows (a hand-edited file) stays on display, marked.
					const written = (condition.connector || '').trim().toLowerCase();
					const options = [
						['and', strings.fkConditionConnectorAnd],
						['or', strings.fkConditionConnectorOr],
					];
					if (written !== '' && written !== 'and' && written !== 'or') {
						options.unshift([written, (condition.connector || '').trim()]);
					}
					for (const [value, text] of options) {
						const opt = /** @type {HTMLOptionElement} */ (el('option', { text }));
						opt.value = value;
						connectorSelect.appendChild(opt);
					}
					connectorSelect.value = written || 'and';
					connectorSelect.setAttribute('aria-label', strings.fkConditionConnectorLabel);
					connectorSelect.title = strings.fkConditionConnectorLabel;
					row.appendChild(wrapSelectWithChevron(connectorSelect));
				}

				const columnSelect = /** @type {HTMLSelectElement} */ (el('select', { className: 'text-input' }));
				populateSelectOptions(
					columnSelect,
					offered,
					(condition.column || '').trim(),
					strings.fkColumnEmptyOption,
					strings.generatorNotFoundSuffix,
				);
				columnSelect.setAttribute('aria-label', strings.fkConditionColumnLabel);

				const operatorSelect = /** @type {HTMLSelectElement} */ (el('select', { className: 'text-input' }));
				// A comparison nobody knows (a hand-edited file) stays on display, marked.
				const current = (condition.operator || '').trim() || '=';
				for (const operator of FK_CONDITION_OPERATORS.includes(current) ? FK_CONDITION_OPERATORS : [current, ...FK_CONDITION_OPERATORS]) {
					const opt = /** @type {HTMLOptionElement} */ (el('option', { text: operator }));
					opt.value = operator;
					operatorSelect.appendChild(opt);
				}
				operatorSelect.value = current;
				operatorSelect.setAttribute('aria-label', strings.fkConditionOperatorLabel);

				const valueInput = /** @type {HTMLInputElement} */ (el('input', { className: 'text-input' }));
				valueInput.type = 'text';
				valueInput.value = condition.value || '';
				valueInput.setAttribute('aria-label', strings.fkConditionValueLabel);

				/** Marks the fields that have a problem, and says what the value field takes. */
				const refreshMarks = () => {
					const problems = fkConditionProblems(column, condition, index);
					const fields = { connector: connectorSelect, column: columnSelect, operator: operatorSelect, value: valueInput };
					for (const [field, control] of Object.entries(fields)) {
						if (!control) {
							continue;
						}
						const problem = problems.find((candidate) => candidate.field === field);
						updateFieldError(control, problem ? problem.message : '', !!problem);
					}
					const operator = (condition.operator || '').trim();
					valueInput.placeholder =
						operator === 'in'
							? strings.fkConditionListPlaceholder
							: operator === '=' || operator === '!='
								? strings.fkConditionEmptyPlaceholder
								: strings.fkConditionValueLabel;
				};
				refreshMarks();

				if (connectorSelect) {
					const select = connectorSelect;
					select.addEventListener('change', () => {
						if (select.value === 'or') {
							condition.connector = 'or';
						} else {
							// `and` is what a condition without a connector says.
							delete condition.connector;
						}
						refreshMarks();
						postEdit();
					});
				}
				columnSelect.addEventListener('change', () => {
					condition.column = columnSelect.value;
					refreshMarks();
					postEdit();
				});
				operatorSelect.addEventListener('change', () => {
					condition.operator = operatorSelect.value;
					refreshMarks();
					postEdit();
				});
				bindText(
					valueInput,
					(v) => {
						condition.value = v;
						refreshMarks();
					},
					postEditDebounced,
					postEdit,
				);

				const removeBtn = /** @type {HTMLButtonElement} */ (el('button', { className: 'icon-button icon-button-danger' }));
				removeBtn.type = 'button';
				removeBtn.title = strings.fkConditionRemoveLabel;
				removeBtn.setAttribute('aria-label', strings.fkConditionRemoveLabel);
				removeBtn.appendChild(el('i', { className: 'codicon codicon-trash' }));
				removeBtn.addEventListener('click', () => {
					setConditions(conditionsOf().filter((candidate) => candidate !== condition));
					if (conditionsOf().length === 0) {
						// Without a condition there is nothing for a record to be missing.
						missingBox.checked = false;
					}
					postEdit();
					renderRows();
					addBtn.focus();
				});

				row.appendChild(wrapSelectWithChevron(columnSelect));
				row.appendChild(wrapSelectWithChevron(operatorSelect));
				row.appendChild(valueInput);
				row.appendChild(removeBtn);
				list.appendChild(row);
				if (index === focusIndex) {
					columnSelect.focus();
				}
			});
			const restricted = list.childElementCount > 0;
			list.hidden = !restricted;
			note.textContent = restricted
				? toItself
					? strings.fkConditionsSelfHint
					: ''
				: toItself
					? strings.relationKeyUnrestrictedSelf
					: strings.relationKeyUnrestricted.replace('{0}', target);
			note.hidden = note.textContent === '';
			// Records can only be missing where there are conditions — and not
			// in the table itself, whose records are the very ones that point:
			// there the box is only shown to be unticked.
			missingField.hidden = !restricted || (toItself && !relationCreatesMissing(entry()));
			markMissing();
		};

		const addBtn = /** @type {HTMLButtonElement} */ (el('button', { className: 'link-button fk-condition-add' }));
		addBtn.type = 'button';
		addBtn.appendChild(el('i', { className: 'codicon codicon-add' }));
		addBtn.appendChild(document.createTextNode(strings.fkConditionAddButton));
		addBtn.addEventListener('click', () => {
			const conditions = conditionsOf();
			setConditions([...conditions, { column: '', operator: '=', value: '' }]);
			postEdit();
			renderRows(conditions.length);
		});
		block.appendChild(addBtn);

		// Whether a run creates the records the relationship is missing in the
		// referenced table: one where none meets the conditions, and for a
		// foreign key that has to be unique one for each of its records.
		const missingField = el('div', { className: 'field fk-create-missing' });
		const missingWrap = el('label', { className: 'checkbox-field' });
		// Only as wide as its text, so that a click next to it does not tick the box.
		missingWrap.style.alignSelf = 'flex-start';
		const missingBox = /** @type {HTMLInputElement} */ (el('input'));
		missingBox.type = 'checkbox';
		missingBox.id = `relation-missing-${relationIndex}-${state.columns.indexOf(column)}`;
		missingBox.checked = relationCreatesMissing(entry());
		missingWrap.appendChild(missingBox);
		missingWrap.appendChild(el('span', { text: strings.fkCreateMissingLabel }));
		missingField.appendChild(missingWrap);
		const missingHint = el('p', { className: 'hint' });
		// Directly below the box it explains.
		missingHint.style.margin = '0';
		missingHint.id = `${missingBox.id}-hint`;
		missingBox.setAttribute('aria-describedby', missingHint.id);
		missingField.appendChild(missingHint);
		const markMissing = () => {
			// What stands in the way is said in place of the hint.
			const problem = fkCreateMissingProblem(column, entry());
			missingHint.textContent = problem || strings.fkCreateMissingHint.replace('{0}', target);
			updateFieldError(missingBox, problem, problem !== '');
		};
		missingBox.addEventListener('change', () => {
			const key = entry();
			if (!key) {
				missingBox.checked = false;
				return;
			}
			if (missingBox.checked) {
				key.createMissing = true;
			} else {
				delete key.createMissing;
			}
			postEdit();
			// A box that was only there to be unticked goes with its tick.
			missingField.hidden = toItself && !missingBox.checked;
			markMissing();
		});
		block.appendChild(missingField);

		renderRows();
		return block;
	}

	// Preview: has the extension host (the Python runner) generate 20 records
	// with the current configuration — including every column, even those
	// hidden via the eye toggle — and shows them in a table inside a dialog.

	/** `true` while a preview generation is running (the button then shows a spinner). */
	let previewRunning = false;
	/** @type {HTMLButtonElement | null} Preview button of the current render, used to toggle the spinner. */
	let previewButton = null;

	/**
	 * Value grid preview (columns tab): 20 generated records as a table. The
	 * FILE preview lives in the editor's title bar instead and opens the result
	 * as a real editor (see table/commands/previewFile.ts).
	 */
	function renderPreviewButton() {
		const btn = /** @type {HTMLButtonElement} */ (el('button', { className: 'toolbar-btn' }));
		btn.type = 'button';
		btn.appendChild(el('i', { className: 'codicon codicon-play' }));
		btn.appendChild(document.createTextNode(strings.previewButton));
		btn.addEventListener('click', () => {
			if (previewRunning) {
				return;
			}
			previewRunning = true;
			refreshPreviewButton();
			vscode.postMessage({ type: 'preview' });
		});
		previewButton = btn;
		refreshPreviewButton();
		return btn;
	}

	function refreshPreviewButton() {
		if (!previewButton) {
			return;
		}
		previewButton.disabled = previewRunning;
		const icon = previewButton.querySelector('.codicon');
		if (icon) {
			icon.className = previewRunning ? 'codicon codicon-loading codicon-modifier-spin' : 'codicon codicon-play';
		}
	}

	/** @type {(() => void) | null} */
	let closePreviewDialog = null;

	/**
	 * Shows the preview result as a table in a dialog (the same modal pattern as
	 * the parameter dialog).
	 * @param {string[]} columns
	 * @param {(string | null)[][]} rows `null` is a missing value (NULL)
	 */
	function showPreviewDialog(columns, rows) {
		const body = openPreviewShell('table', strings.previewDialogTitle.replace('{0}', String(rows.length)));

		const wrap = el('div', { className: 'columns-table-wrap preview-table-wrap' });
		const table = el('table', { className: 'columns-table preview-table' });
		const thead = el('thead');
		const headRow = el('tr');
		headRow.appendChild(el('th', { className: 'col-num' }));
		for (const column of columns) {
			headRow.appendChild(el('th', { text: column }));
		}
		thead.appendChild(headRow);
		table.appendChild(thead);
		const tbody = el('tbody');
		rows.forEach((row, index) => {
			const tr = el('tr');
			tr.appendChild(el('td', { className: 'col-num', text: String(index + 1) }));
			for (const value of row) {
				// A missing value is shown as such, set apart from a text that
				// happens to say "NULL" or is empty.
				tr.appendChild(
					value === null || value === undefined
						? el('td', { className: 'preview-cell preview-null', text: strings.previewNullText })
						: el('td', { className: 'preview-cell', text: value }),
				);
			}
			tbody.appendChild(tr);
		});
		table.appendChild(tbody);
		wrap.appendChild(table);
		body.appendChild(wrap);
	}

	/**
	 * Modal shell of the preview dialog (title row with a close button,
	 * Escape/click-outside handling) — returns the content area to fill.
	 * @param {string} icon
	 * @param {string} title
	 */
	function openPreviewShell(icon, title) {
		if (closePreviewDialog) {
			closePreviewDialog();
		}

		const overlay = el('div', { className: 'dialog-overlay' });
		const dialog = el('div', { className: 'param-dialog preview-dialog card' });
		dialog.setAttribute('role', 'dialog');
		dialog.setAttribute('aria-modal', 'true');
		dialog.setAttribute('aria-label', title);

		const titleRow = el('div', { className: 'param-dialog-title' });
		const heading = el('h3');
		heading.appendChild(el('i', { className: `codicon codicon-${icon} param-dialog-icon` }));
		heading.appendChild(document.createTextNode(title));
		titleRow.appendChild(heading);
		const closeIcon = el('button', { className: 'icon-button param-dialog-close' });
		closeIcon.type = 'button';
		closeIcon.title = strings.previewCloseLabel;
		closeIcon.setAttribute('aria-label', strings.previewCloseLabel);
		closeIcon.appendChild(el('i', { className: 'codicon codicon-close' }));
		closeIcon.addEventListener('click', () => closePreviewDialog && closePreviewDialog());
		titleRow.appendChild(closeIcon);
		dialog.appendChild(titleRow);

		const body = el('div', { className: 'preview-body' });
		dialog.appendChild(body);

		overlay.appendChild(dialog);
		document.body.appendChild(overlay);

		overlay.addEventListener('mousedown', (event) => {
			if (event.target === overlay && closePreviewDialog) {
				closePreviewDialog();
			}
		});
		/** @param {KeyboardEvent} event */
		const onKeyDown = (event) => {
			if (event.key === 'Escape' && closePreviewDialog) {
				event.stopPropagation();
				closePreviewDialog();
			}
		};
		document.addEventListener('keydown', onKeyDown, true);

		closePreviewDialog = () => {
			closePreviewDialog = null;
			document.removeEventListener('keydown', onKeyDown, true);
			overlay.remove();
			// Back to the button that asked for the preview (it was disabled while
			// the preview ran, so it no longer had the focus when the dialog opened).
			if (previewButton && previewButton.isConnected) {
				previewButton.focus();
			}
		};
		// The dialog takes the focus, so Tab and Enter act inside it instead of
		// on the form behind the overlay.
		closeIcon.focus();
		return body;
	}

	function addColumn() {
		state.columns.push({
			name: '',
			type: 'string',
			pk: false,
			fk: false,
			fkTable: '',
			fkColumn: '',
			description: '',
			hidden: false,
			unique: false,
			nullPercent: '',
		});
		postEdit();
		render();
		const lastNameInput = app.querySelector(
			'.columns-table tbody tr:last-child input[data-role="column-name"]',
		);
		if (lastNameInput instanceof HTMLInputElement) {
			lastNameInput.focus();
		}
	}

	/** @param {number} index */
	function removeColumn(index) {
		const [removed] = state.columns.splice(index, 1);
		if (removed && removed.fk && !state.columns.some((column) => column.fk && column.name.trim() === removed.name.trim())) {
			// What the relationships said about it goes with the column.
			dropRelationKeys(removed.name);
		}
		postEdit();
		render();
	}

	/**
	 * Button of the actions column (move/remove) — the eye toggle has its own
	 * builder (renderHideToggle), since its icon changes.
	 * @param {string} icon codicon name without the prefix, e.g. "chevron-up"
	 * @param {string} label
	 * @param {() => void} onClick
	 * @param {{ disabled?: boolean, danger?: boolean, action?: string }} [options]
	 */
	function renderRowActionButton(icon, label, onClick, options) {
		const opts = options || {};
		const btn = /** @type {HTMLButtonElement} */ (
			el('button', { className: opts.danger ? 'icon-button icon-button-danger' : 'icon-button' })
		);
		btn.type = 'button';
		btn.title = label;
		btn.setAttribute('aria-label', label);
		if (opts.action) {
			btn.setAttribute('data-action', opts.action);
		}
		btn.disabled = !!opts.disabled;
		btn.appendChild(el('i', { className: `codicon codicon-${icon}` }));
		btn.addEventListener('click', onClick);
		return btn;
	}

	/**
	 * Eye toggle "hide column from the output" (the icon changes and the row is
	 * dimmed): the column is still generated but not written to the output file
	 * — the state is stored as `hidden` in the .td file (see the Column
	 * typedef).
	 * @param {Column} column
	 * @param {HTMLElement} row
	 */
	function renderHideToggle(column, row) {
		const btn = /** @type {HTMLButtonElement} */ (el('button', { className: 'icon-button' }));
		btn.type = 'button';
		const icon = el('i');
		btn.appendChild(icon);
		const refresh = () => {
			icon.className = `codicon ${column.hidden ? 'codicon-eye-closed' : 'codicon-eye'}`;
			const label = column.hidden ? strings.unhideColumnLabel : strings.hideColumnLabel;
			btn.title = label;
			btn.setAttribute('aria-label', label);
			row.classList.toggle('column-hidden', !!column.hidden);
		};
		btn.addEventListener('click', () => {
			column.hidden = !column.hidden;
			postEdit();
			refresh();
		});
		refresh();
		return btn;
	}

	/**
	 * Moves a column one position up (-1) or down (+1) and restores focus to the
	 * same button of the moved row, so a column can be moved further with
	 * repeated clicks or Enter presses.
	 * @param {number} index
	 * @param {-1|1} delta
	 */
	function moveColumn(index, delta) {
		const target = index + delta;
		if (target < 0 || target >= state.columns.length) {
			return;
		}
		const [column] = state.columns.splice(index, 1);
		state.columns.splice(target, 0, column);
		postEdit();
		render();
		const rowEl = app.querySelectorAll('.columns-table tbody tr')[target];
		const btn = rowEl && rowEl.querySelector(`button[data-action="${delta === -1 ? 'move-up' : 'move-down'}"]`);
		if (btn instanceof HTMLButtonElement && !btn.disabled) {
			btn.focus();
		}
	}

	// --- Set operation (.tdset) -------------------------------------------------
	// The editor of a set operation shares this webview (see
	// setop/editorProvider.ts). Its form is a table without generators — the
	// result columns, as `state.columns` — plus the tables it combines, as
	// `state.operands`. The overview with the file name and the file type card,
	// the structure tabs and the preview are the table editor's own; only the
	// columns tab is replaced by the one below.

	/** Operations a table can be combined by — the counterpart to SET_OPERATIONS in src/setop/model.ts. */
	const SET_OPERATIONS = ['union', 'union_all', 'intersect', 'minus'];

	/** Fixed column widths (px) of the two grids of the set tab — see STRUCTURE_COLUMN_WIDTHS. */
	const SET_OPERAND_WIDTHS = { operation: 380, table: 340, actions: 118 };
	const SET_COLUMN_WIDTHS = { name: 220, type: 110, actions: 118 };
	const SET_SOURCE_WIDTH = 230;

	/** @returns {SetOperand[]} The tables of the set operation, in the order they are combined. */
	function setOperands() {
		if (!Array.isArray(state.operands)) {
			state.operands = [];
		}
		return state.operands;
	}

	/**
	 * The operation of an operand as one of SET_OPERATIONS, or `null` for one
	 * nobody knows — the counterpart to setOperationOf in src/setop/model.ts.
	 * @param {SetOperand} operand
	 */
	function setOperationOf(operand) {
		const raw = String(operand.operation || '').trim().toLowerCase();
		if (raw === '') {
			return 'union';
		}
		const name = raw === 'except' ? 'minus' : raw.replace(/[\s-]+/g, '_');
		return SET_OPERATIONS.includes(name) ? name : null;
	}

	/** @param {string} label */
	function setTableByLabel(label) {
		return setTables.find((table) => table.label === (label || '').trim());
	}

	/**
	 * Data type of the column an operand supplies a result column from — empty
	 * while that cannot be told (no table, no column, column not found).
	 * @param {SetOperand} operand
	 * @param {number} index Position of the result column.
	 */
	function setSourceType(operand, index) {
		const table = setTableByLabel(operand.table);
		const source = ((operand.columns || [])[index] || '').trim();
		const column = table && source ? table.columns.find((c) => c.name === source) : undefined;
		return column ? column.type : '';
	}

	/**
	 * Gives every result column the data type of the column the FIRST table
	 * supplies it from, as in SQL (see resultColumnTypes in src/setop/model.ts)
	 * — and every operand one entry per result column.
	 */
	function syncSetColumns() {
		const operands = setOperands();
		for (const operand of operands) {
			const columns = Array.isArray(operand.columns) ? operand.columns : [];
			operand.columns = state.columns.map((_column, index) => columns[index] || '');
		}
		state.columns.forEach((column, index) => {
			column.type = (operands[0] && setSourceType(operands[0], index)) || 'string';
		});
	}

	/** @param {string} name @returns {Column} A result column: nothing but a name (see resultColumn in src/setop/model.ts). */
	function createSetColumn(name) {
		return {
			name,
			type: 'string',
			pk: false,
			fk: false,
			fkTable: '',
			fkColumn: '',
			description: '',
			hidden: false,
			unique: false,
			nullPercent: '',
		};
	}

	/**
	 * Fills the columns an operand names from its table: where it names none
	 * (or one the table does not have), the table's column called like the
	 * result column is taken.
	 * @param {SetOperand} operand
	 */
	function matchSetOperandColumns(operand) {
		const table = setTableByLabel(operand.table);
		const names = table ? table.columns.map((c) => c.name) : [];
		operand.columns = state.columns.map((column, index) => {
			const current = ((operand.columns || [])[index] || '').trim();
			if (current && names.includes(current)) {
				return current;
			}
			const wanted = (column.name || '').trim();
			return names.includes(wanted) ? wanted : table ? '' : current;
		});
	}

	/** Replaces the result columns with the columns of the first table; every other table takes its columns of the same name. */
	function setColumnsFromFirst() {
		const operands = setOperands();
		const first = operands[0] ? setTableByLabel(operands[0].table) : undefined;
		if (!first) {
			return;
		}
		state.columns = first.columns.map((column) => createSetColumn(column.name));
		operands.forEach((operand, index) => {
			operand.columns = index === 0 ? first.columns.map((column) => column.name) : [];
			if (index > 0) {
				matchSetOperandColumns(operand);
			}
		});
		commitSetChange();
	}

	/** Writes a change of the set tab into the document and redraws the tab. */
	function commitSetChange() {
		syncSetColumns();
		postEdit();
		render();
	}

	function addSetOperand() {
		const operands = setOperands();
		operands.push({ operation: operands.length === 0 ? '' : 'union', table: '', columns: state.columns.map(() => '') });
		commitSetChange();
		const selects = app.querySelectorAll('select[data-role="set-table"]');
		const last = selects[selects.length - 1];
		if (last instanceof HTMLSelectElement) {
			last.focus();
		}
	}

	function addSetColumn() {
		state.columns.push(createSetColumn(''));
		commitSetChange();
		const inputs = app.querySelectorAll('input[data-role="set-column-name"]');
		const last = inputs[inputs.length - 1];
		if (last instanceof HTMLInputElement) {
			last.focus();
		}
	}

	/**
	 * A result column got another name: what the output settings say about it
	 * follows — the leaves of the JSON/XML structure and the fields of the
	 * record layout that read it, and a `{column:…}` variable of the file name.
	 * @param {string} from
	 * @param {string} to
	 */
	function renameSetColumnRefs(from, to) {
		if (!from || !to || from === to) {
			return;
		}
		/** @param {StructureNode[]} nodes */
		const walk = (nodes) => {
			for (const node of nodes || []) {
				if ((node.sourceKind || 'column') === 'column' && (node.source || '').trim() === from) {
					node.source = to;
				}
				walk(node.children);
			}
		};
		walk(state.output.json.nodes);
		walk(state.output.xml.nodes);
		for (const field of state.output.fixed.fields) {
			if ((field.column || '').trim() === from) {
				field.column = to;
			}
		}
		state.output.fileName = (state.output.fileName || '').split(`{column:${from}}`).join(`{column:${to}}`);
	}

	function renderSetTab() {
		const section = el('section', { className: 'tab-panel columns-section set-section' });
		const operands = setOperands();
		const firstTable = operands[0] ? setTableByLabel(operands[0].table) : undefined;

		const toolbar = el('div', { className: 'toolbar' });
		toolbar.appendChild(renderToolbarButton('add', strings.setAddTableButton, addSetOperand));
		toolbar.appendChild(renderToolbarButton('add', strings.setAddColumnButton, addSetColumn));
		const fromFirst = renderToolbarButton('list-tree', strings.setColumnsFromFirstButton, setColumnsFromFirst, strings.setColumnsFromFirstTitle);
		fromFirst.disabled = !firstTable;
		toolbar.appendChild(fromFirst);
		toolbar.appendChild(renderPreviewButton());
		section.appendChild(toolbar);
		section.appendChild(el('p', { className: 'hint', text: strings.setHint }));

		if (operands.length === 0) {
			section.appendChild(renderStructureEmptyState('combine', strings.setTablesEmptyText, strings.setTablesEmptyAction, addSetOperand));
			return section;
		}

		section.appendChild(el('h3', { className: 'card-title set-title', text: strings.setTablesTitle }));
		section.appendChild(renderSetOperandsGrid());
		if (operands.length < 2) {
			section.appendChild(el('p', { className: 'hint has-warning-text', text: strings.setNeedsTwoTablesHint }));
		}

		section.appendChild(el('h3', { className: 'card-title set-title', text: strings.setColumnsTitle }));
		if (state.columns.length === 0) {
			section.appendChild(
				firstTable
					? renderStructureEmptyState('symbol-field', strings.setColumnsEmptyText, strings.setColumnsEmptyAction, setColumnsFromFirst)
					: renderStructureEmptyState('symbol-field', strings.setColumnsEmptyText, strings.setAddColumnButton, addSetColumn),
			);
			return section;
		}
		section.appendChild(renderSetColumnsGrid());
		return section;
	}

	/** The tables of the set operation: one row each, with how it is combined with the ones above it. */
	function renderSetOperandsGrid() {
		const operands = setOperands();
		const wrap = el('div', { className: 'columns-table-wrap' });
		const table = el('table', { className: 'columns-table structure-table set-operands-table' });
		table.appendChild(buildColGroup(['num', 'operation', 'table', 'actions'], SET_OPERAND_WIDTHS).colgroup);

		const thead = el('thead');
		const headRow = el('tr');
		headRow.appendChild(el('th', { className: 'col-num' }));
		headRow.appendChild(el('th', { text: strings.setColHeaderOperation }));
		headRow.appendChild(el('th', { text: strings.setColHeaderTable }));
		headRow.appendChild(el('th', { className: 'col-actions col-actions-wide' }));
		headRow.appendChild(el('th', { className: 'col-spacer' }));
		thead.appendChild(headRow);
		table.appendChild(thead);

		const tbody = el('tbody');
		operands.forEach((operand, index) => tbody.appendChild(renderSetOperandRow(operand, index)));
		table.appendChild(tbody);
		wrap.appendChild(table);
		return wrap;
	}

	/**
	 * @param {SetOperand} operand
	 * @param {number} index
	 */
	function renderSetOperandRow(operand, index) {
		const operands = setOperands();
		const row = el('tr');
		row.appendChild(el('td', { className: 'col-num', text: String(index + 1) }));

		// --- Operation: the first table is what the others are combined with ---
		const operationTd = el('td');
		if (index === 0) {
			operationTd.appendChild(el('span', { className: 'set-first-operand', text: strings.setFirstOperandLabel }));
		} else {
			const select = /** @type {HTMLSelectElement} */ (el('select', { className: 'text-input cell-input' }));
			select.setAttribute('data-role', 'set-operation');
			select.setAttribute('aria-label', strings.setColHeaderOperation);
			const labels = {
				union: strings.setOperationUnion,
				union_all: strings.setOperationUnionAll,
				intersect: strings.setOperationIntersect,
				minus: strings.setOperationMinus,
			};
			const current = setOperationOf(operand);
			const raw = String(operand.operation || '').trim();
			// An operation written by hand that nobody knows is still shown,
			// instead of being silently replaced.
			const values = current === null ? [raw, ...SET_OPERATIONS] : SET_OPERATIONS;
			for (const value of values) {
				const opt = /** @type {HTMLOptionElement} */ (el('option', { text: labels[value] || `${value}${strings.setOperationUnknownSuffix}` }));
				opt.value = value;
				select.appendChild(opt);
			}
			select.value = current === null ? raw : current;
			updateFieldError(select, strings.setOperationUnknownError, current === null);
			select.addEventListener('change', () => {
				operand.operation = select.value;
				commitSetChange();
			});
			operationTd.appendChild(wrapSelectWithChevron(select));
		}
		row.appendChild(operationTd);

		// --- Table ---
		const tableTd = el('td');
		const tableSelect = /** @type {HTMLSelectElement} */ (el('select', { className: 'text-input cell-input' }));
		tableSelect.setAttribute('data-role', 'set-table');
		tableSelect.setAttribute('aria-label', strings.setColHeaderTable);
		const labels = setTables.map((table) => table.label);
		const chosen = (operand.table || '').trim();
		populateSelectOptions(tableSelect, labels, chosen, strings.setTableEmptyOption, strings.mappingColumnNotFoundSuffix);
		updateFieldError(
			tableSelect,
			chosen ? strings.setTableNotFoundError : strings.setTableRequiredError,
			!chosen || !labels.includes(chosen),
		);
		tableSelect.addEventListener('change', () => {
			operand.table = tableSelect.value;
			if (index === 0 && state.columns.length === 0) {
				// The first table of a new set operation: its columns are the
				// obvious result columns to start from.
				setColumnsFromFirst();
				return;
			}
			matchSetOperandColumns(operand);
			commitSetChange();
		});
		tableTd.appendChild(wrapSelectWithChevron(tableSelect));
		row.appendChild(tableTd);

		// --- Actions ---
		const actionsTd = el('td', { className: 'col-actions col-actions-wide' });
		const actions = el('div', { className: 'row-actions' });
		/** @param {number} delta */
		const move = (delta) => {
			const target = index + delta;
			const [moved] = operands.splice(index, 1);
			operands.splice(target, 0, moved);
			// Whatever is first now is what the others are combined with; the
			// one that was first needs an operation of its own.
			operands.forEach((entry, position) => {
				entry.operation = position === 0 ? '' : entry.operation || 'union';
			});
			commitSetChange();
		};
		actions.appendChild(renderRowActionButton('chevron-up', strings.setMoveTableUpLabel, () => move(-1), { disabled: index === 0 }));
		actions.appendChild(
			renderRowActionButton('chevron-down', strings.setMoveTableDownLabel, () => move(1), { disabled: index === operands.length - 1 }),
		);
		actions.appendChild(
			renderRowActionButton(
				'trash',
				strings.setRemoveTableLabel,
				() => {
					operands.splice(index, 1);
					if (operands[0]) {
						operands[0].operation = '';
					}
					commitSetChange();
				},
				{ danger: true },
			),
		);
		actionsTd.appendChild(actions);
		row.appendChild(actionsTd);
		row.appendChild(el('td', { className: 'col-spacer' }));
		return row;
	}

	/** Re-checks the name of every result column (see renderSetColumnRow). @type {(() => void)[]} */
	let setNameRefreshers = [];

	/** The result columns: one row each, with the column every table supplies it from. */
	function renderSetColumnsGrid() {
		const operands = setOperands();
		setNameRefreshers = [];
		const order = ['num', 'name', 'type', ...operands.map((_operand, index) => `source${index}`), 'actions'];
		/** @type {Record<string, number>} */
		const widths = Object.assign({}, SET_COLUMN_WIDTHS);
		operands.forEach((_operand, index) => {
			widths[`source${index}`] = SET_SOURCE_WIDTH;
		});

		const wrap = el('div', { className: 'columns-table-wrap' });
		const table = el('table', { className: 'columns-table structure-table set-columns-table' });
		table.appendChild(buildColGroup(order, widths).colgroup);

		const thead = el('thead');
		const headRow = el('tr');
		headRow.appendChild(el('th', { className: 'col-num' }));
		headRow.appendChild(el('th', { text: strings.setColHeaderResult }));
		const thType = el('th', { text: strings.setColHeaderType });
		thType.title = strings.setTypeTitle;
		headRow.appendChild(thType);
		operands.forEach((operand, index) => {
			const label = (operand.table || '').trim() || strings.setUnnamedTableHeader.replace('{0}', String(index + 1));
			const th = el('th', { className: 'set-source-head', text: label });
			th.title = label;
			headRow.appendChild(th);
		});
		headRow.appendChild(el('th', { className: 'col-actions col-actions-wide' }));
		headRow.appendChild(el('th', { className: 'col-spacer' }));
		thead.appendChild(headRow);
		table.appendChild(thead);

		const tbody = el('tbody');
		state.columns.forEach((column, index) => tbody.appendChild(renderSetColumnRow(column, index)));
		table.appendChild(tbody);
		wrap.appendChild(table);
		return wrap;
	}

	/**
	 * @param {Column} column
	 * @param {number} index
	 */
	function renderSetColumnRow(column, index) {
		const operands = setOperands();
		const row = el('tr');
		row.appendChild(el('td', { className: 'col-num', text: String(index + 1) }));

		// --- Name ---
		const nameTd = el('td');
		const nameInput = /** @type {HTMLInputElement} */ (el('input', { className: 'text-input cell-input' }));
		nameInput.type = 'text';
		nameInput.setAttribute('data-role', 'set-column-name');
		nameInput.setAttribute('aria-label', strings.setColHeaderResult);
		nameInput.placeholder = strings.setColumnNamePlaceholder;
		nameInput.value = column.name || '';
		// The name the output settings know the column by: they follow a new
		// one when the field is left.
		let before = (column.name || '').trim();
		const refreshNameError = () => {
			const name = nameInput.value.trim();
			const duplicate = !!name && state.columns.some((other, position) => position !== index && (other.name || '').trim() === name);
			updateFieldError(
				nameInput,
				name ? strings.setColumnNameDuplicateError : strings.setColumnNameRequiredError,
				!name || duplicate,
			);
		};
		setNameRefreshers.push(refreshNameError);
		bindText(
			nameInput,
			(value) => {
				column.name = value;
				// A name typed here can collide with the one of another row, or
				// stop doing so.
				for (const refresh of setNameRefreshers) {
					refresh();
				}
			},
			postEditDebounced,
			() => {
				const now = (column.name || '').trim();
				// Only a name nothing else carries can be followed: with two
				// columns of the old name it is not clear which one was meant.
				if (now !== before && !state.columns.some((other, position) => position !== index && (other.name || '').trim() === before)) {
					renameSetColumnRefs(before, now);
				}
				before = now;
				// Deliberately without redrawing the tab: leaving the field by a
				// click on a button must not take that button away.
				postEdit();
			},
		);
		refreshNameError();
		nameTd.appendChild(nameInput);
		row.appendChild(nameTd);

		// --- Data type (derived from the first table) ---
		const typeTd = el('td', { className: 'set-type-cell', text: column.type || 'string' });
		typeTd.title = strings.setTypeTitle;
		row.appendChild(typeTd);

		// --- The column of every table ---
		const firstType = operands[0] ? setSourceType(operands[0], index) : '';
		operands.forEach((operand, position) => {
			const td = el('td');
			const select = /** @type {HTMLSelectElement} */ (el('select', { className: 'text-input cell-input' }));
			select.setAttribute('data-role', 'set-source');
			const label = (operand.table || '').trim();
			select.setAttribute('aria-label', label || strings.setUnnamedTableHeader.replace('{0}', String(position + 1)));
			const table = setTableByLabel(label);
			const names = table ? table.columns.map((c) => c.name) : [];
			const current = ((operand.columns || [])[index] || '').trim();
			populateSelectOptions(select, names, current, strings.setSourceEmptyOption, table ? strings.mappingColumnNotFoundSuffix : '');
			// Nothing to choose from while the table itself is missing — that is
			// what the row above reports.
			select.disabled = !table;
			if (table) {
				const type = setSourceType(operand, index);
				const notFound = !!current && !names.includes(current);
				updateFieldError(select, current ? strings.setSourceNotFoundError : strings.setSourceRequiredError, !current || notFound);
				if (current && !notFound && position > 0 && firstType && type && type !== firstType) {
					select.classList.add('has-warning');
					select.title = strings.setSourceTypeWarning.replace('{0}', type).replace('{1}', firstType);
				}
			}
			select.addEventListener('change', () => {
				operand.columns[index] = select.value;
				commitSetChange();
			});
			td.appendChild(wrapSelectWithChevron(select));
			row.appendChild(td);
		});

		// --- Actions ---
		const actionsTd = el('td', { className: 'col-actions col-actions-wide' });
		const actions = el('div', { className: 'row-actions' });
		/** @param {number} delta */
		const move = (delta) => {
			const target = index + delta;
			const [moved] = state.columns.splice(index, 1);
			state.columns.splice(target, 0, moved);
			for (const operand of operands) {
				const [source] = operand.columns.splice(index, 1);
				operand.columns.splice(target, 0, source);
			}
			commitSetChange();
		};
		actions.appendChild(renderRowActionButton('chevron-up', strings.setMoveColumnUpLabel, () => move(-1), { disabled: index === 0 }));
		actions.appendChild(
			renderRowActionButton('chevron-down', strings.setMoveColumnDownLabel, () => move(1), {
				disabled: index === state.columns.length - 1,
			}),
		);
		actions.appendChild(
			renderRowActionButton(
				'trash',
				strings.setRemoveColumnLabel,
				() => {
					state.columns.splice(index, 1);
					for (const operand of operands) {
						operand.columns.splice(index, 1);
					}
					commitSetChange();
				},
				{ danger: true },
			),
		);
		actionsTd.appendChild(actions);
		row.appendChild(actionsTd);
		row.appendChild(el('td', { className: 'col-spacer' }));
		return row;
	}

	window.addEventListener('message', (event) => {
		const message = event.data;
		switch (message.type) {
			case 'init':
				strings = message.strings;
				setMode = message.mode === 'set';
				setTables = Array.isArray(message.setTables) ? message.setTables : [];
				tableOptions = Array.isArray(message.tableOptions) ? message.tableOptions : [];
				generatorOptions = Array.isArray(message.generatorOptions) ? message.generatorOptions : [];
				lookupOptions = Array.isArray(message.lookupOptions) ? message.lookupOptions : [];
				fileGeneratorOptions = Array.isArray(message.fileGeneratorOptions) ? message.fileGeneratorOptions : [];
				lastOptionsJson = JSON.stringify([
					message.tableOptions,
					message.generatorOptions,
					message.lookupOptions,
					message.fileGeneratorOptions,
					message.setTables,
				]);
				columnWidths = message.columnWidths && typeof message.columnWidths === 'object' ? message.columnWidths : {};
				parseError = 'parseError' in message ? message.parseError : null;
				if ('table' in message) {
					state = message.table;
					normalizeState();
				}
				render();
				break;
			case 'update': {
				// Second line of defence against our own edit coming back (the
				// extension host already filters those out, see
				// table/editorProvider.ts): if the new state is identical to what
				// is on screen, there is nothing to redraw - and tearing the form
				// down would close an open parameter dialog mid-input.
				const hadError = !!parseError;
				const before = JSON.stringify(state);
				parseError = null;
				state = message.table;
				normalizeState();
				if (!hadError && JSON.stringify(state) === before) {
					break;
				}
				// A real external change (undo, git, text editor): an open
				// parameter dialog would be editing a stale state -> close it
				// without writing anything back.
				if (abandonParamDialog) {
					abandonParamDialog();
				}
				// The foreign key picker edits its column as well (depth,
				// conditions) — and that column is no longer part of the form.
				if (closeFkPicker) {
					closeFkPicker(true);
				}
				render();
				break;
			}
			case 'parseError':
				if (abandonParamDialog) {
					abandonParamDialog();
				}
				if (closeFkPicker) {
					closeFkPicker(true);
				}
				parseError = message.message;
				render();
				break;
			case 'options': {
				// Updated picker lists (tables/generators/lookup lists) after file
				// changes in the workspace. Unchanged -> do nothing at all;
				// changed -> re-render, but only once no input has focus (see
				// renderSoon).
				const optionsJson = JSON.stringify([
					message.tableOptions,
					message.generatorOptions,
					message.lookupOptions,
					message.fileGeneratorOptions,
					message.setTables,
				]);
				setTables = Array.isArray(message.setTables) ? message.setTables : [];
				tableOptions = Array.isArray(message.tableOptions) ? message.tableOptions : [];
				generatorOptions = Array.isArray(message.generatorOptions) ? message.generatorOptions : [];
				lookupOptions = Array.isArray(message.lookupOptions) ? message.lookupOptions : [];
				fileGeneratorOptions = Array.isArray(message.fileGeneratorOptions) ? message.fileGeneratorOptions : [];
				if (optionsJson === lastOptionsJson) {
					break;
				}
				lastOptionsJson = optionsJson;
				if (setMode && !parseError) {
					// The data types of the result columns follow the tables they come from.
					syncSetColumns();
				}
				if (!parseError) {
					deferredRender.renderSoon();
				}
				break;
			}
			case 'previewResult': {
				previewRunning = false;
				refreshPreviewButton();
				const rows = Array.isArray(message.rows) ? message.rows : [];
				showPreviewDialog(Array.isArray(message.columns) ? message.columns : [], rows);
				break;
			}
			case 'previewDone':
				// Run finished without a result (the extension host already showed
				// the error as a notification) — just reset the button.
				previewRunning = false;
				refreshPreviewButton();
				break;
		}
	});

	vscode.postMessage({ type: 'ready' });
})();
