/**
 * Translated texts for the webview (the form).
 *
 * `vscode.l10n` is not available inside a webview (it runs in its own browser
 * context, independent of the extension). The extension host therefore
 * determines the matching language (see table/editorProvider.ts,
 * `vscode.env.language`) and sends the webview this ready-made text object once
 * at startup.
 */
export interface WebviewStrings {
	tabOverview: string;
	tabColumns: string;
	/** Only shown for the JSON/XML file types; `{0}` = the file type ("JSON"/"XML"). */
	tabStructure: string;
	/** Only shown for the fixed-length file type. */
	tabFixedLayout: string;

	// --- Set operation (.tdset): the editor shares this webview, see setop/editorProvider.ts ---
	/** Tab of a set operation (.tdset): takes the place of the columns tab. */
	tabSet: string;
	setHint: string;
	setTablesTitle: string;
	setColumnsTitle: string;
	setAddTableButton: string;
	setAddColumnButton: string;
	setColumnsFromFirstButton: string;
	setColumnsFromFirstTitle: string;
	setColHeaderOperation: string;
	setColHeaderTable: string;
	setFirstOperandLabel: string;
	setOperationUnion: string;
	setOperationUnionAll: string;
	setOperationIntersect: string;
	setOperationMinus: string;
	setOperationUnknownSuffix: string;
	setOperationUnknownError: string;
	setTableEmptyOption: string;
	setTableRequiredError: string;
	setTableNotFoundError: string;
	setColHeaderResult: string;
	setColHeaderType: string;
	setTypeTitle: string;
	/** `{0}` = position of a table that is not selected yet. */
	setUnnamedTableHeader: string;
	setColumnNamePlaceholder: string;
	setColumnNameRequiredError: string;
	setColumnNameDuplicateError: string;
	setSourceEmptyOption: string;
	setSourceRequiredError: string;
	setSourceNotFoundError: string;
	/** `{0}` = data type of this column, `{1}` = data type of the first table's column. */
	setSourceTypeWarning: string;
	setTablesEmptyText: string;
	setTablesEmptyAction: string;
	setNeedsTwoTablesHint: string;
	setColumnsEmptyText: string;
	setColumnsEmptyAction: string;
	setMoveTableUpLabel: string;
	setMoveTableDownLabel: string;
	setRemoveTableLabel: string;
	setMoveColumnUpLabel: string;
	setMoveColumnDownLabel: string;
	setRemoveColumnLabel: string;
	/** Replaces `errorBody` in the set operation editor, whose file is a `.tdset`. */
	setErrorBody: string;

	/** Custom file generators (.filegen) in the file type picker. */
	outputCustomGroupLabel: string;
	outputCustomSectionLabel: string;
	/** Heading above the parameters of the file generator in the file type card. */
	outputCustomParamsLabel: string;
	outputCustomHint: string;
	outputCustomMissingHint: string;
	outputTempHint: string;

	fieldNameLabel: string;
	fieldNamePlaceholder: string;
	fieldSchemaLabel: string;
	fieldSchemaPlaceholder: string;
	fieldDescriptionLabel: string;
	fieldDescriptionPlaceholder: string;
	/** Leading lookup list: one record per list row (see Table.drivingLookup). */
	fieldDrivingLookupLabel: string;
	fieldDrivingLookupHint: string;
	fieldDrivingLookupEmptyOption: string;
	fieldDrivingLookupNotFoundError: string;

	addColumnButton: string;
	/** Shared: clear a search field, and reset manually dragged grid column widths. */
	searchClearLabel: string;
	autoSizeColumnsLabel: string;

	colHeaderName: string;
	colHeaderType: string;
	colHeaderDescription: string;
	colHeaderPk: string;
	colHeaderFk: string;
	/** Header of the grid column holding the "unique" checkbox. */
	colHeaderUnique: string;
	/** Header of the grid column holding the share of empty values. */
	colHeaderNull: string;

	columnNamePlaceholder: string;
	columnDescriptionPlaceholder: string;
	primaryKeyLabel: string;
	foreignKeyLabel: string;
	uniqueLabel: string;
	uniqueImpliedLabel: string;
	/** Shown above the grid while the primary key has several columns; `{0}` = their names. */
	compositeKeyHint: string;
	nullPercentLabel: string;
	nullPercentInvalidError: string;
	nullOnPkError: string;
	nullOnDrivingFkError: string;
	removeColumnLabel: string;
	moveColumnUpLabel: string;
	moveColumnDownLabel: string;
	hideColumnLabel: string;
	unhideColumnLabel: string;

	fkColumnEmptyOption: string;
	/** Picker dialog for the referenced table and column (opened by the FK checkbox / the pencil). */
	fkPickerTitle: string;
	fkPickerSearchPlaceholder: string;
	fkPickerHint: string;
	fkPickerNoTables: string;
	fkPickerNoMatches: string;
	fkPickerCurrent: string;
	fkPickerClear: string;
	/** Display text of the foreign key generator; `{0}` = table, `{1}` = column. */
	fkGeneratorDisplay: string;
	/** The same for a foreign key that is filled in afterwards (see Column.fkDeferred): a dashed arrow. */
	fkGeneratorDisplayDeferred: string;
	fkGeneratorUnset: string;
	fkTableRequiredError: string;
	fkTableNotFoundError: string;
	/** A foreign key to the own table that names its own column as the key. */
	fkSelfColumnError: string;
	/** Marks the table being edited in the foreign key picker. */
	fkPickerOwnTable: string;
	/** Field of the picker shown for a foreign key to the own table (a hierarchy). */
	fkMaxDepthLabel: string;
	fkMaxDepthPlaceholder: string;
	fkMaxDepthHint: string;
	fkMaxDepthError: string;
	/** Checkbox of the picker for a foreign key to another table: filled in once that table exists (see Column.fkDeferred). */
	fkDeferredLabel: string;
	fkDeferredHint: string;
	/** The flag on a foreign key to the own table — only a file edited by hand can carry it. */
	fkDeferredSelfError: string;
	fkColumnRequiredError: string;
	fkColumnNotFoundError: string;
	/** In the picker of a foreign key with a reference: where the records it can point at are set. */
	fkPickerRelationsHint: string;
	fkPickerRelationsLink: string;
	/** In the generator cell of a foreign key several relationships restrict: `{0}` = how many of them. */
	fkGeneratorRelations: string;
	/** Added to the conditions in the generator cell of a foreign key whose relationship has missing records created. */
	fkGeneratorCreatesMissing: string;

	/** The tab of the relationships of a table (see Relation in table/model.ts). */
	tabRelations: string;
	relationsHint: string;
	/** What a value left empty and `in` mean, below the first hint. */
	relationsValueHint: string;
	relationsEmptyText: string;
	/** Shown instead while the table has no foreign key column a relationship could say something about. */
	relationsNoForeignKeysText: string;
	relationAddButton: string;
	relationRemoveLabel: string;
	/** Heading of a relationship: `{0}` = its position, from 1. */
	relationTitle: string;
	relationNameLabel: string;
	relationNamePlaceholder: string;
	/** The share of the table's records a relationship gets, as a weight next to those of the others. */
	relationShareLabel: string;
	relationSharePlaceholder: string;
	/** Next to the field, what the share comes to: `{0}` = the per cent. */
	relationSharePercent: string;
	/** Below the tab's hints while the table has several relationships and no foreign key decides its records. */
	relationShareHint: string;
	/** …and where one does: `{0}` = that foreign key column, `{1}` = the table it points at. */
	relationShareDrivingHint: string;
	relationShareInvalidError: string;
	relationShareMissingError: string;
	relationShareZeroError: string;
	relationShareUnusedError: string;
	/** A share left over in the only relationship of the table (the editor says so; nothing reads it). */
	relationShareSingleError: string;
	/** Mark of the foreign key that decides the records of the table, and what it says on hover. */
	relationKeyDrivingBadge: string;
	relationKeyDrivingTitle: string;
	/** Below a foreign key without conditions: `{0}` = the table it points at. */
	relationKeyUnrestricted: string;
	/** The same for a foreign key to the table itself. */
	relationKeyUnrestrictedSelf: string;
	/** A foreign key column whose reference is not set yet. */
	relationKeyNoTarget: string;
	/** An entry for a column that is no foreign key of the table (any more): `{0}` = the column as the entry names it. */
	relationKeyStaleError: string;
	relationKeyStaleRemoveButton: string;
	/** Shown with the conditions of a foreign key that points at the table itself. */
	fkConditionsSelfHint: string;
	/** How a condition is joined with the one before it; "where" stands in front of the first one. */
	fkConditionConnectorLabel: string;
	fkConditionConnectorAnd: string;
	fkConditionConnectorOr: string;
	fkConditionFirstLabel: string;
	/** `{0}` = the connector as written in the file. */
	fkConditionConnectorError: string;
	fkConditionAddButton: string;
	fkConditionRemoveLabel: string;
	fkConditionColumnLabel: string;
	fkConditionOperatorLabel: string;
	fkConditionValueLabel: string;
	/** Placeholders of the value field: for `=`/`!=`, where leaving it empty means something, and for `in`. */
	fkConditionEmptyPlaceholder: string;
	fkConditionListPlaceholder: string;
	fkConditionColumnRequiredError: string;
	/** `{0}` = the column the condition names. */
	fkConditionColumnNotFoundError: string;
	fkConditionSelfColumnError: string;
	/** `{0}` = the comparison as written in the file. */
	fkConditionOperatorError: string;
	/** `{0}` = the column the condition names. */
	fkConditionValueRequiredError: string;
	/** Box below the conditions: a run creates the records the relationship is missing in the referenced table. */
	fkCreateMissingLabel: string;
	/** `{0}` = the referenced table. */
	fkCreateMissingHint: string;
	fkCreateMissingSelfError: string;
	/** `{0}` = the referenced table, `{1}` = the lookup list that leads it. */
	fkCreateMissingLookupLedError: string;

	generatorColumnHeader: string;
	generatorEmptyOption: string;
	generatorNotFoundSuffix: string;
	generatorCustomGroupLabel: string;
	generatorBuiltinGroupLabel: string;
	generatorEditParamsLabel: string;
	generatorDialogNoParams: string;
	generatorParamEmptyOption: string;
	generatorDoneLabel: string;
	generatorCancelLabel: string;
	generatorRequiredSuffix: string;
	generatorTrueLabel: string;
	generatorFalseLabel: string;
	/** Note in the parameter dialog that values may reference other columns. */
	generatorTemplateHint: string;
	/** Tooltip of the button switching a picker field to free text (and back). */
	generatorTemplateToggleLabel: string;
	generatorTemplatePlaceholder: string;
	/** Warning texts — short forms of the messages in table/editorProvider.ts, used for the cell tooltip. */
	genWarnNoGenerator: string;
	genWarnNotFound: string;
	genWarnFkOnly: string;
	genWarnFkMismatch: string;
	genWarnParamMissing: string;
	genWarnParamInvalid: string;
	genWarnRefNotFound: string;

	previewButton: string;
	/** Title of the preview dialog; `{0}` = number of records. */
	previewDialogTitle: string;
	previewCloseLabel: string;
	/** Shown in a preview cell whose value is missing. */
	previewNullText: string;

	outputSectionTitle: string;
	/** Title of the second output card: file type and its settings. */
	outputFormatSectionTitle: string;
	outputFileNameLabel: string;
	outputFileNameHint: string;
	outputFileNamePlaceholder: string;
	outputAddVariableButton: string;
	outputVariableGroupLabel: string;
	outputColumnGroupLabel: string;
	/** Display names of the built-in file name variables (see FILE_NAME_VARIABLES in table/model.ts). */
	outputVarDate: string;
	outputVarTime: string;
	outputVarDatetime: string;
	outputVarTimestamp: string;
	outputVarSchema: string;
	outputVarTable: string;
	outputVarRecords: string;
	outputFormatLabel: string;
	/** Names of the two file types that are no proper names (CSV, JSON, XML and Excel are). */
	outputFormatFixed: string;
	outputFormatTemp: string;
	outputCsvSectionLabel: string;
	csvDelimiterLabel: string;
	csvDelimiterTab: string;
	csvQuoteAllLabel: string;
	csvDecimalLabel: string;
	csvDateFormatLabel: string;
	csvDatetimeFormatLabel: string;
	csvIncludeHeaderLabel: string;
	csvLineEndingLabel: string;
	csvLineEndingSystem: string;
	csvNullTokenLabel: string;
	csvNullTokenPlaceholder: string;
	csvNullTokenHint: string;
	csvBooleanLabel: string;
	csvBooleanCustom: string;
	csvBoolTrueLabel: string;
	csvBoolFalseLabel: string;

	/** Excel (.xlsx) settings. */
	outputXlsxSectionLabel: string;
	xlsxSheetNameLabel: string;
	xlsxSheetNameHint: string;
	xlsxSheetNamePlaceholder: string;
	xlsxStartCellLabel: string;
	xlsxStartCellHint: string;
	xlsxIncludeHeaderLabel: string;
	xlsxFreezeHeaderLabel: string;
	xlsxAutoFilterLabel: string;
	xlsxAutoFitColumnsLabel: string;

	/** JSON settings. */
	outputJsonSectionLabel: string;
	jsonRootNameLabel: string;
	jsonRootNameHint: string;
	jsonRootNamePlaceholder: string;
	jsonIndentLabel: string;
	jsonIndentCompact: string;
	jsonLinesLabel: string;
	jsonAsciiOnlyLabel: string;
	jsonOmitNullsLabel: string;

	/** XML settings. */
	outputXmlSectionLabel: string;
	xmlRootElementLabel: string;
	xmlRecordElementLabel: string;
	xmlIndentLabel: string;
	xmlDeclarationLabel: string;
	xmlNullHandlingLabel: string;
	xmlNullHandlingEmpty: string;
	xmlNullHandlingOmit: string;
	xmlNullHandlingNil: string;

	/** Shared date/timestamp/encoding labels of the non-CSV file types. */
	formatDateFormatLabel: string;
	formatDatetimeFormatLabel: string;
	formatEncodingLabel: string;

	/**
	 * Structure tab (JSON/XML): the target structure and the value mapping of
	 * its leaves in ONE grid — shape and mapping belong to the same node.
	 */
	schemaHintJson: string;
	schemaHintXml: string;
	schemaAddNodeButton: string;
	schemaAddChildLabel: string;
	schemaFromColumnsButton: string;
	schemaClearButton: string;
	schemaEmptyText: string;
	schemaEmptyAction: string;
	schemaColHeaderName: string;
	schemaColHeaderKind: string;
	schemaColHeaderType: string;
	schemaNamePlaceholder: string;
	schemaNameRequiredError: string;
	schemaKindObject: string;
	schemaKindArray: string;
	schemaKindValue: string;
	schemaKindAttribute: string;
	/** Node kind of the structure tab: the records of another table that point at the record being written, nested into it. */
	schemaKindChildren: string;
	/** Appended to the hint of the structure tab once the workspace has a table that can be nested. */
	schemaChildrenHint: string;
	schemaChildrenTableLabel: string;
	schemaChildrenTableEmptyOption: string;
	/** Shown instead of the table choice when no table has a foreign key to the table of this level. */
	schemaChildrenNoTables: string;
	schemaChildrenTableRequiredError: string;
	schemaChildrenTableNotFoundError: string;
	schemaChildrenViaLabel: string;
	schemaChildrenViaEmptyOption: string;
	schemaChildrenViaRequiredError: string;
	schemaValueTypeAuto: string;
	schemaValueTypeString: string;
	schemaValueTypeNumber: string;
	schemaValueTypeInteger: string;
	schemaValueTypeBoolean: string;
	schemaRemoveNodeLabel: string;
	schemaMoveNodeUpLabel: string;
	schemaMoveNodeDownLabel: string;

	/** Fixed-length settings + the record layout grid. */
	outputFixedSectionLabel: string;
	/** SQL settings. */
	outputSqlSectionLabel: string;
	sqlDialectLabel: string;
	sqlDialectAnsi: string;
	sqlCreateTableLabel: string;
	sqlCreateNone: string;
	sqlCreateCreate: string;
	sqlCreateDropCreate: string;
	sqlTableNameLabel: string;
	sqlTableNamePlaceholder: string;
	sqlTableNameHint: string;
	sqlBatchSizeLabel: string;
	sqlBatchSizePlaceholder: string;
	sqlBatchSizeHint: string;
	sqlConstraintsLabel: string;
	sqlTransactionLabel: string;
	sqlLoadOrderHint: string;
	/** Parquet settings. */
	outputParquetSectionLabel: string;
	parquetCompressionLabel: string;
	parquetCompressionNone: string;
	parquetTimestampUnitLabel: string;
	parquetTimestampMicros: string;
	parquetTimestampMillis: string;
	parquetTimestampNanos: string;
	parquetDecimalScaleLabel: string;
	parquetDecimalScalePlaceholder: string;
	parquetDecimalScaleHint: string;
	parquetHint: string;
	fixedIncludeHeaderLabel: string;
	fixedTruncateLabel: string;
	fixedLineEndingLabel: string;
	fixedLineEndingLf: string;
	fixedLineEndingCrlf: string;
	fixedLayoutHint: string;
	/** `{0}` = total record length in characters. */
	fixedRecordLengthLabel: string;
	fixedAddFieldButton: string;
	fixedFromColumnsButton: string;
	fixedClearButton: string;
	fixedEmptyText: string;
	fixedEmptyAction: string;
	fixedColHeaderColumn: string;
	fixedColHeaderStart: string;
	fixedColHeaderWidth: string;
	fixedColHeaderAlign: string;
	fixedColHeaderPad: string;
	fixedAlignLeft: string;
	fixedAlignRight: string;
	fixedPadSpace: string;
	fixedPadZero: string;
	fixedWidthInvalidError: string;
	fixedRemoveFieldLabel: string;
	fixedMoveFieldUpLabel: string;
	fixedMoveFieldDownLabel: string;

	/** Mapping columns of the structure grid (which value fills a leaf). */
	mappingColHeaderSourceKind: string;
	mappingColHeaderSource: string;
	mappingSourceKindColumn: string;
	mappingSourceKindConstant: string;
	mappingColumnEmptyOption: string;
	mappingColumnNotFoundSuffix: string;
	mappingConstantPlaceholder: string;
	mappingColumnRequiredError: string;
	mappingColumnNotFoundError: string;

	emptyStateText: string;
	emptyStateAction: string;

	errorTitle: string;
	errorBody: string;
	errorHint: string;
}

const en: WebviewStrings = {
	tabOverview: 'Overview',
	tabColumns: 'Columns',
	tabStructure: '{0} Structure',
	tabFixedLayout: 'Record Layout',
	tabSet: 'Set Operation',
	setHint: 'The tables are combined from top to bottom. Two records are the same when they agree in all result columns.',
	setTablesTitle: 'Tables',
	setColumnsTitle: 'Result columns',
	setAddTableButton: 'Add Table',
	setAddColumnButton: 'Add Column',
	setColumnsFromFirstButton: 'Columns of the First Table',
	setColumnsFromFirstTitle: 'Replaces the result columns with the columns of the first table; the other tables take theirs of the same name.',
	setColHeaderOperation: 'Operation',
	setColHeaderTable: 'Table',
	setFirstOperandLabel: 'Starting table',
	setOperationUnion: 'UNION — the records of both, each once',
	setOperationUnionAll: 'UNION ALL — the records of both, duplicates kept',
	setOperationIntersect: 'INTERSECT — only records this table holds too',
	setOperationMinus: 'MINUS — without the records this table holds',
	setOperationUnknownSuffix: ' (unknown)',
	setOperationUnknownError: 'Unknown operation — use UNION, UNION ALL, INTERSECT or MINUS.',
	setTableEmptyOption: '— select table —',
	setTableRequiredError: 'Select the table to combine.',
	setTableNotFoundError: 'This table was not found. It may have been deleted, renamed, or moved.',
	setColHeaderResult: 'Result column',
	setColHeaderType: 'Data type',
	setTypeTitle: 'The data type of the column the first table supplies.',
	setUnnamedTableHeader: 'Table {0}',
	setColumnNamePlaceholder: 'column_name',
	setColumnNameRequiredError: 'A result column needs a name.',
	setColumnNameDuplicateError: 'This name is used more than once.',
	setSourceEmptyOption: '— select column —',
	setSourceRequiredError: 'Select the column of this table that supplies the result column.',
	setSourceNotFoundError: 'This column was not found in the table. It may have been renamed or removed.',
	setSourceTypeWarning: 'Data type {0}, the first table supplies {1} — two records only count as the same where their values are equal as generated.',
	setTablesEmptyText: 'No tables yet. A set operation combines two or more generated tables.',
	setTablesEmptyAction: 'Add the first table',
	setNeedsTwoTablesHint: 'Add at least one more table: there is nothing to combine yet.',
	setColumnsEmptyText: 'No result columns yet.',
	setColumnsEmptyAction: 'Take the columns of the first table',
	setMoveTableUpLabel: 'Move table up',
	setMoveTableDownLabel: 'Move table down',
	setRemoveTableLabel: 'Remove table',
	setMoveColumnUpLabel: 'Move column up',
	setMoveColumnDownLabel: 'Move column down',
	setRemoveColumnLabel: 'Remove column',
	setErrorBody: 'This .tdset file contains invalid TOML and cannot be shown in the visual editor.',
	outputCustomGroupLabel: 'Custom file generators',
	outputCustomSectionLabel: 'Custom file generator',
	outputCustomParamsLabel: 'Parameters',
	outputCustomHint:
		'This generator writes the file itself. The CSV settings below stay available to it through ctx.as_csv(…); everything else is up to its code.',
	outputCustomMissingHint:
		'This file generator was not found. Its .filegen file may have been deleted, or the generator was renamed.',
	outputTempHint:
		'The records are generated as usual — other tables can reference them by foreign key and generators can read them — but no file is written.',

	fieldNameLabel: 'Name',
	fieldNamePlaceholder: 'e.g. customers',
	fieldSchemaLabel: 'Schema',
	fieldSchemaPlaceholder: 'e.g. public',
	fieldDescriptionLabel: 'Description',
	fieldDescriptionPlaceholder: 'What is this table used for? Supports Markdown.',
	fieldDrivingLookupLabel: 'Leading lookup list',
	fieldDrivingLookupHint:
		'Generates exactly one record per row of the list, each row used once and in list order — the record count then comes from the list instead of the project. Every lookup column of this table reads that same row.',
	fieldDrivingLookupEmptyOption: '— none —',
	fieldDrivingLookupNotFoundError: 'This lookup list was not found. It may have been deleted or renamed.',

	addColumnButton: 'Add Column',
	searchClearLabel: 'Clear search',
	autoSizeColumnsLabel: 'Fit column widths to the content',

	colHeaderName: 'Name',
	colHeaderType: 'Data Type',
	colHeaderDescription: 'Description',
	colHeaderPk: 'PK',
	colHeaderFk: 'FK',
	colHeaderUnique: 'UQ',
	colHeaderNull: 'Empty %',

	columnNamePlaceholder: 'Column name',
	columnDescriptionPlaceholder: 'Description (optional). Supports Markdown.',
	primaryKeyLabel: 'Primary key',
	foreignKeyLabel: 'Foreign key',
	uniqueLabel: 'Unique: every value occurs only once',
	uniqueImpliedLabel: 'Unique: the only primary key column always is',
	compositeKeyHint: 'Primary key ({0}): its columns may repeat on their own — only the combination is unique.',
	nullPercentLabel: 'Share of empty values (NULL) in percent',
	nullPercentInvalidError: 'Use a number from 0 to 100.',
	nullOnPkError: 'A primary key cannot have empty values.',
	nullOnDrivingFkError: 'This foreign key decides the number of records and cannot have empty values.',
	removeColumnLabel: 'Remove column',
	moveColumnUpLabel: 'Move column up',
	moveColumnDownLabel: 'Move column down',
	hideColumnLabel: 'Exclude column from output file (values are still generated)',
	unhideColumnLabel: 'Include column in output file',

	fkColumnEmptyOption: '— select column —',
	fkPickerTitle: 'Referenced table and column',
	fkPickerSearchPlaceholder: 'Search table or column…',
	fkPickerHint: 'Pick the column this foreign key points at. Type to filter; the tree groups tables by their schema.',
	fkPickerNoTables: 'There is no other table in this workspace to reference yet.',
	fkPickerNoMatches: 'No table or column matches the search.',
	fkPickerCurrent: 'Currently referenced',
	fkPickerClear: 'Remove reference',
	fkGeneratorDisplay: 'Foreign key → {0}.{1}',
	fkGeneratorDisplayDeferred: 'Foreign key ⇢ {0}.{1}',
	fkGeneratorUnset: 'Foreign key → not set',
	fkTableRequiredError: 'Select a referenced table.',
	fkTableNotFoundError: 'This table was not found. It may have been deleted, renamed, or moved.',
	fkSelfColumnError: 'A column cannot reference itself. For a hierarchy, pick the key column of this table.',
	fkPickerOwnTable: 'this table',
	fkMaxDepthLabel: 'Maximum depth',
	fkMaxDepthPlaceholder: 'unlimited',
	fkMaxDepthHint:
		'This column points at the table itself: a hierarchy. Every record refers to an earlier one; the first record, and the share this column leaves empty, have none above them. A number limits the levels (1 = no record has a parent).',
	fkMaxDepthError: 'The maximum depth must be a whole number from 1.',
	fkDeferredLabel: 'Fill in afterwards',
	fkDeferredHint:
		'For two tables that reference each other: this foreign key gets its values only once the referenced table exists. It does not decide the number of records.',
	fkDeferredSelfError: 'A reference to the table itself cannot be filled in afterwards — untick "Fill in afterwards".',
	fkColumnRequiredError: 'Select a referenced column.',
	fkColumnNotFoundError: 'This column was not found in the referenced table.',
	fkPickerRelationsHint: 'Which records of the referenced table this foreign key can point at is set for all foreign keys of the table together, on the "Relationships" tab.',
	fkPickerRelationsLink: 'Open relationships',
	fkGeneratorRelations: '{0} relationships',
	fkGeneratorCreatesMissing: 'creates missing records',

	tabRelations: 'Relationships',
	relationsHint:
		'A relationship says for all foreign keys of the table at once which records each of them can point at — "customers from Germany get products sold in Germany". Every record of the table belongs to exactly one relationship. Where a foreign key decides the number of records, every relationship creates records of its own for the records that foreign key can point at in it; otherwise the records are shared out among the relationships — by their shares, or evenly without any. Without a relationship every foreign key can point at any record.',
	relationsValueHint:
		'Conditions are joined by "and" and "or" — "and" binds tighter: a and b or c reads (a and b) or c. A value left empty asks for records without a value (=) or with one (!=); "in" takes several values, separated by commas.',
	relationsEmptyText: 'No relationships yet: every foreign key can point at any record of the table it references.',
	relationsNoForeignKeysText: 'This table has no foreign key columns. Tick "FK" for a column on the "Columns" tab first — a relationship says which records its foreign keys can point at.',
	relationAddButton: 'Add relationship',
	relationRemoveLabel: 'Remove relationship',
	relationTitle: 'Relationship {0}',
	relationNameLabel: 'Name',
	relationNamePlaceholder: 'optional, e.g. Germany',
	relationShareLabel: 'Share',
	relationSharePlaceholder: 'even',
	relationSharePercent: '= {0}%',
	relationShareHint:
		'Share: which part of the table\'s records belongs to a relationship. The numbers are weights — "70" and "30" give 70% and 30%, and so do "7" and "3": what counts is one next to the other. Left empty everywhere, the records are shared out evenly. How many records the table gets is set in the project.',
	relationShareDrivingHint:
		'"{0}" decides the number of records: every relationship creates records for each record of {1} that "{0}" can point at in it — as many as the project sets for the table. How the records are split among the relationships follows from the data.',
	relationShareInvalidError: 'Use a number from 0 on, e.g. "70" — or leave the shares of all relationships empty.',
	relationShareMissingError: 'The share is missing — once one relationship has a share, all of them need one.',
	relationShareZeroError: 'All shares are 0, so no relationship would get a record — give at least one a share above 0.',
	relationShareUnusedError: 'A foreign key decides the number of records of this table — this share has no effect.',
	relationShareSingleError: 'With a single relationship there is nothing to share the records with — this share has no effect.',
	relationKeyDrivingBadge: 'decides the records',
	relationKeyDrivingTitle: 'The first foreign key that points at another table: together with the number of records it decides how many records the table gets.',
	relationKeyUnrestricted: 'No conditions: any record of {0}.',
	relationKeyUnrestrictedSelf: 'No conditions: any record before it can be the parent.',
	relationKeyNoTarget: 'No referenced column selected yet — pick one on the "Columns" tab.',
	relationKeyStaleError: '"{0}" is no foreign key column of this table (any more) — the conditions set for it are not applied.',
	relationKeyStaleRemoveButton: 'Remove these conditions',
	fkConditionsSelfHint: 'Only a record that meets the conditions can be the parent; a record without such a record before it has none.',
	fkConditionConnectorLabel: 'Joined with the condition before it by',
	fkConditionConnectorAnd: 'and',
	fkConditionConnectorOr: 'or',
	fkConditionFirstLabel: 'where',
	fkConditionConnectorError: 'Unknown connector "{0}" — use "and" or "or".',
	fkConditionAddButton: 'Add condition',
	fkConditionRemoveLabel: 'Remove condition',
	fkConditionColumnLabel: 'Column of the referenced table',
	fkConditionOperatorLabel: 'Comparison',
	fkConditionValueLabel: 'Value',
	fkConditionEmptyPlaceholder: 'empty: without a value',
	fkConditionListPlaceholder: 'a, b, c',
	fkConditionColumnRequiredError: 'A condition has no column selected.',
	fkConditionColumnNotFoundError: 'A condition looks at column "{0}", which was not found in the referenced table.',
	fkConditionSelfColumnError: 'A condition cannot look at the foreign key column itself.',
	fkConditionOperatorError: 'Unknown comparison "{0}" — use =, !=, <, <=, >, >= or in.',
	fkConditionValueRequiredError: 'The condition on column "{0}" has no value to compare with.',
	fkCreateMissingLabel: 'Create missing records',
	fkCreateMissingHint:
		'If no record of {0} meets the conditions, a run creates one that does — and for a unique foreign key one for each of its records, as far as the number of records of this table is known before the run.',
	fkCreateMissingSelfError: 'A reference to the table itself cannot create missing records — untick the box.',
	fkCreateMissingLookupLedError: '{0} gets exactly one record per row of lookup list "{1}" — no missing records can be created in it. Untick the box.',

	generatorColumnHeader: 'Column generator',
	generatorEmptyOption: '— none —',
	generatorNotFoundSuffix: ' (not found)',
	generatorCustomGroupLabel: 'Custom generators',
	generatorBuiltinGroupLabel: 'Built-in generators',
	generatorEditParamsLabel: 'Edit generator parameters',
	generatorDialogNoParams: 'This generator has no parameters.',
	generatorParamEmptyOption: '— select —',
	generatorDoneLabel: 'Done',
	generatorCancelLabel: 'Cancel',
	generatorRequiredSuffix: ' *',
	generatorTrueLabel: 'true',
	generatorFalseLabel: 'false',
	generatorTemplateHint:
		'Values may reference other columns of this table as {column} — the parameter then differs from record to record.',
	generatorTemplateToggleLabel: 'Enter the value as text: {column} references, or a relative date such as today-90d',
	generatorTemplatePlaceholder: 'e.g. {country}',
	genWarnNoGenerator: 'No generator selected — select and configure one for this column.',
	genWarnNotFound: 'This generator was not found. Its .tdgen file may have been deleted, or the generator was renamed.',
	genWarnFkOnly: 'The Foreign Key generator can only be used on foreign key columns.',
	genWarnFkMismatch: 'Foreign key columns always use the Foreign Key generator.',
	genWarnParamMissing: 'Required parameter "{0}" has no value.',
	genWarnParamInvalid: 'Parameter "{0}" has an invalid value.',
	genWarnRefNotFound: 'Parameter "{0}" references "{1}", which was not found. It may have been deleted or renamed.',

	previewButton: 'Preview',
	previewDialogTitle: 'Preview — {0} records',
	previewCloseLabel: 'Close',
	previewNullText: 'NULL',

	outputSectionTitle: 'File name',
	outputFormatSectionTitle: 'File type',
	outputFileNameLabel: 'File name',
	outputFileNameHint:
		'Combine fixed text with dynamic values. Dynamic parts appear as tags — click a tag to remove it. Empty uses "schema_table".',
	outputFileNamePlaceholder: 'e.g. customers_{date}',
	outputAddVariableButton: 'Add Dynamic Value',
	outputVariableGroupLabel: 'Variables',
	outputColumnGroupLabel: 'Column value (first record)',
	outputVarDate: 'Current date',
	outputVarTime: 'Current time',
	outputVarDatetime: 'Current date + time',
	outputVarTimestamp: 'Unix timestamp',
	outputVarSchema: 'Schema',
	outputVarTable: 'Table name',
	outputVarRecords: 'Number of records',
	outputFormatLabel: 'File type',
	outputFormatFixed: 'Fixed length',
	outputFormatTemp: 'Temporary table (no file)',
	outputCsvSectionLabel: 'CSV settings',
	csvDelimiterLabel: 'Column separator',
	csvDelimiterTab: 'Tab',
	csvQuoteAllLabel: 'Wrap every value in double quotes',
	csvDecimalLabel: 'Decimal separator',
	csvDateFormatLabel: 'Date format',
	csvDatetimeFormatLabel: 'Timestamp format',
	csvIncludeHeaderLabel: 'Write header row',
	csvLineEndingLabel: 'Line ending',
	csvLineEndingSystem: 'As the system has it',
	csvNullTokenLabel: 'Text for empty values (NULL)',
	csvNullTokenPlaceholder: 'nothing',
	csvNullTokenHint: 'Written without quotes, also where every value is quoted — that tells an empty value from an empty text.',
	csvBooleanLabel: 'Boolean values',
	csvBooleanCustom: 'Other…',
	csvBoolTrueLabel: 'Text for true',
	csvBoolFalseLabel: 'Text for false',

	outputXlsxSectionLabel: 'Excel settings',
	xlsxSheetNameLabel: 'Sheet name',
	xlsxSheetNameHint: 'Supports the same {…} variables as the file name. Empty uses the table name.',
	xlsxSheetNamePlaceholder: 'e.g. {table}',
	xlsxStartCellLabel: 'Place table at',
	xlsxStartCellHint: 'Top-left cell of the table, e.g. "A1" or "B3".',
	xlsxIncludeHeaderLabel: 'Write header row',
	xlsxFreezeHeaderLabel: 'Freeze header row',
	xlsxAutoFilterLabel: 'Add auto filter to the header row',
	xlsxAutoFitColumnsLabel: 'Fit column widths to the content',

	outputJsonSectionLabel: 'JSON settings',
	jsonRootNameLabel: 'Root property',
	jsonRootNameHint: 'Wraps the records in {"name": [ … ]}. Empty writes a bare top-level array.',
	jsonRootNamePlaceholder: 'e.g. customers',
	jsonIndentLabel: 'Indentation',
	jsonIndentCompact: 'None (one line)',
	jsonLinesLabel: 'JSON Lines: one record per line, without the surrounding array',
	jsonAsciiOnlyLabel: 'Escape non-ASCII characters as \\uXXXX',
	jsonOmitNullsLabel: 'Leave out properties without a value instead of writing null',

	outputXmlSectionLabel: 'XML settings',
	xmlRootElementLabel: 'Root element',
	xmlRecordElementLabel: 'Record element',
	xmlIndentLabel: 'Indentation',
	xmlDeclarationLabel: 'Write the <?xml …?> declaration',
	xmlNullHandlingLabel: 'Empty values (NULL)',
	xmlNullHandlingEmpty: 'Empty element',
	xmlNullHandlingOmit: 'Leave the element out',
	xmlNullHandlingNil: 'xsi:nil="true"',

	formatDateFormatLabel: 'Date format',
	formatDatetimeFormatLabel: 'Timestamp format',
	formatEncodingLabel: 'Encoding',

	schemaHintJson:
		'Describes ONE record: objects nest, values are the leaves that a column (or a fixed text) fills, and an array writes one entry per child node — an array entry has no name of its own, so the child names are not used.',
	schemaHintXml:
		'Describes ONE record element: objects become nested elements, values become child elements, attributes become attributes of their parent, and an array becomes a repeating element — every child writes one element named after the ARRAY, so its own name is not used.',
	schemaAddNodeButton: 'Add Node',
	schemaAddChildLabel: 'Add child node',
	schemaFromColumnsButton: 'Derive from Columns',
	schemaClearButton: 'Clear Structure',
	schemaEmptyText: 'No structure defined — every column is written as a flat field.',
	schemaEmptyAction: 'Derive structure from the columns',
	schemaColHeaderName: 'Name',
	schemaColHeaderKind: 'Kind',
	schemaColHeaderType: 'Value type',
	schemaNamePlaceholder: 'Node name',
	schemaNameRequiredError: 'Give this node a name — it cannot be written without one.',
	schemaKindObject: 'Object',
	schemaKindArray: 'Array',
	schemaKindValue: 'Value',
	schemaKindAttribute: 'Attribute',
	schemaKindChildren: 'Child records',
	schemaChildrenHint: 'Child records nest the records of another table that point at this one by foreign key — one entry per record, shaped by the nodes below it (or, without any, by that table\'s columns). The file is then written once those tables are generated.',
	schemaChildrenTableLabel: 'Table whose records are nested',
	schemaChildrenTableEmptyOption: '— table —',
	schemaChildrenNoTables: '— no table points here —',
	schemaChildrenTableRequiredError: 'Pick the table whose records are nested here. Only tables with a foreign key to this one can be.',
	schemaChildrenTableNotFoundError: 'This table was not found, or it has no foreign key to this one any more.',
	schemaChildrenViaLabel: 'Foreign key column that links the records',
	schemaChildrenViaEmptyOption: '— linked by —',
	schemaChildrenViaRequiredError: 'Pick the foreign key column by which the records belong to this one.',
	schemaValueTypeAuto: 'Automatic',
	schemaValueTypeString: 'Text',
	schemaValueTypeNumber: 'Number',
	schemaValueTypeInteger: 'Integer',
	schemaValueTypeBoolean: 'Boolean',
	schemaRemoveNodeLabel: 'Remove node',
	schemaMoveNodeUpLabel: 'Move node up',
	schemaMoveNodeDownLabel: 'Move node down',

	outputFixedSectionLabel: 'Fixed-length settings',
	outputSqlSectionLabel: 'SQL settings',
	sqlDialectLabel: 'Database',
	sqlDialectAnsi: 'Standard SQL (neutral)',
	sqlCreateTableLabel: 'Table',
	sqlCreateNone: 'Fill only (INSERT)',
	sqlCreateCreate: 'Create, then fill (CREATE TABLE)',
	sqlCreateDropCreate: 'Drop, create, then fill',
	sqlTableNameLabel: 'Table name in the script',
	sqlTableNamePlaceholder: 'schema and name of this table',
	sqlTableNameHint: 'Dots separate schema and table, e.g. "staging.{table}". Empty uses this table\'s own schema and name.',
	sqlBatchSizeLabel: 'Records per INSERT',
	sqlBatchSizePlaceholder: 'as suits the database',
	sqlBatchSizeHint: 'Empty: 1 for standard SQL, 500 for BigQuery, 1000 otherwise. SQL Server accepts 1000 at most.',
	sqlConstraintsLabel: 'Write primary key and unique constraints (foreign keys go into the load script)',
	sqlTransactionLabel: 'Wrap the INSERT statements in one transaction',
	sqlLoadOrderHint: 'A run also writes load_order.sql: the order in which the SQL files load (parents first) and, for tables the scripts create, the foreign keys — added after the data, so the files themselves load in any order.',
	outputParquetSectionLabel: 'Parquet settings',
	parquetCompressionLabel: 'Compression',
	parquetCompressionNone: 'None',
	parquetTimestampUnitLabel: 'Timestamp resolution',
	parquetTimestampMicros: 'Microseconds',
	parquetTimestampMillis: 'Milliseconds',
	parquetTimestampNanos: 'Nanoseconds',
	parquetDecimalScaleLabel: 'Decimal places of decimal columns',
	parquetDecimalScalePlaceholder: 'floating point',
	parquetDecimalScaleHint: 'With a number, decimal columns are written as exact decimals of that scale (what a NUMERIC column loads); empty writes floating point numbers.',
	parquetHint: 'Every column is written in its data type — a date as a date, not as text. Needs the Python package pyarrow. A binary file: the file preview cannot show it, the value preview can.',
	fixedIncludeHeaderLabel: 'Write header line (column names, padded the same way)',
	fixedTruncateLabel: 'Cut values that do not fit their field',
	fixedLineEndingLabel: 'Line ending',
	fixedLineEndingLf: 'LF (Unix)',
	fixedLineEndingCrlf: 'CRLF (Windows)',
	fixedLayoutHint:
		'The fields sit next to each other without a separator, so order and width alone decide where a value starts and ends.',
	fixedRecordLengthLabel: 'Record length: {0} characters',
	fixedAddFieldButton: 'Add Field',
	fixedFromColumnsButton: 'Derive from Columns',
	fixedClearButton: 'Clear Layout',
	fixedEmptyText: 'No layout defined — every column is written as a 20 character field.',
	fixedEmptyAction: 'Derive layout from the columns',
	fixedColHeaderColumn: 'Column',
	fixedColHeaderStart: 'From',
	fixedColHeaderWidth: 'Width',
	fixedColHeaderAlign: 'Alignment',
	fixedColHeaderPad: 'Padding',
	fixedAlignLeft: 'Left',
	fixedAlignRight: 'Right',
	fixedPadSpace: 'Space',
	fixedPadZero: 'Zero',
	fixedWidthInvalidError: 'Give this field a width of at least one character.',
	fixedRemoveFieldLabel: 'Remove field',
	fixedMoveFieldUpLabel: 'Move field up',
	fixedMoveFieldDownLabel: 'Move field down',

	mappingColHeaderSourceKind: 'Filled from',
	mappingColHeaderSource: 'Value',
	mappingSourceKindColumn: 'Column',
	mappingSourceKindConstant: 'Fixed text',
	mappingColumnEmptyOption: '— select column —',
	mappingColumnNotFoundSuffix: ' (not found)',
	mappingConstantPlaceholder: 'Fixed text',
	mappingColumnRequiredError: 'Select a column.',
	mappingColumnNotFoundError: 'This column was not found in the table. It may have been renamed or removed.',

	emptyStateText: 'No columns yet.',
	emptyStateAction: 'Add first column',

	errorTitle: 'Unable to display file',
	errorBody: 'This .td file contains invalid TOML and cannot be shown in the visual editor.',
	errorHint: 'Use "Reopen Editor With…" (right-click the tab) to open it as text and fix the error.',
};

const de: WebviewStrings = {
	tabOverview: 'Übersicht',
	tabColumns: 'Spalten',
	tabStructure: '{0}-Struktur',
	tabFixedLayout: 'Satzaufbau',
	tabSet: 'Mengenoperation',
	setHint: 'Die Tabellen werden von oben nach unten verknüpft. Zwei Datensätze gelten als gleich, wenn sie in allen Ergebnisspalten übereinstimmen.',
	setTablesTitle: 'Tabellen',
	setColumnsTitle: 'Ergebnisspalten',
	setAddTableButton: 'Tabelle hinzufügen',
	setAddColumnButton: 'Spalte hinzufügen',
	setColumnsFromFirstButton: 'Spalten der ersten Tabelle',
	setColumnsFromFirstTitle: 'Ersetzt die Ergebnisspalten durch die Spalten der ersten Tabelle; die übrigen Tabellen übernehmen ihre gleichnamigen Spalten.',
	setColHeaderOperation: 'Operation',
	setColHeaderTable: 'Tabelle',
	setFirstOperandLabel: 'Ausgangstabelle',
	setOperationUnion: 'UNION – die Datensätze beider, jeden einmal',
	setOperationUnionAll: 'UNION ALL – die Datensätze beider, Duplikate bleiben',
	setOperationIntersect: 'INTERSECT – nur Datensätze, die auch diese Tabelle enthält',
	setOperationMinus: 'MINUS – ohne die Datensätze, die diese Tabelle enthält',
	setOperationUnknownSuffix: ' (unbekannt)',
	setOperationUnknownError: 'Unbekannte Operation – möglich sind UNION, UNION ALL, INTERSECT und MINUS.',
	setTableEmptyOption: '— Tabelle wählen —',
	setTableRequiredError: 'Wähle die Tabelle, die verknüpft werden soll.',
	setTableNotFoundError: 'Diese Tabelle wurde nicht gefunden. Sie wurde möglicherweise gelöscht, umbenannt oder verschoben.',
	setColHeaderResult: 'Ergebnisspalte',
	setColHeaderType: 'Datentyp',
	setTypeTitle: 'Der Datentyp der Spalte, die die erste Tabelle liefert.',
	setUnnamedTableHeader: 'Tabelle {0}',
	setColumnNamePlaceholder: 'spaltenname',
	setColumnNameRequiredError: 'Eine Ergebnisspalte braucht einen Namen.',
	setColumnNameDuplicateError: 'Dieser Name wird mehrfach verwendet.',
	setSourceEmptyOption: '— Spalte wählen —',
	setSourceRequiredError: 'Wähle die Spalte dieser Tabelle, die die Ergebnisspalte liefert.',
	setSourceNotFoundError: 'Diese Spalte wurde in der Tabelle nicht gefunden. Sie wurde möglicherweise umbenannt oder entfernt.',
	setSourceTypeWarning: 'Datentyp {0}, die erste Tabelle liefert {1} – zwei Datensätze gelten nur als gleich, wenn ihre Werte so übereinstimmen, wie sie generiert wurden.',
	setTablesEmptyText: 'Noch keine Tabellen. Eine Mengenoperation verknüpft zwei oder mehr generierte Tabellen.',
	setTablesEmptyAction: 'Erste Tabelle hinzufügen',
	setNeedsTwoTablesHint: 'Füge mindestens eine weitere Tabelle hinzu: Bisher gibt es nichts zu verknüpfen.',
	setColumnsEmptyText: 'Noch keine Ergebnisspalten.',
	setColumnsEmptyAction: 'Spalten der ersten Tabelle übernehmen',
	setMoveTableUpLabel: 'Tabelle nach oben',
	setMoveTableDownLabel: 'Tabelle nach unten',
	setRemoveTableLabel: 'Tabelle entfernen',
	setMoveColumnUpLabel: 'Spalte nach oben',
	setMoveColumnDownLabel: 'Spalte nach unten',
	setRemoveColumnLabel: 'Spalte entfernen',
	setErrorBody: 'Diese .tdset-Datei enthält kein gültiges TOML und kann im visuellen Editor nicht dargestellt werden.',
	outputCustomGroupLabel: 'Eigene Dateigeneratoren',
	outputCustomSectionLabel: 'Eigener Dateigenerator',
	outputCustomParamsLabel: 'Parameter',
	outputCustomHint:
		'Dieser Generator schreibt die Datei selbst. Die CSV-Einstellungen unten bleiben ihm über ctx.as_csv(…) zugänglich; alles Weitere bestimmt sein Code.',
	outputCustomMissingHint:
		'Dieser Dateigenerator wurde nicht gefunden. Seine .filegen-Datei wurde möglicherweise gelöscht oder der Generator umbenannt.',
	outputTempHint:
		'Die Datensätze werden wie gewohnt erzeugt — andere Tabellen können sie über Fremdschlüssel referenzieren und Generatoren sie lesen —, es wird aber keine Datei geschrieben.',

	fieldNameLabel: 'Name',
	fieldNamePlaceholder: 'z. B. customers',
	fieldSchemaLabel: 'Schema',
	fieldSchemaPlaceholder: 'z. B. public',
	fieldDescriptionLabel: 'Beschreibung',
	fieldDescriptionPlaceholder: 'Wofür wird diese Tabelle verwendet? Markdown wird unterstützt.',
	fieldDrivingLookupLabel: 'Führende Nachschlageliste',
	fieldDrivingLookupHint:
		'Erzeugt genau einen Datensatz je Zeile der Liste — jede Zeile genau einmal, in Listenreihenfolge. Die Datensatzanzahl kommt dann aus der Liste statt aus dem Projekt; alle Nachschlage-Spalten dieser Tabelle lesen dieselbe Zeile.',
	fieldDrivingLookupEmptyOption: '— keine —',
	fieldDrivingLookupNotFoundError:
		'Diese Nachschlageliste wurde nicht gefunden. Sie wurde möglicherweise gelöscht oder umbenannt.',

	addColumnButton: 'Spalte hinzufügen',
	searchClearLabel: 'Suche leeren',
	autoSizeColumnsLabel: 'Spaltenbreiten an den Inhalt anpassen',

	colHeaderName: 'Name',
	colHeaderType: 'Datentyp',
	colHeaderDescription: 'Beschreibung',
	colHeaderPk: 'PK',
	colHeaderFk: 'FK',
	colHeaderUnique: 'UQ',
	colHeaderNull: 'Leer %',

	columnNamePlaceholder: 'Spaltenname',
	columnDescriptionPlaceholder: 'Beschreibung (optional). Markdown wird unterstützt.',
	primaryKeyLabel: 'Primärschlüssel',
	foreignKeyLabel: 'Fremdschlüssel',
	uniqueLabel: 'Eindeutig: jeder Wert kommt nur einmal vor',
	uniqueImpliedLabel: 'Eindeutig: die einzige Primärschlüssel-Spalte ist es immer',
	compositeKeyHint: 'Primärschlüssel ({0}): die Spalten dürfen sich einzeln wiederholen — eindeutig ist nur die Kombination.',
	nullPercentLabel: 'Anteil leerer Werte (NULL) in Prozent',
	nullPercentInvalidError: 'Eine Zahl von 0 bis 100 angeben.',
	nullOnPkError: 'Ein Primärschlüssel kann keine leeren Werte haben.',
	nullOnDrivingFkError: 'Dieser Fremdschlüssel bestimmt die Datensatzanzahl und kann keine leeren Werte haben.',
	removeColumnLabel: 'Spalte entfernen',
	moveColumnUpLabel: 'Spalte nach oben verschieben',
	moveColumnDownLabel: 'Spalte nach unten verschieben',
	hideColumnLabel: 'Spalte nicht in die Ausgabedatei schreiben (Werte werden trotzdem generiert)',
	unhideColumnLabel: 'Spalte in die Ausgabedatei aufnehmen',

	fkColumnEmptyOption: '— Spalte wählen —',
	fkPickerTitle: 'Referenzierte Tabelle und Spalte',
	fkPickerSearchPlaceholder: 'Tabelle oder Spalte suchen…',
	fkPickerHint:
		'Die Spalte auswählen, auf die dieser Fremdschlüssel zeigt. Tippen filtert; der Baum gruppiert die Tabellen nach ihrem Schema.',
	fkPickerNoTables: 'In diesem Workspace gibt es noch keine andere Tabelle zum Referenzieren.',
	fkPickerNoMatches: 'Keine Tabelle und keine Spalte passt zur Suche.',
	fkPickerCurrent: 'Aktuell referenziert',
	fkPickerClear: 'Referenz entfernen',
	fkGeneratorDisplay: 'Fremdschlüssel → {0}.{1}',
	fkGeneratorDisplayDeferred: 'Fremdschlüssel ⇢ {0}.{1}',
	fkGeneratorUnset: 'Fremdschlüssel → nicht gesetzt',
	fkTableRequiredError: 'Tabelle auswählen.',
	fkTableNotFoundError: 'Diese Tabelle wurde nicht gefunden. Sie wurde möglicherweise gelöscht, umbenannt oder verschoben.',
	fkSelfColumnError: 'Eine Spalte kann nicht sich selbst referenzieren. Für eine Hierarchie die Schlüsselspalte dieser Tabelle wählen.',
	fkPickerOwnTable: 'diese Tabelle',
	fkMaxDepthLabel: 'Maximale Tiefe',
	fkMaxDepthPlaceholder: 'unbegrenzt',
	fkMaxDepthHint:
		'Diese Spalte zeigt auf die Tabelle selbst: eine Hierarchie. Jeder Datensatz verweist auf einen früheren; der erste Datensatz und der Anteil, den diese Spalte leer lässt, haben niemanden über sich. Eine Zahl begrenzt die Ebenen (1 = kein Datensatz hat einen Elternsatz).',
	fkMaxDepthError: 'Die maximale Tiefe muss eine ganze Zahl ab 1 sein.',
	fkDeferredLabel: 'Nachträglich füllen',
	fkDeferredHint:
		'Für zwei Tabellen, die sich gegenseitig referenzieren: dieser Fremdschlüssel erhält seine Werte erst, wenn die referenzierte Tabelle erzeugt ist. Er bestimmt nicht die Anzahl der Datensätze.',
	fkDeferredSelfError: 'Ein Verweis auf die Tabelle selbst lässt sich nicht nachträglich füllen — entferne den Haken bei „Nachträglich füllen“.',
	fkColumnRequiredError: 'Spalte auswählen.',
	fkColumnNotFoundError: 'Diese Spalte wurde in der referenzierten Tabelle nicht gefunden.',
	fkPickerRelationsHint: 'Auf welche Datensätze der referenzierten Tabelle dieser Fremdschlüssel zeigen darf, wird für alle Fremdschlüssel der Tabelle gemeinsam im Tab „Beziehungen“ festgelegt.',
	fkPickerRelationsLink: 'Beziehungen öffnen',
	fkGeneratorRelations: '{0} Beziehungen',
	fkGeneratorCreatesMissing: 'erzeugt fehlende Datensätze',

	tabRelations: 'Beziehungen',
	relationsHint:
		'Eine Beziehung legt für alle Fremdschlüssel der Tabelle zugleich fest, auf welche Datensätze jeder von ihnen zeigen darf — „Kunden aus Deutschland bekommen Produkte, die in Deutschland verkauft werden“. Jeder Datensatz der Tabelle gehört zu genau einer Beziehung. Bestimmt ein Fremdschlüssel die Datensatzanzahl, erzeugt jede Beziehung eigene Datensätze für die Datensätze, auf die dieser Fremdschlüssel in ihr zeigen darf; sonst werden die Datensätze auf die Beziehungen verteilt — nach ihren Anteilen oder, ohne Angabe, gleichmäßig. Ohne Beziehung darf jeder Fremdschlüssel auf jeden Datensatz zeigen.',
	relationsValueHint:
		'Bedingungen werden mit „und“ und „oder“ verknüpft — „und“ bindet stärker: a und b oder c heißt (a und b) oder c. Ein leerer Wert fragt nach Datensätzen ohne Wert (=) bzw. mit Wert (!=); „in“ nimmt mehrere Werte, durch Kommas getrennt.',
	relationsEmptyText: 'Noch keine Beziehungen: jeder Fremdschlüssel darf auf jeden Datensatz der Tabelle zeigen, die er referenziert.',
	relationsNoForeignKeysText: 'Diese Tabelle hat keine Fremdschlüssel-Spalten. Zuerst im Tab „Spalten“ bei einer Spalte „FK“ ankreuzen — eine Beziehung legt fest, auf welche Datensätze ihre Fremdschlüssel zeigen dürfen.',
	relationAddButton: 'Beziehung hinzufügen',
	relationRemoveLabel: 'Beziehung entfernen',
	relationTitle: 'Beziehung {0}',
	relationNameLabel: 'Name',
	relationNamePlaceholder: 'optional, z. B. Deutschland',
	relationShareLabel: 'Anteil',
	relationSharePlaceholder: 'gleich',
	relationSharePercent: '= {0} %',
	relationShareHint:
		'Anteil: welcher Teil der Datensätze der Tabelle zu einer Beziehung gehört. Die Zahlen sind Gewichte — „70“ und „30“ ergeben 70 % und 30 %, „7“ und „3“ ebenso: es zählt das Verhältnis. Überall leer werden die Datensätze gleichmäßig verteilt. Wie viele Datensätze die Tabelle bekommt, legt das Projekt fest.',
	relationShareDrivingHint:
		'„{0}“ bestimmt die Datensatzanzahl: jede Beziehung erzeugt Datensätze für jeden Datensatz von {1}, auf den „{0}“ in ihr zeigen darf — so viele, wie das Projekt für die Tabelle festlegt. Wie sich die Datensätze auf die Beziehungen verteilen, ergibt sich aus den Daten.',
	relationShareInvalidError: 'Eine Zahl ab 0 angeben, z. B. „70“ — oder die Anteile aller Beziehungen leer lassen.',
	relationShareMissingError: 'Der Anteil fehlt — sobald eine Beziehung einen Anteil hat, brauchen ihn alle.',
	relationShareZeroError: 'Alle Anteile sind 0, damit bekäme keine Beziehung einen Datensatz — mindestens einer muss über 0 liegen.',
	relationShareUnusedError: 'Ein Fremdschlüssel bestimmt die Datensatzanzahl dieser Tabelle — dieser Anteil hat keine Wirkung.',
	relationShareSingleError: 'Bei nur einer Beziehung gibt es nichts aufzuteilen — dieser Anteil hat keine Wirkung.',
	relationKeyDrivingBadge: 'bestimmt die Datensätze',
	relationKeyDrivingTitle: 'Der erste Fremdschlüssel, der auf eine andere Tabelle zeigt: zusammen mit der Anzahl bestimmt er, wie viele Datensätze die Tabelle bekommt.',
	relationKeyUnrestricted: 'Keine Bedingungen: jeder Datensatz von {0}.',
	relationKeyUnrestrictedSelf: 'Keine Bedingungen: jeder Datensatz davor kann der Elternsatz sein.',
	relationKeyNoTarget: 'Noch keine referenzierte Spalte ausgewählt — im Tab „Spalten“ festlegen.',
	relationKeyStaleError: '„{0}“ ist keine Fremdschlüssel-Spalte dieser Tabelle (mehr) — die dafür festgelegten Bedingungen werden nicht angewendet.',
	relationKeyStaleRemoveButton: 'Diese Bedingungen entfernen',
	fkConditionsSelfHint: 'Elternsatz kann nur sein, wer die Bedingungen erfüllt; ein Datensatz, vor dem kein solcher steht, hat keinen.',
	fkConditionConnectorLabel: 'Verknüpfung mit der Bedingung davor',
	fkConditionConnectorAnd: 'und',
	fkConditionConnectorOr: 'oder',
	fkConditionFirstLabel: 'wo',
	fkConditionConnectorError: 'Unbekannte Verknüpfung „{0}“ — möglich sind „and“ (und) und „or“ (oder).',
	fkConditionAddButton: 'Bedingung hinzufügen',
	fkConditionRemoveLabel: 'Bedingung entfernen',
	fkConditionColumnLabel: 'Spalte der referenzierten Tabelle',
	fkConditionOperatorLabel: 'Vergleich',
	fkConditionValueLabel: 'Wert',
	fkConditionEmptyPlaceholder: 'leer: ohne Wert',
	fkConditionListPlaceholder: 'a, b, c',
	fkConditionColumnRequiredError: 'Bei einer Bedingung ist keine Spalte ausgewählt.',
	fkConditionColumnNotFoundError: 'Eine Bedingung prüft die Spalte „{0}“, die in der referenzierten Tabelle nicht gefunden wurde.',
	fkConditionSelfColumnError: 'Eine Bedingung kann nicht die Fremdschlüssel-Spalte selbst prüfen.',
	fkConditionOperatorError: 'Unbekannter Vergleich „{0}“ — möglich sind =, !=, <, <=, >, >= und in.',
	fkConditionValueRequiredError: 'Der Bedingung auf die Spalte „{0}“ fehlt der Wert zum Vergleichen.',
	fkCreateMissingLabel: 'Fehlende Datensätze erzeugen',
	fkCreateMissingHint:
		'Erfüllt kein Datensatz von {0} die Bedingungen, erzeugt ein Lauf dort einen passenden — bei einem eindeutigen Fremdschlüssel einen für jeden seiner Datensätze, soweit die Datensatzanzahl dieser Tabelle vor dem Lauf feststeht.',
	fkCreateMissingSelfError: 'Ein Verweis auf die eigene Tabelle kann keine fehlenden Datensätze erzeugen — den Haken entfernen.',
	fkCreateMissingLookupLedError:
		'{0} bekommt genau einen Datensatz je Zeile der Nachschlageliste „{1}“ — dort lassen sich keine fehlenden Datensätze erzeugen. Den Haken entfernen.',

	generatorColumnHeader: 'Spaltengenerator',
	generatorEmptyOption: '— keiner —',
	generatorNotFoundSuffix: ' (nicht gefunden)',
	generatorCustomGroupLabel: 'Eigene Generatoren',
	generatorBuiltinGroupLabel: 'Eingebaute Generatoren',
	generatorEditParamsLabel: 'Generator-Parameter bearbeiten',
	generatorDialogNoParams: 'Dieser Generator hat keine Parameter.',
	generatorParamEmptyOption: '— auswählen —',
	generatorDoneLabel: 'Fertig',
	generatorCancelLabel: 'Abbrechen',
	generatorRequiredSuffix: ' *',
	generatorTrueLabel: 'wahr',
	generatorFalseLabel: 'falsch',
	generatorTemplateHint:
		'Werte dürfen andere Spalten dieser Tabelle als {spalte} referenzieren — der Parameter unterscheidet sich dann von Datensatz zu Datensatz.',
	generatorTemplateToggleLabel: 'Wert als Text eingeben: {spalte}-Referenzen oder ein relatives Datum wie today-90d',
	generatorTemplatePlaceholder: 'z. B. {land}',
	genWarnNoGenerator: 'Kein Generator ausgewählt — für diese Spalte einen Generator auswählen und konfigurieren.',
	genWarnNotFound:
		'Dieser Generator wurde nicht gefunden. Seine .tdgen-Datei wurde möglicherweise gelöscht oder der Generator umbenannt.',
	genWarnFkOnly: 'Der Fremdschlüssel-Generator kann nur für Fremdschlüssel-Spalten verwendet werden.',
	genWarnFkMismatch: 'Fremdschlüssel-Spalten verwenden immer den Fremdschlüssel-Generator.',
	genWarnParamMissing: 'Pflichtparameter „{0}“ hat keinen Wert.',
	genWarnParamInvalid: 'Parameter „{0}“ hat einen ungültigen Wert.',
	genWarnRefNotFound: 'Parameter „{0}“ referenziert „{1}“ — wurde nicht gefunden, möglicherweise gelöscht oder umbenannt.',

	previewButton: 'Vorschau',
	previewDialogTitle: 'Vorschau — {0} Datensätze',
	previewCloseLabel: 'Schließen',
	previewNullText: 'NULL',

	outputSectionTitle: 'Dateiname',
	outputFormatSectionTitle: 'Dateityp',
	outputFileNameLabel: 'Dateiname',
	outputFileNameHint:
		'Fester Text kombiniert mit dynamischen Werten. Dynamische Teile erscheinen als Tags — Klick auf ein Tag entfernt es. Leer verwendet „schema_tabelle“.',
	outputFileNamePlaceholder: 'z. B. customers_{date}',
	outputAddVariableButton: 'Dynamischen Wert einfügen',
	outputVariableGroupLabel: 'Variablen',
	outputColumnGroupLabel: 'Spaltenwert (erster Datensatz)',
	outputVarDate: 'Aktuelles Datum',
	outputVarTime: 'Aktuelle Uhrzeit',
	outputVarDatetime: 'Aktuelles Datum + Uhrzeit',
	outputVarTimestamp: 'Unix-Zeitstempel',
	outputVarSchema: 'Schema',
	outputVarTable: 'Tabellenname',
	outputVarRecords: 'Datensatzanzahl',
	outputFormatLabel: 'Dateityp',
	outputFormatFixed: 'Feste Satzlänge',
	outputFormatTemp: 'Temporäre Tabelle (keine Datei)',
	outputCsvSectionLabel: 'CSV-Einstellungen',
	csvDelimiterLabel: 'Spaltentrenner',
	csvDelimiterTab: 'Tabulator',
	csvQuoteAllLabel: 'Jeden Wert in doppelte Anführungszeichen setzen',
	csvDecimalLabel: 'Dezimaltrenner',
	csvDateFormatLabel: 'Datumsformat',
	csvDatetimeFormatLabel: 'Zeitstempelformat',
	csvIncludeHeaderLabel: 'Kopfzeile schreiben',
	csvLineEndingLabel: 'Zeilenende',
	csvLineEndingSystem: 'Wie das System',
	csvNullTokenLabel: 'Text für leere Werte (NULL)',
	csvNullTokenPlaceholder: 'nichts',
	csvNullTokenHint: 'Steht ohne Anführungszeichen, auch wenn jeder Wert welche bekommt — so unterscheidet sich ein leerer Wert von einem leeren Text.',
	csvBooleanLabel: 'Wahrheitswerte',
	csvBooleanCustom: 'Andere…',
	csvBoolTrueLabel: 'Text für wahr',
	csvBoolFalseLabel: 'Text für falsch',

	outputXlsxSectionLabel: 'Excel-Einstellungen',
	xlsxSheetNameLabel: 'Blattname',
	xlsxSheetNameHint: 'Unterstützt dieselben {…}-Variablen wie der Dateiname. Leer verwendet den Tabellennamen.',
	xlsxSheetNamePlaceholder: 'z. B. {table}',
	xlsxStartCellLabel: 'Tabelle platzieren ab',
	xlsxStartCellHint: 'Linke obere Zelle der Tabelle, z. B. „A1“ oder „B3“.',
	xlsxIncludeHeaderLabel: 'Kopfzeile schreiben',
	xlsxFreezeHeaderLabel: 'Kopfzeile fixieren',
	xlsxAutoFilterLabel: 'Autofilter auf der Kopfzeile setzen',
	xlsxAutoFitColumnsLabel: 'Spaltenbreiten an den Inhalt anpassen',

	outputJsonSectionLabel: 'JSON-Einstellungen',
	jsonRootNameLabel: 'Wurzel-Eigenschaft',
	jsonRootNameHint: 'Klammert die Datensätze in {"name": [ … ]}. Leer schreibt ein reines Array auf oberster Ebene.',
	jsonRootNamePlaceholder: 'z. B. customers',
	jsonIndentLabel: 'Einrückung',
	jsonIndentCompact: 'Keine (eine Zeile)',
	jsonLinesLabel: 'JSON Lines: ein Datensatz je Zeile, ohne umschließendes Array',
	jsonAsciiOnlyLabel: 'Nicht-ASCII-Zeichen als \\uXXXX maskieren',
	jsonOmitNullsLabel: 'Eigenschaften ohne Wert weglassen, statt null zu schreiben',

	outputXmlSectionLabel: 'XML-Einstellungen',
	xmlRootElementLabel: 'Wurzelelement',
	xmlRecordElementLabel: 'Datensatz-Element',
	xmlIndentLabel: 'Einrückung',
	xmlDeclarationLabel: 'Deklaration <?xml …?> schreiben',
	xmlNullHandlingLabel: 'Leere Werte (NULL)',
	xmlNullHandlingEmpty: 'Leeres Element',
	xmlNullHandlingOmit: 'Element weglassen',
	xmlNullHandlingNil: 'xsi:nil="true"',

	formatDateFormatLabel: 'Datumsformat',
	formatDatetimeFormatLabel: 'Zeitstempelformat',
	formatEncodingLabel: 'Encoding',

	schemaHintJson:
		'Beschreibt EINEN Datensatz: Objekte verschachteln, Werte sind die Blätter, die eine Spalte (oder ein fester Text) füllt, und ein Array schreibt einen Eintrag je Kindknoten — ein Array-Eintrag hat keinen eigenen Namen, die Kindnamen werden also nicht verwendet.',
	schemaHintXml:
		'Beschreibt EIN Datensatz-Element: Objekte werden zu verschachtelten Elementen, Werte zu Kindelementen, Attribute zu Attributen ihres Elternelements, und ein Array wird zum wiederholten Element — jedes Kind schreibt ein Element mit dem Namen des ARRAYS, sein eigener Name wird also nicht verwendet.',
	schemaAddNodeButton: 'Knoten hinzufügen',
	schemaAddChildLabel: 'Unterknoten hinzufügen',
	schemaFromColumnsButton: 'Aus Spalten erzeugen',
	schemaClearButton: 'Struktur leeren',
	schemaEmptyText: 'Keine Struktur festgelegt — jede Spalte wird als flaches Feld geschrieben.',
	schemaEmptyAction: 'Struktur aus den Spalten erzeugen',
	schemaColHeaderName: 'Name',
	schemaColHeaderKind: 'Art',
	schemaColHeaderType: 'Werttyp',
	schemaNamePlaceholder: 'Name des Knotens',
	schemaNameRequiredError: 'Diesem Knoten einen Namen geben — ohne Namen kann er nicht geschrieben werden.',
	schemaKindObject: 'Objekt',
	schemaKindArray: 'Array',
	schemaKindValue: 'Wert',
	schemaKindAttribute: 'Attribut',
	schemaKindChildren: 'Kind-Datensätze',
	schemaChildrenHint: 'Kind-Datensätze verschachteln die Datensätze einer anderen Tabelle, die per Fremdschlüssel auf diese zeigen — ein Eintrag je Datensatz, geformt von den Knoten darunter (oder, ohne solche, von den Spalten jener Tabelle). Die Datei wird dann geschrieben, sobald diese Tabellen erzeugt sind.',
	schemaChildrenTableLabel: 'Tabelle, deren Datensätze verschachtelt werden',
	schemaChildrenTableEmptyOption: '— Tabelle —',
	schemaChildrenNoTables: '— keine Tabelle zeigt hierher —',
	schemaChildrenTableRequiredError: 'Bitte die Tabelle wählen, deren Datensätze hier verschachtelt werden. Infrage kommen nur Tabellen mit einem Fremdschlüssel auf diese.',
	schemaChildrenTableNotFoundError: 'Diese Tabelle wurde nicht gefunden, oder sie hat keinen Fremdschlüssel mehr auf diese.',
	schemaChildrenViaLabel: 'Fremdschlüssel-Spalte, die die Datensätze verbindet',
	schemaChildrenViaEmptyOption: '— verbunden über —',
	schemaChildrenViaRequiredError: 'Bitte die Fremdschlüssel-Spalte wählen, über die die Datensätze zu diesem gehören.',
	schemaValueTypeAuto: 'Automatisch',
	schemaValueTypeString: 'Text',
	schemaValueTypeNumber: 'Zahl',
	schemaValueTypeInteger: 'Ganzzahl',
	schemaValueTypeBoolean: 'Wahrheitswert',
	schemaRemoveNodeLabel: 'Knoten entfernen',
	schemaMoveNodeUpLabel: 'Knoten nach oben verschieben',
	schemaMoveNodeDownLabel: 'Knoten nach unten verschieben',

	outputFixedSectionLabel: 'Einstellungen für feste Satzlänge',
	outputSqlSectionLabel: 'SQL-Einstellungen',
	sqlDialectLabel: 'Datenbank',
	sqlDialectAnsi: 'Standard-SQL (neutral)',
	sqlCreateTableLabel: 'Tabelle',
	sqlCreateNone: 'Nur füllen (INSERT)',
	sqlCreateCreate: 'Anlegen, dann füllen (CREATE TABLE)',
	sqlCreateDropCreate: 'Löschen, anlegen, dann füllen',
	sqlTableNameLabel: 'Tabellenname im Skript',
	sqlTableNamePlaceholder: 'Schema und Name dieser Tabelle',
	sqlTableNameHint: 'Punkte trennen Schema und Tabelle, z. B. „staging.{table}“. Leer gilt Schema und Name dieser Tabelle.',
	sqlBatchSizeLabel: 'Datensätze je INSERT',
	sqlBatchSizePlaceholder: 'passend zur Datenbank',
	sqlBatchSizeHint: 'Leer: 1 bei Standard-SQL, 500 bei BigQuery, sonst 1000. SQL Server nimmt höchstens 1000.',
	sqlConstraintsLabel: 'Primärschlüssel und Eindeutigkeit als Constraints schreiben (Fremdschlüssel stehen im Ladeskript)',
	sqlTransactionLabel: 'INSERT-Anweisungen in eine Transaktion fassen',
	sqlLoadOrderHint: 'Ein Lauf schreibt zusätzlich load_order.sql: die Reihenfolge, in der die SQL-Dateien geladen werden (Eltern zuerst), und für Tabellen, die die Skripte anlegen, die Fremdschlüssel — nach den Daten, sodass sich die Dateien selbst in beliebiger Reihenfolge laden lassen.',
	outputParquetSectionLabel: 'Parquet-Einstellungen',
	parquetCompressionLabel: 'Kompression',
	parquetCompressionNone: 'Keine',
	parquetTimestampUnitLabel: 'Auflösung der Zeitstempel',
	parquetTimestampMicros: 'Mikrosekunden',
	parquetTimestampMillis: 'Millisekunden',
	parquetTimestampNanos: 'Nanosekunden',
	parquetDecimalScaleLabel: 'Nachkommastellen von decimal-Spalten',
	parquetDecimalScalePlaceholder: 'Gleitkomma',
	parquetDecimalScaleHint: 'Mit einer Zahl werden decimal-Spalten als exakte Dezimalzahlen mit so vielen Stellen geschrieben (wie eine NUMERIC-Spalte sie lädt); leer als Gleitkommazahlen.',
	parquetHint: 'Jede Spalte wird in ihrem Datentyp geschrieben — ein Datum als Datum, nicht als Text. Braucht das Python-Paket pyarrow. Eine Binärdatei: die Datei-Vorschau kann sie nicht zeigen, die Werte-Vorschau schon.',
	fixedIncludeHeaderLabel: 'Kopfzeile schreiben (Spaltennamen, gleich aufgefüllt)',
	fixedTruncateLabel: 'Werte abschneiden, die nicht ins Feld passen',
	fixedLineEndingLabel: 'Zeilenende',
	fixedLineEndingLf: 'LF (Unix)',
	fixedLineEndingCrlf: 'CRLF (Windows)',
	fixedLayoutHint:
		'Die Felder stehen ohne Trennzeichen nebeneinander — allein Reihenfolge und Breite bestimmen, wo ein Wert beginnt und endet.',
	fixedRecordLengthLabel: 'Satzlänge: {0} Zeichen',
	fixedAddFieldButton: 'Feld hinzufügen',
	fixedFromColumnsButton: 'Aus Spalten erzeugen',
	fixedClearButton: 'Aufbau leeren',
	fixedEmptyText: 'Kein Aufbau festgelegt — jede Spalte wird als 20 Zeichen breites Feld geschrieben.',
	fixedEmptyAction: 'Aufbau aus den Spalten erzeugen',
	fixedColHeaderColumn: 'Spalte',
	fixedColHeaderStart: 'Ab',
	fixedColHeaderWidth: 'Breite',
	fixedColHeaderAlign: 'Ausrichtung',
	fixedColHeaderPad: 'Auffüllen',
	fixedAlignLeft: 'Links',
	fixedAlignRight: 'Rechts',
	fixedPadSpace: 'Leerzeichen',
	fixedPadZero: 'Null',
	fixedWidthInvalidError: 'Diesem Feld eine Breite von mindestens einem Zeichen geben.',
	fixedRemoveFieldLabel: 'Feld entfernen',
	fixedMoveFieldUpLabel: 'Feld nach oben verschieben',
	fixedMoveFieldDownLabel: 'Feld nach unten verschieben',

	mappingColHeaderSourceKind: 'Gefüllt aus',
	mappingColHeaderSource: 'Wert',
	mappingSourceKindColumn: 'Spalte',
	mappingSourceKindConstant: 'Fester Text',
	mappingColumnEmptyOption: '— Spalte wählen —',
	mappingColumnNotFoundSuffix: ' (nicht gefunden)',
	mappingConstantPlaceholder: 'Fester Text',
	mappingColumnRequiredError: 'Spalte auswählen.',
	mappingColumnNotFoundError:
		'Diese Spalte wurde in der Tabelle nicht gefunden. Sie wurde möglicherweise umbenannt oder entfernt.',

	emptyStateText: 'Noch keine Spalten vorhanden.',
	emptyStateAction: 'Erste Spalte hinzufügen',

	errorTitle: 'Datei kann nicht angezeigt werden',
	errorBody: 'Diese .td-Datei enthält kein gültiges TOML und kann im visuellen Editor nicht dargestellt werden.',
	errorHint: 'Über „Reopen Editor With…“ (Rechtsklick auf den Tab) lässt sich die Datei als Text öffnen und der Fehler beheben.',
};

const CATALOG: Record<string, WebviewStrings> = { en, de };

/** Picks the text catalog matching VS Code's display language (`vscode.env.language`). */
export function getWebviewStrings(vscodeLanguage: string): WebviewStrings {
	const lang = vscodeLanguage.toLowerCase().split('-')[0];
	return CATALOG[lang] ?? en;
}
