// @ts-check
// Webview script for the project editor (.tdproject). The counterpart to
// table.js: same structure (tabs, cards, markdown description field) but for
// the project model instead of a table. It shares the stateless building blocks
// with table.js via common.js (loaded before this script, see getHtml in
// project/editorProvider.ts).
//
// The tables tab hosts the complete table picker right here as a tree table
// (grouped by schema namespaces, with checkboxes) — unlike before, no separate
// view in the explorer sidebar.
(function () {
	'use strict';

	/** @type {{ postMessage: (msg: any) => void }} */
	// eslint-disable-next-line no-undef
	const vscode = acquireVsCodeApi();

	// eslint-disable-next-line no-undef
	const {
		el,
		bindText,
		formatDateTime,
		keepTabScroll,
		renderSearchField,
		renderAutoSizeColumnsButton,
		debounce,
		renderTabButton: renderTabButtonCommon,
		renderToolbarButton,
		renderTextField: renderTextFieldCommon,
		renderLabeledMarkdownField,
		renderErrorState,
		variableLabel: variableLabelCommon,
		createDeferredRenderer,
		updateFieldError,
		buildColGroup,
		attachColumnResizeHandle,
		fixColumnWidths,
		showFloatingMenu,
		renderTagField,
	} = window.DatenschmiedeCommon;

	/** @typedef {{path:string,records?:string}} ProjectTable */
	/** @typedef {{path:string,id?:string}} PythonLink */
	/** @typedef {{name:string,records:string,steps?:unknown[]}} ProjectChain `steps`: a chain that is still written into the project (see ProjectChain in src/project/model.ts). */
	/** @typedef {{name:string,description:string,python:PythonLink|null,outputPath:string,requirements:string,seed:string,referenceDate:string,tables:ProjectTable[],chains?:ProjectChain[]}} Project */
	/** @typedef {import('../src/project/chainsView').ProjectChainOption} ProjectChainOption */
	/** @typedef {import('../src/project/chainsView').ProjectChainProblem} ProjectChainProblem */
	/** @typedef {{kind:'group',segment:string,children:ProjectPickerNode[]}} ProjectPickerGroupNode */
	/** @typedef {{kind:'table',path:string,label:string,found:boolean,checked:boolean,locked:boolean,secondary:boolean,lookupDriven?:boolean,drivingLookup?:string,referencedTable?:string}} ProjectPickerTableNode */
	/** @typedef {ProjectPickerGroupNode | ProjectPickerTableNode} ProjectPickerNode */
	/** @typedef {{path:string,label:string,resolved:boolean,ok:boolean}} PythonStatus */
	/** @typedef {{path:string,label:string,fileName:string,ext:string,records?:string,estimatedMin?:number,estimatedMax?:number,lastRunRecords?:number,found:boolean,secondary:boolean,temporary?:boolean,referencedTable?:string}} OutputFileRow */
	/** @typedef {import('../src/project/diagram').ProjectDiagram} ProjectDiagram */
	/** @typedef {import('../src/project/webviewStrings').ProjectWebviewStrings} ProjectWebviewStrings */

	/** @type {ProjectWebviewStrings | null} the strings arrive once via the 'init' message from the extension host */
	let strings = null;
	/** @type {Project} */
	let project = { name: '', description: '', python: null, outputPath: '', requirements: '', seed: '', referenceDate: '', tables: [] };
	/** @type {string | null} */
	let parseError = null;
	/** @type {'overview' | 'tables' | 'chains' | 'diagram'} */
	let activeTab = 'overview';
	/** @type {ProjectPickerNode[]} */
	let pickerTree = [];
	/** @type {OutputFileRow[]} Output files overview (one row per selected table), supplied by the extension host. */
	let outputFiles = [];
	/** Time of the last generator run (epoch ms), or undefined if there was none. */
	let lastRunAt;
	/** Seed of the last generator run — the project's own or the one drawn for that run. @type {number | undefined} */
	let lastRunSeed;
	/** "Today" of the last run's generated values (`2026-01-31T14:30:00`). @type {string | undefined} */
	let lastRunReferenceDate;
	/** @type {ProjectDiagram | null} ER diagram of the selected tables (see src/project/diagram.ts), supplied by the extension host. */
	let diagram = null;
	/**
	 * Where the view onto the ER diagram stands (zoom, offset, whether it still
	 * shows the whole diagram, which columns the boxes list). Kept here and
	 * changed in place by media/diagram.js: the tab is rebuilt with every answer
	 * of the extension host, and the view must not jump back each time.
	 */
	const diagramView = { scale: 1, tx: 0, ty: 0, fitted: true, allColumns: false };
	/** @type {PythonStatus | null} */
	let pythonStatus = null;
	/**
	 * The chains of the workspace the project can select — each a `.tdchain`
	 * file — with the tables of their steps (see buildProjectChainOptions in
	 * src/project/chainsView.ts), supplied by the extension host.
	 * @type {ProjectChainOption[]}
	 */
	let chainOptions = [];
	/**
	 * What is wrong with the chains the project selects as the extension host
	 * last read them, each problem placed (the entry of the project) and worded
	 * (see buildProjectChainProblems in src/project/chainsView.ts). The rules
	 * live there alone; the chains tab only shows what arrives.
	 * @type {ProjectChainProblem[]}
	 */
	let chainProblems = [];
	/** Current search text of the tables tab (purely client-side, no extension host round trip needed). */
	let tablesFilterText = '';
	/**
	 * Manually dragged column widths in the picker tree (px), per column key —
	 * the same pattern as columnWidths in table.js, but remembered per machine
	 * under its own key (see project/editorProvider.ts).
	 * @type {Record<string, number>}
	 */
	let columnWidths = {};
	/** @type {(() => void) | null} set by renderTablesTree: computes the final column widths once the table is in the DOM (see render()). */
	let pendingColumnSizing = null;
	/**
	 * Namespace icon plus the three row icon variants (normal/locked/invalid) as
	 * webview URI pairs (light/dark) — they arrive once via the 'init' message
	 * from the extension host (see project/editorProvider.ts, the same SVGs as
	 * the file icon in the explorer).
	 * @type {{normal:{dark:string,light:string},required:{dark:string,light:string},invalid:{dark:string,light:string},namespace:{dark:string,light:string}} | null}
	 */
	let treeIcons = null;
	/** Collapsed namespace groups (path made of the dot-separated schema segments, e.g. "ag.cor") — purely client-side, not persisted. @type {Set<string>} */
	const collapsedGroups = new Set();

	/** Resizable columns of the picker tree with their minimum width (px). */
	const RESIZABLE_COLUMNS = [
		{ key: 'name', minWidth: 220 },
		{ key: 'path', minWidth: 200 },
		{ key: 'records', minWidth: 200 },
	];
	/** Fixed column order of the picker tree, for buildColGroup (see common.js). The checkbox lives inside the name column of the tree row itself (see renderTableRow), not in a column of its own. */
	const COLUMN_ORDER = ['name', 'path', 'records', 'actions'];
	/** Indentation per tree level (px) — room for a twistie (16px) plus spacing (4px), see renderGroupRow/renderTableRow. */
	const INDENT_UNIT = 20;

	/** Thousands separator for the records column, matching the webview language (see <html lang> in project/editorProvider.ts#getHtml). */
	const recordsNumberFormat = new Intl.NumberFormat(document.documentElement.lang === 'de' ? 'de-DE' : 'en-US');

	/** Formats a number with the webview language's thousands separator. @param {number} n */
	function formatRecordsNumber(n) {
		return recordsNumberFormat.format(n);
	}

	/** Strips everything except digits — robust against any language's thousands separator (dot, comma, narrow space, …). @param {string} value */
	function digitsOnly(value) {
		return value.replace(/[^0-9]/g, '');
	}

	/**
	 * Drops the leading zeros of a plain count ("0500" -> "500", "000" -> "0");
	 * anything else (a range, invalid input) is returned unchanged. TOML has no
	 * integer with a leading zero and the number meant is the same, so the form
	 * holds what the file will say — the same pattern as tomlInteger in
	 * src/tomlUtil.ts, which does this once more when the file is written.
	 * @param {string} value
	 */
	function stripLeadingZeros(value) {
		const match = /^0*([1-9]\d*|0)$/.exec(value);
		return match ? match[1] : value;
	}

	/** Number of non-digit characters before `pos` in `str` — used to adjust the cursor while cleaning the input live. @param {string} str @param {number} pos */
	function countNonDigitsBefore(str, pos) {
		let count = 0;
		for (let i = 0; i < pos && i < str.length; i++) {
			if (!/[0-9]/.test(str[i])) {
				count++;
			}
		}
		return count;
	}

	// Cardinality for referenced tables ("5" or "1..3") — a small counterpart to
	// src/table/cardinality.ts for immediate input feedback.
	/** Parses a cardinality; `null` for malformed input or a bound too large to be an exact number. @param {string} raw */
	function parseCardinality(raw) {
		const match = /^\s*(\d+)\s*(?:\.\.\s*(\d+)\s*)?$/.exec(raw || '');
		if (!match) {
			return null;
		}
		const min = Number(match[1]);
		const max = match[2] !== undefined ? Number(match[2]) : min;
		if (min > max || !Number.isSafeInteger(max)) {
			return null;
		}
		return { min, max };
	}

	/**
	 * Display text of a stored `records` value: a plain number with thousands
	 * separators, everything else (a range "1..3", invalid input) unchanged.
	 * @param {string} raw
	 */
	function formatRecordsDisplay(raw) {
		// A count too large to be an exact number (see parseCount in
		// src/table/cardinality.ts) stays as it is: through Number() it would be
		// shown rounded, as a count that is not the stored one.
		return /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? formatRecordsNumber(Number(raw)) : raw;
	}

	/**
	 * The record count the form holds for a table — '' while there is none.
	 *
	 * This is what a record field shows. The tree of the tables tab carries no
	 * count on purpose (see ProjectPickerTableNode in src/project/pickerTree.ts):
	 * it is derived from the document by the extension host and so is older than
	 * whatever was typed since. A field filled from it would show the old count
	 * again after the next rebuild (a tab switch, a search, a collapsed group),
	 * and leaving that field would write the old count back.
	 * @param {string} path
	 */
	function recordsOf(path) {
		const entry = project.tables.find((t) => t.path === path);
		return entry && entry.records !== undefined ? entry.records : '';
	}

	const app = document.getElementById('app');

	function postEdit() {
		vscode.postMessage({ type: 'edit', project });
	}

	const postEditDebounced = debounce(postEdit, 250);

	// Anti-flicker: what the extension host derives from the project and the
	// workspace (tree, output files, diagram) arrives after file changes, after a
	// run and after every edit made in this form. It is always taken over, but it
	// only leads to a re-render when the visible tab would look different (see
	// hostViewKey) — and that one is deferred while an input has focus. For the
	// mechanism see createDeferredRenderer in common.js.

	/** What the visible tab showed of the extension host's state when it was last rendered (see hostViewKey). */
	let renderedHostView = '';

	/**
	 * What the visible tab shows of the state the extension host supplies, as one
	 * comparable string.
	 *
	 * The tables tab shows nothing of it but the tree, and the tree carries no
	 * record counts. So the answer to a count typed there — new estimates for
	 * the overview and the diagram — changes nothing on the tab it was typed on,
	 * and that tab is left alone: rebuilding it would take the focus from the
	 * field or button the user moved on to, and swallow the click that was used
	 * to leave the field (its mousedown and mouseup would hit two different
	 * elements).
	 */
	function hostViewKey() {
		switch (activeTab) {
			case 'tables':
				return JSON.stringify(pickerTree);
			case 'chains':
				// The problems of the chains are not part of it: they are written
				// into the tab as it stands (see applyChainProblems), so that an
				// answer to a keystroke does not rebuild the count being typed.
				return JSON.stringify(chainOptions);
			case 'diagram':
				// Only here: the diagram carries every column of every table, and
				// a column renamed in a `.td` is no reason to rebuild the overview.
				return JSON.stringify(diagram);
			default:
				return JSON.stringify([pickerTree, outputFiles, lastRunAt, lastRunSeed, lastRunReferenceDate]);
		}
	}

	/**
	 * Takes over what the extension host knows about the last run (see
	 * buildDerivedState in src/project/editorProvider.ts).
	 * @param {any} message
	 */
	function readLastRun(message) {
		lastRunAt = message.lastRunAt;
		lastRunSeed = typeof message.lastRunSeed === 'number' ? message.lastRunSeed : undefined;
		lastRunReferenceDate = typeof message.lastRunReferenceDate === 'string' ? message.lastRunReferenceDate : undefined;
	}

	// Seed and reference date — small counterparts to parseSeed and
	// parseReferenceDate in src/project/model.ts for immediate input feedback.
	/** `true` for a seed the run accepts: digits only, exact as a number. @param {string} raw */
	function isValidSeed(raw) {
		return /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw));
	}

	/**
	 * A reference date in the form the runner reports it (`2026-01-31T14:30:00`),
	 * or `null` for anything that is not a real date or time.
	 * @param {string} raw
	 */
	function normalizeReferenceDate(raw) {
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
		const two = (/** @type {number} */ value) => String(value).padStart(2, '0');
		return `${match[1]}-${match[2]}-${match[3]}T${two(hour)}:${two(minute)}:${two(second)}`;
	}

	const deferredRender = createDeferredRenderer(() => render());

	function render() {
		// Before the rebuild: an update from the extension host (linking an
		// interpreter, for instance) must not jump back to the top of the page.
		const restoreScroll = keepTabScroll(app, activeTab);
		app.innerHTML = '';
		deferredRender.clearPending();
		renderedHostView = hostViewKey();
		pendingColumnSizing = null;
		if (!strings) {
			return;
		}
		// Tab bar and content are separate: the bar stays at the top, only the
		// content area scrolls (.tab-content, see main.css).
		const content = el('div', { className: 'tab-content' });
		if (parseError) {
			content.appendChild(renderErrorState(strings, parseError));
			app.appendChild(content);
			return;
		}
		app.appendChild(renderTabs());
		content.appendChild(
			activeTab === 'overview'
				? renderOverviewTab()
				: activeTab === 'tables'
					? renderTablesTab()
					: activeTab === 'chains'
						? renderChainsTab()
						: renderDiagramTab(),
		);
		app.appendChild(content);
		restoreScroll(content);

		// Only now (with the tree table in the real DOM) can the width actually
		// needed per column be measured — see renderTablesTree.
		if (pendingColumnSizing) {
			pendingColumnSizing();
		}
	}

	function renderTabs() {
		const bar = el('div', { className: 'tabbar' });
		bar.setAttribute('role', 'tablist');
		bar.appendChild(renderTabButton('overview', strings.tabOverview));
		bar.appendChild(renderTabButton('tables', `${strings.tabTables} (${countCheckedTables(pickerTree)})`));
		bar.appendChild(renderTabButton('chains', `${strings.tabChains} (${chainsOf().length})`));
		bar.appendChild(renderTabButton('diagram', strings.tabDiagram));
		return bar;
	}

	/** @param {'overview'|'tables'|'chains'|'diagram'} tab @param {string} label */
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
				project.name,
				strings.fieldNamePlaceholder,
				(v) => {
					project.name = v;
				},
				// Large title font, the same in all three editors.
				'title-input',
			),
		);
		section.appendChild(renderDescriptionField());
		stack.appendChild(section);

		stack.appendChild(renderEnvironmentCard());
		stack.appendChild(renderGenerateCard());
		stack.appendChild(renderOutputFilesCard());

		return stack;
	}

	/**
	 * Display name of a `{…}` variable — labels shared with the table editor's
	 * tag field (see variableLabel in common.js), so tags are named identically
	 * in both editors.
	 * @param {string} token
	 */
	function variableLabel(token) {
		return variableLabelCommon(strings, token);
	}

	/** Variables available for the project's output folder (no table/column context). */
	const OUTPUT_PATH_VARIABLES = ['date', 'time', 'datetime', 'timestamp', 'project'];

	/**
	 * Renders a table's file name template read-only: `{…}` parts as tags (the
	 * same look as the editable tag field in the table editor), with the
	 * constant text in between unchanged.
	 * @param {string} template
	 * @param {string} ext
	 */
	function renderFileNamePreview(template, ext) {
		const wrap = el('span', { className: 'filename-preview' });
		const pattern = /\{([^{}]+)\}/g;
		let lastIndex = 0;
		let match;
		while ((match = pattern.exec(template)) !== null) {
			if (match.index > lastIndex) {
				wrap.appendChild(el('span', { text: template.slice(lastIndex, match.index) }));
			}
			const token = match[1];
			const chip = el('span', { className: 'filename-tag' });
			chip.title = `{${token}}`;
			const inner = el('span', { className: 'filename-tag-inner' });
			inner.appendChild(
				el('i', {
					className: `codicon ${token.startsWith('column:') ? 'codicon-symbol-field' : 'codicon-symbol-variable'}`,
				}),
			);
			inner.appendChild(el('span', { text: variableLabel(token) }));
			chip.appendChild(inner);
			wrap.appendChild(chip);
			lastIndex = match.index + match[0].length;
		}
		if (lastIndex < template.length) {
			wrap.appendChild(el('span', { text: template.slice(lastIndex) }));
		}
		wrap.appendChild(el('span', { className: 'filename-ext', text: ext }));
		return wrap;
	}

	/**
	 * "Additional Python packages": path to a requirements.txt listing what this
	 * project's custom generators import beyond the built-ins. The run checks
	 * the linked interpreter against it and offers to install what is missing
	 * (see project/requirements.ts) — nothing is installed silently.
	 */
	function renderRequirementsField() {
		const field = el('div', { className: 'field' });
		field.appendChild(el('label', { text: strings.requirementsLabel }));

		const row = el('div', { className: 'filename-row' });
		const input = /** @type {HTMLInputElement} */ (el('input', { className: 'text-input' }));
		input.type = 'text';
		input.placeholder = strings.requirementsPlaceholder;
		input.value = project.requirements || '';
		input.setAttribute('aria-label', strings.requirementsLabel);
		bindText(
			input,
			(value) => {
				project.requirements = value;
			},
			postEditDebounced,
			postEdit,
		);
		row.appendChild(input);

		// File picker (native VS Code), mirroring the output folder's browse button.
		const browseBtn = el('button', { className: 'icon-button' });
		browseBtn.type = 'button';
		browseBtn.title = strings.requirementsBrowseLabel;
		browseBtn.setAttribute('aria-label', strings.requirementsBrowseLabel);
		browseBtn.appendChild(el('i', { className: 'codicon codicon-file-code' }));
		browseBtn.addEventListener('click', () => {
			vscode.postMessage({ type: 'pickRequirementsFile' });
		});
		row.appendChild(browseBtn);

		if ((project.requirements || '').trim()) {
			const clearBtn = el('button', { className: 'icon-button icon-button-danger' });
			clearBtn.type = 'button';
			clearBtn.title = strings.requirementsClearLabel;
			clearBtn.setAttribute('aria-label', strings.requirementsClearLabel);
			clearBtn.appendChild(el('i', { className: 'codicon codicon-close' }));
			clearBtn.addEventListener('click', () => {
				project.requirements = '';
				postEdit();
				render();
			});
			row.appendChild(clearBtn);
		}

		field.appendChild(row);
		field.appendChild(el('p', { className: 'hint', text: strings.requirementsHint }));
		return field;
	}

	/**
	 * The "output folder" field: a tag field like the file name in the table
	 * editor — constant text plus dynamic variables (date, timestamp, project
	 * name, …). Relative to the project file; empty -> "output".
	 */
	function renderOutputPathField() {
		const field = el('div', { className: 'field' });
		field.appendChild(el('label', { text: strings.outputPathLabel }));

		const row = el('div', { className: 'filename-row' });
		const tagField = renderTagField({
			value: project.outputPath || '',
			placeholder: strings.outputPathPlaceholder,
			ariaLabel: strings.outputPathLabel,
			labelFor: variableLabel,
			iconFor: () => 'symbol-variable',
			onChange: (value, immediate) => {
				project.outputPath = value;
				if (immediate) {
					postEdit();
				} else {
					postEditDebounced();
				}
			},
		});
		row.appendChild(tagField.element);

		// Folder picker (native VS Code) — the result lands in the tag field as
		// constant text; variables can still be added afterwards.
		const browseBtn = el('button', { className: 'icon-button' });
		browseBtn.type = 'button';
		browseBtn.title = strings.outputPathBrowseLabel;
		browseBtn.setAttribute('aria-label', strings.outputPathBrowseLabel);
		browseBtn.appendChild(el('i', { className: 'codicon codicon-folder-opened' }));
		browseBtn.addEventListener('click', () => {
			vscode.postMessage({ type: 'pickOutputFolder' });
		});
		row.appendChild(browseBtn);

		field.appendChild(row);

		// "Insert dynamic value" on its own line below the field.
		const actionsRow = el('div', { className: 'filename-actions' });
		const addBtn = el('button', { className: 'toolbar-btn' });
		addBtn.type = 'button';
		addBtn.appendChild(el('i', { className: 'codicon codicon-add' }));
		addBtn.appendChild(document.createTextNode(strings.outputAddVariableButton));
		addBtn.addEventListener('click', (event) => {
			event.stopPropagation();
			const rect = addBtn.getBoundingClientRect();
			/** @type {any[]} */
			const entries = [{ kind: 'label', text: strings.outputVariableGroupLabel }];
			for (const variable of OUTPUT_PATH_VARIABLES) {
				entries.push({
					kind: 'item',
					text: variableLabel(variable),
					icon: 'symbol-variable',
					onPick: () => tagField.insertVariable(variable),
				});
			}
			showFloatingMenu(rect.left, rect.bottom + 2, entries);
		});
		actionsRow.appendChild(addBtn);
		field.appendChild(actionsRow);

		field.appendChild(el('p', { className: 'hint', text: strings.outputPathHint }));
		return field;
	}

	/**
	 * "Generate test data": the start button and where the files land. Next to
	 * the button stands the time of the last run, so it is visible without
	 * switching to the diagram whether what one sees below is fresh.
	 */
	function renderGenerateCard() {
		const card = el('section', { className: 'field-group card' });

		const toolbar = el('div', { className: 'run-toolbar' });
		const runBtn = el('button', { className: 'run-button' });
		runBtn.type = 'button';
		runBtn.appendChild(el('i', { className: 'codicon codicon-play' }));
		runBtn.appendChild(document.createTextNode(strings.runButtonLabel));
		runBtn.addEventListener('click', () => {
			vscode.postMessage({ type: 'runGeneration' });
		});
		toolbar.appendChild(runBtn);
		const lastRun = formatDateTime(lastRunAt);
		if (lastRun) {
			toolbar.appendChild(
				el('span', { className: 'run-last-time', text: strings.generateLastRunText.replace('{0}', lastRun) }),
			);
		}
		card.appendChild(toolbar);

		card.appendChild(renderOutputPathField());
		card.appendChild(renderRepeatFields());
		return card;
	}

	/**
	 * "Seed" and "reference date": what a run generates from. Both empty, every
	 * run draws other values; both set, the same project produces the same
	 * records again, on any day. Below them stands what the last run used, with
	 * a button that enters it — the way to repeat a run after the fact.
	 */
	function renderRepeatFields() {
		const group = el('div', { className: 'field' });
		const pair = el('div', { className: 'field-pair' });
		pair.appendChild(
			renderRepeatInput({
				label: strings.seedLabel,
				placeholder: strings.seedPlaceholder,
				value: project.seed || '',
				isValid: isValidSeed,
				errorText: strings.seedInvalidError,
				clearLabel: strings.seedClearLabel,
				onChange: (value) => {
					project.seed = value;
				},
			}),
		);
		pair.appendChild(
			renderRepeatInput({
				label: strings.referenceDateLabel,
				placeholder: strings.referenceDatePlaceholder,
				value: project.referenceDate || '',
				isValid: (value) => normalizeReferenceDate(value) !== null,
				errorText: strings.referenceDateInvalidError,
				clearLabel: strings.referenceDateClearLabel,
				onChange: (value) => {
					project.referenceDate = value;
				},
			}),
		);
		group.appendChild(pair);
		group.appendChild(el('p', { className: 'hint', text: strings.repeatHint }));

		const lastRun = renderLastRunOrigin();
		if (lastRun) {
			group.appendChild(lastRun);
		}
		return group;
	}

	/**
	 * One of the two fields of renderRepeatFields: a text input that marks a
	 * value the run would refuse, with a button to empty it again.
	 * @param {{label:string,placeholder:string,value:string,isValid:(value:string)=>boolean,errorText:string,clearLabel:string,onChange:(value:string)=>void}} opts
	 */
	function renderRepeatInput(opts) {
		const field = el('div', { className: 'field' });
		field.appendChild(el('label', { text: opts.label }));

		const row = el('div', { className: 'filename-row' });
		const input = /** @type {HTMLInputElement} */ (el('input', { className: 'text-input' }));
		input.type = 'text';
		input.placeholder = opts.placeholder;
		input.value = opts.value;
		input.setAttribute('aria-label', opts.label);
		// An empty field is fine — it means "none"; only a value that is there
		// and cannot be used is marked.
		const refreshError = () => {
			const value = input.value.trim();
			updateFieldError(input, opts.errorText, value !== '' && !opts.isValid(value));
		};
		refreshError();
		bindText(
			input,
			(value) => {
				opts.onChange(value.trim());
				refreshError();
			},
			postEditDebounced,
			postEdit,
		);
		row.appendChild(input);

		if (opts.value.trim()) {
			const clearBtn = el('button', { className: 'icon-button icon-button-danger' });
			clearBtn.type = 'button';
			clearBtn.title = opts.clearLabel;
			clearBtn.setAttribute('aria-label', opts.clearLabel);
			clearBtn.appendChild(el('i', { className: 'codicon codicon-close' }));
			clearBtn.addEventListener('click', () => {
				opts.onChange('');
				postEdit();
				render();
			});
			row.appendChild(clearBtn);
		}

		field.appendChild(row);
		return field;
	}

	/**
	 * What the last run generated from, with a button that enters both values
	 * in the project — `null` when there was no run yet, or when the project
	 * already says exactly that.
	 */
	function renderLastRunOrigin() {
		if (lastRunSeed === undefined || !lastRunReferenceDate) {
			return null;
		}
		const seed = String(lastRunSeed);
		if ((project.seed || '').trim() === seed && normalizeReferenceDate(project.referenceDate || '') === lastRunReferenceDate) {
			return null;
		}
		// Shown and entered with a space instead of the "T": easier to read, and
		// read back the same.
		const referenceDate = lastRunReferenceDate.replace('T', ' ');
		const row = el('div', { className: 'filename-actions' });
		row.appendChild(
			el('span', {
				className: 'hint',
				text: strings.lastRunOriginText.replace('{0}', seed).replace('{1}', referenceDate),
			}),
		);
		const adoptBtn = el('button', { className: 'toolbar-btn' });
		adoptBtn.type = 'button';
		adoptBtn.appendChild(el('i', { className: 'codicon codicon-pinned' }));
		adoptBtn.appendChild(document.createTextNode(strings.lastRunOriginAdoptButton));
		adoptBtn.addEventListener('click', () => {
			project.seed = seed;
			project.referenceDate = referenceDate;
			postEdit();
			render();
		});
		row.appendChild(adoptBtn);
		return row;
	}

	/**
	 * The "generated files" card: a read-only overview of which file the run
	 * will produce for each selected table (td file, name, file name, record
	 * count) — editing happens in the table editor or on the tables tab.
	 */
	function renderOutputFilesCard() {
		const card = el('section', { className: 'field-group card' });
		card.appendChild(el('h3', { className: 'card-title', text: strings.outputFilesTitle }));
		card.appendChild(el('p', { className: 'hint', text: strings.outputFilesHint }));

		if (outputFiles.length === 0) {
			card.appendChild(el('p', { className: 'hint', text: strings.outputFilesEmptyText }));
			return card;
		}

		const wrap = el('div', { className: 'columns-table-wrap' });
		const table = el('table', { className: 'columns-table output-files-table' });

		const thead = el('thead');
		const headRow = el('tr');
		headRow.appendChild(el('th', { className: 'col-name', text: strings.outputFilesColTable }));
		headRow.appendChild(el('th', { className: 'col-desc', text: strings.outputFilesColFile }));
		headRow.appendChild(el('th', { className: 'col-desc', text: strings.outputFilesColFileName }));
		headRow.appendChild(el('th', { className: 'col-records-wide', text: strings.outputFilesColRecords }));
		headRow.appendChild(el('th', { className: 'col-records-wide col-last-run', text: strings.outputFilesColLastRun }));
		// Takes the width the other columns leave over: empty without a run,
		// otherwise the bar chart belonging to the column on its left.
		headRow.appendChild(el('th', { className: 'col-bar' }));
		thead.appendChild(headRow);
		table.appendChild(thead);

		// Scale of the bars: the largest count of the last run - as in the
		// distribution chart of a lookup list, bar length is relative to the
		// largest value, not to an absolute maximum.
		const maxLastRun = Math.max(0, ...outputFiles.map((row) => row.lastRunRecords || 0));

		const tbody = el('tbody');
		for (const row of outputFiles) {
			const tr = el('tr');

			const nameTd = el('td', { className: 'tree-name-cell' });
			const nameRow = el('span', { className: 'tree-row' });
			if (treeIcons) {
				nameRow.appendChild(renderThemedIcon(row.found ? treeIcons.normal : treeIcons.invalid, 'tree-file-icon'));
			}
			nameRow.appendChild(el('span', { className: 'tree-table-label', text: row.label }));
			if (!row.found) {
				nameRow.appendChild(el('i', { className: 'codicon codicon-warning row-warning-icon' }));
			}
			nameTd.appendChild(nameRow);
			tr.appendChild(nameTd);

			tr.appendChild(el('td', { className: 'col-desc path-cell', text: row.path }));

			const fileNameTd = el('td', { className: 'col-desc' });
			if (!row.found) {
				fileNameTd.appendChild(el('span', { className: 'missing-file-note', text: strings.tablesMissingFileText }));
			} else if (row.temporary) {
				// The temporary file type generates records for other tables to
				// read, but writes nothing — a file name would be a promise the
				// run does not keep.
				fileNameTd.appendChild(el('span', { className: 'records-lookup-note', text: strings.outputFilesTemporaryText }));
			} else {
				fileNameTd.appendChild(renderFileNamePreview(row.fileName, row.ext));
			}
			tr.appendChild(fileNameTd);

			const recordsTd = el('td', { className: 'col-records-wide' });
			// A leading lookup list sets the count without any configured value,
			// so the estimate alone is reason enough to fill the cell.
			if (row.records || row.estimatedMin !== undefined) {
				const recordsWrap = el('span', { className: 'records-cell-row' });
				// The count estimated from the configuration (for referenced
				// tables the cardinality multiplied along the FK chain) rather
				// than just the configured range; ranges use the same "min..max"
				// notation as the cardinality input (100 records × 1..3 →
				// "100..300"). The configuration itself is in the tooltip. If the
				// chain is not computable, the configured value stays.
				let text;
				if (row.estimatedMin !== undefined && row.estimatedMax !== undefined) {
					text =
						row.estimatedMin === row.estimatedMax
							? formatRecordsNumber(row.estimatedMin)
							: `${formatRecordsNumber(row.estimatedMin)}..${formatRecordsNumber(row.estimatedMax)}`;
				} else if (row.secondary) {
					text = `${row.records} ${strings.outputFilesPerRecordSuffix.replace('{0}', row.referencedTable || '')}`;
				} else {
					text = formatRecordsDisplay(row.records);
				}
				const textEl = el('span', { text });
				if (row.secondary) {
					textEl.title = `${row.records} ${strings.outputFilesPerRecordSuffix.replace('{0}', row.referencedTable || '')}`;
				}
				recordsWrap.appendChild(textEl);
				recordsTd.appendChild(recordsWrap);
			}
			tr.appendChild(recordsTd);

			// What the last run really wrote - next to the estimate, so a
			// configuration changed since then is visible as a difference. The
			// number is right-aligned so the digits line up column-wise; the bar
			// next to it makes the sizes comparable at a glance.
			const title =
				row.lastRunRecords !== undefined && formatDateTime(lastRunAt)
					? strings.outputFilesLastRunTitle
							.replace('{0}', formatRecordsNumber(row.lastRunRecords))
							.replace('{1}', formatDateTime(lastRunAt))
					: '';
			const lastRunTd = el('td', { className: 'col-records-wide col-last-run' });
			if (row.lastRunRecords !== undefined) {
				const value = el('span', { text: formatRecordsNumber(row.lastRunRecords) });
				if (title) {
					value.title = title;
				}
				lastRunTd.appendChild(value);
			}
			tr.appendChild(lastRunTd);

			const barTd = el('td', { className: 'col-bar' });
			if (row.lastRunRecords !== undefined && maxLastRun > 0) {
				const track = el('div', { className: 'records-bar-track' });
				const bar = el('div', { className: 'records-bar' });
				bar.style.width = `${(row.lastRunRecords / maxLastRun) * 100}%`;
				track.appendChild(bar);
				if (title) {
					track.title = title;
				}
				barTd.appendChild(track);
			}
			tr.appendChild(barTd);
			tbody.appendChild(tr);
		}
		table.appendChild(tbody);

		wrap.appendChild(table);
		card.appendChild(wrap);
		return card;
	}

	/** Thin wrapper around the shared text field (common.js), using this editor's commit functions. */
	function renderTextField(id, labelText, value, placeholder, onChange, extraClass) {
		return renderTextFieldCommon(id, labelText, value, placeholder, onChange, postEditDebounced, postEdit, extraClass);
	}

	function renderDescriptionField() {
		return renderLabeledMarkdownField(
			strings.fieldDescriptionLabel,
			strings.fieldDescriptionPlaceholder,
			project.description,
			(v) => {
				project.description = v;
			},
			postEditDebounced,
			postEdit,
			(target) => vscode.postMessage({ type: 'openRelative', target }),
		);
	}

	/**
	 * "Python environment": the linked interpreter and the requirements.txt that
	 * says what it has to provide. Both describe the same thing — where the run
	 * executes — so they sit in one card rather than among the project's
	 * description fields.
	 */
	function renderEnvironmentCard() {
		const card = el('section', { className: 'field-group card' });
		card.appendChild(el('h3', { className: 'card-title', text: strings.environmentSectionTitle }));
		card.appendChild(renderPythonField());
		card.appendChild(renderRequirementsField());
		return card;
	}

	/** Linked Python interpreter: status text + icon, plus a button to (re-)link it (see project/python.ts). */
	function renderPythonField() {
		const field = el('div', { className: 'field' });
		field.appendChild(el('label', { text: strings.pythonSectionLabel }));

		const row = el('div', { className: 'python-row' });

		const status = el('span', { className: 'python-status' });
		if (!pythonStatus) {
			status.appendChild(el('i', { className: 'codicon codicon-plug' }));
			status.appendChild(el('span', { text: strings.pythonNotLinkedText }));
		} else if (!pythonStatus.resolved) {
			status.classList.add('python-status-warn');
			status.appendChild(el('i', { className: 'codicon codicon-warning' }));
			status.appendChild(el('span', { text: strings.pythonUnresolvedText }));
		} else if (!pythonStatus.ok) {
			status.classList.add('python-status-warn');
			status.appendChild(el('i', { className: 'codicon codicon-warning' }));
			status.appendChild(el('span', { text: `${pythonStatus.label} — ${strings.pythonBelowMinVersionText}` }));
		} else {
			status.classList.add('python-status-ok');
			status.appendChild(el('i', { className: 'codicon codicon-check' }));
			status.appendChild(el('span', { text: pythonStatus.label }));
		}
		row.appendChild(status);

		const button = el('button', { className: 'toolbar-btn' });
		button.type = 'button';
		button.appendChild(document.createTextNode(pythonStatus ? strings.pythonChangeButton : strings.pythonLinkButton));
		button.addEventListener('click', () => {
			vscode.postMessage({ type: 'changePython' });
		});
		row.appendChild(button);

		field.appendChild(row);
		return field;
	}

	/** Number of tables in the tree that belong to the project. @param {ProjectPickerNode[]} nodes */
	function countCheckedTables(nodes) {
		let count = 0;
		for (const node of nodes) {
			count += node.kind === 'table' ? (node.checked ? 1 : 0) : countCheckedTables(node.children);
		}
		return count;
	}

	/**
	 * Whether a table matches the search text (by label or path).
	 * @param {ProjectPickerTableNode} node
	 * @param {string} filterLower
	 */
	function tableMatchesFilter(node, filterLower) {
		return node.label.toLowerCase().includes(filterLower) || node.path.toLowerCase().includes(filterLower);
	}

	/**
	 * Filters the tree to matching tables, keeping the groups that still contain
	 * at least one match.
	 * @param {ProjectPickerNode[]} nodes
	 * @param {string} filterLower
	 * @returns {ProjectPickerNode[]}
	 */
	function filterNodes(nodes, filterLower) {
		if (!filterLower) {
			return nodes;
		}
		/** @type {ProjectPickerNode[]} */
		const result = [];
		for (const node of nodes) {
			if (node.kind === 'table') {
				if (tableMatchesFilter(node, filterLower)) {
					result.push(node);
				}
			} else {
				const children = filterNodes(node.children, filterLower);
				if (children.length > 0) {
					result.push({ kind: 'group', segment: node.segment, children });
				}
			}
		}
		return result;
	}

	function renderTablesTab() {
		const section = el('section', { className: 'tab-panel tables-section' });

		const treeContainer = el('div');

		const search = renderSearchField({
			value: tablesFilterText,
			placeholder: strings.tablesSearchPlaceholder,
			clearLabel: strings.searchClearLabel,
			extraClass: 'tables-search',
			onChange: (value) => {
				tablesFilterText = value;
				renderTablesTree(treeContainer);
			},
		});
		// Search and the (secondary) column-fit control share one row — the tables
		// tab has no toolbar of its own.
		const searchRow = el('div', { className: 'tables-search-row' });
		searchRow.appendChild(search.element);
		searchRow.appendChild(
			renderAutoSizeColumnsButton({
				label: strings.autoSizeColumnsLabel,
				widths: columnWidths,
				onReset: (widths) => {
					vscode.postMessage({ type: 'columnWidths', columnWidths: widths });
					render();
				},
			}),
		);
		section.appendChild(searchRow);

		section.appendChild(treeContainer);
		renderTablesTree(treeContainer);

		return section;
	}

	/**
	 * Rebuilds the tables tab's tree table from scratch (after every
	 * search/expand/collapse change and on the first render). On the very first
	 * call `container` may still be detached from the real DOM (see render()) —
	 * the final column widths are then only applied once it is really in the
	 * document.
	 * @param {HTMLElement} container
	 */
	function renderTablesTree(container) {
		// A context menu that may still be open refers to the old tree state
		// (e.g. from before an update by the extension host) — close it instead
		// of continuing to work with stale nodes.
		dismissContextMenu();
		container.innerHTML = '';
		pendingColumnSizing = null;

		const filterLower = tablesFilterText.trim().toLowerCase();
		const filterActive = filterLower.length > 0;
		const nodes = filterNodes(pickerTree, filterLower);

		if (nodes.length === 0) {
			const empty = el('div', { className: 'empty-state' });
			empty.appendChild(el('i', { className: 'codicon codicon-table' }));
			if (filterLower) {
				empty.appendChild(el('p', { text: strings.tablesNoMatchesText }));
			} else {
				empty.appendChild(el('p', { text: strings.tablesEmptyStateText }));
				empty.appendChild(el('p', { className: 'hint', text: strings.tablesEmptyStateHint }));
			}
			container.appendChild(empty);
			return;
		}

		const wrap = el('div', { className: 'columns-table-wrap' });
		const table = el('table', { className: 'columns-table project-tables-table' });

		const { colgroup, cols } = buildColGroup(COLUMN_ORDER, columnWidths);
		table.appendChild(colgroup);

		const thead = el('thead');
		const headRow = el('tr');
		const thName = el('th', { className: 'col-name', text: strings.tablesColHeaderTable });
		const thPath = el('th', { className: 'col-desc', text: strings.tablesColHeaderPath });
		const thRecords = el('th', { className: 'col-records-wide', text: strings.tablesColHeaderRecords });
		headRow.appendChild(thName);
		headRow.appendChild(thPath);
		headRow.appendChild(thRecords);
		headRow.appendChild(el('th', { className: 'col-actions' }));
		headRow.appendChild(el('th', { className: 'col-spacer' }));
		thead.appendChild(headRow);
		table.appendChild(thead);

		const resizableHeaders = { name: thName, path: thPath, records: thRecords };
		for (const { key, minWidth } of RESIZABLE_COLUMNS) {
			attachColumnResizeHandle(resizableHeaders[key], cols[key], key, minWidth, columnWidths, (widths) =>
				vscode.postMessage({ type: 'columnWidths', columnWidths: widths }),
			);
		}

		const tbody = el('tbody');
		const refresh = () => renderTablesTree(container);
		appendPickerRows(tbody, nodes, 0, '', filterActive, refresh);
		table.appendChild(tbody);

		wrap.appendChild(table);
		container.appendChild(wrap);

		const sizeColumns = () => fixColumnWidths(table, RESIZABLE_COLUMNS, resizableHeaders, cols, columnWidths);
		if (container.isConnected) {
			// Subsequent re-render (search, expand/collapse): the container is
			// already in the real DOM, so the width can be measured right away.
			sizeColumns();
		} else {
			// First render: the container is not in the DOM yet (see render()).
			pendingColumnSizing = sizeColumns;
		}
	}

	/**
	 * Appends the rows of one tree level (recursively for groups).
	 * @param {HTMLElement} tbody
	 * @param {ProjectPickerNode[]} nodes
	 * @param {number} depth
	 * @param {string} parentPath Dot-separated path of the parent group (for collapsedGroups), empty at the root level.
	 * @param {boolean} filterActive While a search is active every (already match-filtered) group stays expanded — like VS Code's own tree search.
	 * @param {() => void} refresh Re-renders the tree table (after a group was expanded or collapsed).
	 */
	function appendPickerRows(tbody, nodes, depth, parentPath, filterActive, refresh) {
		for (const node of nodes) {
			if (node.kind === 'group') {
				const groupPath = parentPath ? `${parentPath}.${node.segment}` : node.segment;
				const collapsed = !filterActive && collapsedGroups.has(groupPath);
				tbody.appendChild(renderGroupRow(node, depth, groupPath, collapsed, refresh));
				if (!collapsed) {
					appendPickerRows(tbody, node.children, depth + 1, groupPath, filterActive, refresh);
				}
			} else {
				tbody.appendChild(renderTableRow(node, depth));
			}
		}
	}

	/**
	 * Builds a row's indentation/twistie area: indentation by tree depth, then a
	 * 16px twistie (groups) or an equally wide placeholder (tables) — only this
	 * way do the icon and text of group and table rows at the same depth line up
	 * exactly, regardless of whether the row itself is expandable.
	 * @param {number} depth
	 * @param {boolean} [collapsed]
	 */
	function renderTreePrefix(depth, collapsed) {
		const indent = el('span', { className: 'tree-indent' });
		indent.style.width = `${depth * INDENT_UNIT}px`;
		const twistie =
			collapsed === undefined
				? el('span', { className: 'tree-twistie-spacer' })
				: el('span', { className: 'tree-twistie' });
		if (collapsed !== undefined) {
			twistie.appendChild(el('i', { className: `codicon ${collapsed ? 'codicon-chevron-right' : 'codicon-chevron-down'}` }));
		}
		return [indent, twistie];
	}

	/**
	 * @param {{dark:string,light:string}} pair
	 * @param {string} wrapClassName
	 */
	function renderThemedIcon(pair, wrapClassName) {
		const wrap = el('span', { className: wrapClassName });
		const dark = /** @type {HTMLImageElement} */ (el('img', { className: 'icon-dark' }));
		dark.src = pair.dark;
		dark.alt = '';
		const light = /** @type {HTMLImageElement} */ (el('img', { className: 'icon-light' }));
		light.src = pair.light;
		light.alt = '';
		wrap.appendChild(dark);
		wrap.appendChild(light);
		return wrap;
	}

	/** @param {ProjectPickerTableNode} node */
	function renderTableIcon(node) {
		if (!treeIcons) {
			return el('span', { className: 'tree-file-icon' });
		}
		const pair = !node.found ? treeIcons.invalid : node.locked ? treeIcons.required : treeIcons.normal;
		return renderThemedIcon(pair, 'tree-file-icon');
	}

	// Context menu of the namespace rows: webviews have no native VS Code
	// context menu, so this is a custom one styled via the menu theme variables
	// (see .context-menu in main.css).

	/** Tears down the currently open context menu (at most one at a time). @type {(() => void) | null} */
	let closeContextMenu = null;

	/** Closes the open context menu, if any. */
	function dismissContextMenu() {
		if (closeContextMenu) {
			closeContextMenu();
		}
	}

	/**
	 * Collects every group path of a subtree — for "collapse all".
	 * @param {ProjectPickerNode[]} nodes
	 * @param {string} parentPath
	 * @param {string[]} out
	 */
	function collectGroupPaths(nodes, parentPath, out) {
		for (const node of nodes) {
			if (node.kind === 'group') {
				const groupPath = parentPath ? `${parentPath}.${node.segment}` : node.segment;
				out.push(groupPath);
				collectGroupPaths(node.children, groupPath, out);
			}
		}
	}

	/**
	 * Collects every selectable table below a node that is not selected yet —
	 * for "select all". While a search is active `nodes` is already the filtered
	 * subtree, so exactly what is currently visible gets selected.
	 * @param {ProjectPickerNode[]} nodes
	 * @param {string[]} out
	 */
	function collectSelectableTablePaths(nodes, out) {
		for (const node of nodes) {
			if (node.kind === 'group') {
				collectSelectableTablePaths(node.children, out);
			} else if (node.found && !node.checked) {
				out.push(node.path);
			}
		}
	}

	/**
	 * Collects every selected table below a node — for "deselect all".
	 * Deliberately including the locked (automatically included) ones: whether a
	 * table may really be deselected is decided by the extension host — if it is
	 * still needed by a *remaining* table it stays silently selected, whereas
	 * the removed ones may freely reference each other (see removeTables in
	 * project/editorProvider.ts).
	 * @param {ProjectPickerNode[]} nodes
	 * @param {string[]} out
	 */
	function collectCheckedTablePaths(nodes, out) {
		for (const node of nodes) {
			if (node.kind === 'group') {
				collectCheckedTablePaths(node.children, out);
			} else if (node.found && node.checked) {
				out.push(node.path);
			}
		}
	}

	/**
	 * Opens the context menu of a namespace row at position (x, y). Every entry
	 * acts exclusively on the subtree of the clicked node (including the node
	 * itself), never on the whole tree. It is closed by a click outside, Escape,
	 * the window losing focus, or by picking an entry.
	 * @param {number} x
	 * @param {number} y
	 * @param {ProjectPickerGroupNode} node
	 * @param {string} groupPath Dot-separated path of the node (see appendPickerRows).
	 * @param {() => void} refresh
	 */
	function showGroupContextMenu(x, y, node, groupPath, refresh) {
		dismissContextMenu();

		const menu = el('div', { className: 'context-menu' });
		menu.setAttribute('role', 'menu');
		menu.tabIndex = -1;

		/**
		 * @param {string} label
		 * @param {boolean} enabled
		 * @param {() => void} action
		 */
		const addItem = (label, enabled, action) => {
			const item = /** @type {HTMLButtonElement} */ (el('button', { className: 'context-menu-item', text: label }));
			item.type = 'button';
			item.setAttribute('role', 'menuitem');
			item.disabled = !enabled;
			item.addEventListener('click', () => {
				dismissContextMenu();
				action();
			});
			menu.appendChild(item);
		};

		/** @type {string[]} */
		const selectablePaths = [];
		collectSelectableTablePaths(node.children, selectablePaths);
		addItem(strings.tablesMenuSelectAll, selectablePaths.length > 0, () => {
			vscode.postMessage({ type: 'selectTables', paths: selectablePaths });
		});

		/** @type {string[]} */
		const checkedPaths = [];
		collectCheckedTablePaths(node.children, checkedPaths);
		addItem(strings.tablesMenuDeselectAll, checkedPaths.length > 0, () => {
			vscode.postMessage({ type: 'deselectTables', paths: checkedPaths });
		});

		menu.appendChild(el('div', { className: 'context-menu-separator' }));

		// The node itself plus every subgroup of its subtree — the two entries
		// never expand or collapse more than that.
		/** @type {string[]} */
		const subtreeGroupPaths = [groupPath];
		collectGroupPaths(node.children, groupPath, subtreeGroupPaths);

		addItem(strings.tablesMenuExpandAll, true, () => {
			for (const path of subtreeGroupPaths) {
				collapsedGroups.delete(path);
			}
			refresh();
		});
		addItem(strings.tablesMenuCollapseAll, true, () => {
			for (const path of subtreeGroupPaths) {
				collapsedGroups.add(path);
			}
			refresh();
		});

		// Arrow keys move through the enabled entries (Enter activates the
		// focused button as usual).
		menu.addEventListener('keydown', (event) => {
			if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
				return;
			}
			event.preventDefault();
			const items = /** @type {HTMLButtonElement[]} */ ([
				...menu.querySelectorAll('.context-menu-item:not(:disabled)'),
			]);
			if (items.length === 0) {
				return;
			}
			const index = items.indexOf(/** @type {HTMLButtonElement} */ (document.activeElement));
			const step = event.key === 'ArrowDown' ? 1 : -1;
			const next = index === -1 ? (step === 1 ? 0 : items.length - 1) : (index + step + items.length) % items.length;
			items[next].focus();
		});

		document.body.appendChild(menu);
		// Measure only after appending, so the menu can shift left/up if needed
		// instead of extending past the viewport.
		const rect = menu.getBoundingClientRect();
		menu.style.left = `${Math.max(0, Math.min(x, window.innerWidth - rect.width - 4))}px`;
		menu.style.top = `${Math.max(0, Math.min(y, window.innerHeight - rect.height - 4))}px`;
		menu.focus();

		/** @param {MouseEvent} event */
		const onGlobalPointerDown = (event) => {
			if (!(event.target instanceof Node) || !menu.contains(event.target)) {
				dismissContextMenu();
			}
		};
		/** @param {KeyboardEvent} event */
		const onGlobalKeyDown = (event) => {
			if (event.key === 'Escape') {
				event.stopPropagation();
				dismissContextMenu();
			}
		};
		const onWindowBlur = () => dismissContextMenu();
		document.addEventListener('mousedown', onGlobalPointerDown, true);
		document.addEventListener('keydown', onGlobalKeyDown, true);
		window.addEventListener('blur', onWindowBlur);

		closeContextMenu = () => {
			closeContextMenu = null;
			document.removeEventListener('mousedown', onGlobalPointerDown, true);
			document.removeEventListener('keydown', onGlobalKeyDown, true);
			window.removeEventListener('blur', onWindowBlur);
			menu.remove();
		};
	}

	/**
	 * @param {ProjectPickerGroupNode} node
	 * @param {number} depth
	 * @param {string} groupPath
	 * @param {boolean} collapsed
	 * @param {() => void} refresh
	 */
	function renderGroupRow(node, depth, groupPath, collapsed, refresh) {
		const tr = el('tr', { className: 'tree-group-row' });
		const td = el('td', { className: 'tree-group-cell' });
		// +1 for the filler column (see buildColGroup) — otherwise the namespace
		// background would visibly stop short of the content columns on the right.
		td.colSpan = COLUMN_ORDER.length + 1;

		const row = el('span', { className: 'tree-row' });
		for (const part of renderTreePrefix(depth, collapsed)) {
			row.appendChild(part);
		}
		if (treeIcons) {
			row.appendChild(renderThemedIcon(treeIcons.namespace, 'tree-namespace-icon'));
		}
		row.appendChild(el('span', { className: 'tree-group-text', text: node.segment }));
		td.appendChild(row);
		tr.appendChild(td);

		tr.tabIndex = 0;
		tr.setAttribute('role', 'treeitem');
		tr.setAttribute('aria-expanded', String(!collapsed));
		tr.title = collapsed ? strings.tablesExpandGroupTitle : strings.tablesCollapseGroupTitle;
		const toggle = () => {
			if (collapsedGroups.has(groupPath)) {
				collapsedGroups.delete(groupPath);
			} else {
				collapsedGroups.add(groupPath);
			}
			refresh();
		};
		tr.addEventListener('click', toggle);
		tr.addEventListener('keydown', (event) => {
			if (event.key === 'Enter' || event.key === ' ') {
				event.preventDefault();
				toggle();
			}
		});
		tr.addEventListener('contextmenu', (event) => {
			event.preventDefault();
			// Invocation via the context menu key/Shift+F10 reports (0,0) as
			// coordinates — align to the row itself in that case.
			const rowRect = tr.getBoundingClientRect();
			const hasPointer = event.clientX || event.clientY;
			showGroupContextMenu(
				hasPointer ? event.clientX : rowRect.left + 8,
				hasPointer ? event.clientY : rowRect.bottom,
				node,
				groupPath,
				refresh,
			);
		});

		return tr;
	}

	/**
	 * @param {ProjectPickerTableNode} node
	 * @param {number} depth
	 */
	function renderTableRow(node, depth) {
		const tr = el('tr');

		const nameTd = el('td', { className: 'tree-name-cell' });
		const row = el('span', { className: 'tree-row' });
		for (const part of renderTreePrefix(depth)) {
			row.appendChild(part);
		}
		// As in VS Code's own tree views, the checkbox sits indented inside the
		// row itself (after the indentation and twistie placeholder, before the
		// icon) rather than in its own unindented column on the far left.
		const checkbox = /** @type {HTMLInputElement} */ (el('input', { className: 'tree-checkbox' }));
		checkbox.type = 'checkbox';
		checkbox.checked = node.checked;
		checkbox.disabled = !node.found || node.locked;
		checkbox.setAttribute('aria-label', node.label);
		if (!node.found) {
			checkbox.title = strings.tablesInvalidTitle;
		} else if (node.locked) {
			checkbox.title = strings.tablesLockedTooltip;
		}
		checkbox.addEventListener('change', () => {
			// The box now shows what was asked for, not what the tree says. Whatever
			// the extension host answers has to be drawn — also the unchanged tree it
			// sends when it refuses, so that the box snaps back.
			renderedHostView = '';
			vscode.postMessage({ type: 'toggleTable', path: node.path, checked: checkbox.checked });
		});
		row.appendChild(checkbox);
		row.appendChild(renderTableIcon(node));
		row.appendChild(el('span', { className: 'tree-table-label', text: node.label }));
		if (!node.found) {
			row.appendChild(el('i', { className: 'codicon codicon-warning row-warning-icon' }));
		}
		nameTd.appendChild(row);
		tr.appendChild(nameTd);

		tr.appendChild(el('td', { className: 'col-desc path-cell', text: node.path }));

		const recordsTd = el('td', { className: 'col-records-wide' });
		if (!node.found) {
			recordsTd.appendChild(el('span', { className: 'missing-file-note', text: strings.tablesMissingFileText }));
		} else if (!node.checked) {
			// Not part of the project yet -> no record count to show.
		} else {
			// The icon in front of the value marks the kind of table: primary (a
			// fixed total), referenced/secondary (a count per record of the
			// referenced table, possibly a range — see renderRecordsInput) or led
			// by a lookup list (nothing to enter, the list decides).
			const iconTitle = node.lookupDriven
				? strings.tablesLookupIconTooltip.replace('{0}', node.drivingLookup || '')
				: node.secondary
					? strings.tablesReferencedIconTooltip.replace('{0}', node.referencedTable || '')
					: strings.tablesPrimaryIconTooltip;
			const iconName = node.lookupDriven
				? 'codicon-list-selection'
				: node.secondary
					? 'codicon-references'
					: 'codicon-table';
			const icon = el('i', { className: `codicon ${iconName} records-type-icon` });
			icon.title = iconTitle;
			icon.setAttribute('role', 'img');
			icon.setAttribute('aria-label', iconTitle);
			const wrap = el('span', { className: 'records-cell-row' });
			wrap.appendChild(icon);
			if (node.lookupDriven) {
				// The list length is the record count — an input (let alone an
				// empty-is-an-error one) would only pretend there was a choice.
				const note = el('span', {
					className: 'records-lookup-note',
					text: strings.tablesLookupDrivenText.replace('{0}', node.drivingLookup || ''),
				});
				note.title = iconTitle;
				wrap.appendChild(note);
			} else {
				wrap.appendChild(renderRecordsInput(node));
			}
			recordsTd.appendChild(wrap);
		}
		tr.appendChild(recordsTd);

		const actionsTd = el('td', { className: 'col-actions' });
		const openBtn = el('button', { className: 'icon-button' });
		openBtn.type = 'button';
		openBtn.title = strings.tablesOpenFileLabel;
		openBtn.setAttribute('aria-label', strings.tablesOpenFileLabel);
		openBtn.appendChild(el('i', { className: 'codicon codicon-go-to-file' }));
		openBtn.addEventListener('click', () => {
			vscode.postMessage({ type: 'openTable', path: node.path });
		});
		actionsTd.appendChild(openBtn);
		tr.appendChild(actionsTd);

		// Empty filler cell matching the filler column in the header (see buildColGroup).
		tr.appendChild(el('td', { className: 'col-spacer' }));

		return tr;
	}

	/**
	 * Input for the record count — the same field for both kinds of table, only
	 * placeholder and validation rule differ:
	 *
	 * - Primary table: a fixed total, digits only. At rest it shows thousands
	 *   separators (e.g. "12,500"), on focus the bare digits for easier editing
	 *   — similar to how the description field switches between preview and raw
	 *   text. `type="text"` rather than `type="number"`, because a native number
	 *   field cannot display a separator without invalidating the value itself.
	 * - Referenced (secondary) table: the count per record of the referenced
	 *   table, as a number ("5") or a range ("1..3") — without thousands
	 *   separators, since their dot would collide with the range syntax.
	 *
	 * Empty is an error in both cases (mandatory value) — the same rule that
	 * produces the Problems diagnostics in the extension host (see
	 * validateProjectRecords in src/project/validation.ts).
	 * @param {ProjectPickerTableNode} node
	 */
	function renderRecordsInput(node) {
		const input = /** @type {HTMLInputElement} */ (el('input', { className: 'text-input cell-input records-input' }));
		input.type = 'text';
		const raw = recordsOf(node.path);

		if (node.secondary) {
			input.placeholder = strings.tablesRecordsRangePlaceholder;
			input.value = raw;

			const refreshError = () => {
				const value = input.value.trim();
				updateFieldError(
					input,
					value === '' ? strings.tablesRecordsRequiredError : strings.tablesRecordsInvalidError,
					value === '' || !parseCardinality(value),
				);
			};
			const commit = () => {
				const entry = project.tables.find((t) => t.path === node.path);
				if (entry) {
					// A plain count loses its leading zeros ("05" -> "5"); a range
					// stays as typed.
					const value = stripLeadingZeros(input.value.trim());
					entry.records = value === '' ? undefined : value;
				}
			};
			input.addEventListener('input', () => {
				commit();
				postEditDebounced();
				refreshError();
			});
			input.addEventListener('blur', () => {
				// No commit here: every keystroke has been committed already, and a
				// field that was only entered and left must not write anything.
				postEdit();
				refreshError();
				input.value = recordsOf(node.path);
			});
			refreshError();
			return input;
		}

		input.inputMode = 'numeric';
		input.placeholder = strings.tablesRecordsPlaceholder;
		input.value = formatRecordsDisplay(raw);

		const refreshError = () => {
			const digits = digitsOnly(input.value);
			// Besides a missing value, a count too large to be an exact number is
			// marked as well — the Problems view reports it as invalid (see
			// validateProjectRecords in src/project/validation.ts).
			updateFieldError(input, strings.tablesRecordsRequiredError, digits === '' || !Number.isSafeInteger(Number(digits)));
		};
		const commit = () => {
			const entry = project.tables.find((t) => t.path === node.path);
			if (entry) {
				const digits = stripLeadingZeros(digitsOnly(input.value));
				entry.records = digits === '' ? undefined : digits;
			}
		};

		input.addEventListener('focus', () => {
			// Show the bare digits for editing — a separator mid-edit would only
			// confuse the cursor.
			input.value = digitsOnly(input.value);
		});
		input.addEventListener('input', () => {
			const cursor = input.selectionStart;
			const before = input.value;
			const sanitized = digitsOnly(before);
			if (sanitized !== before) {
				const removedBeforeCursor = countNonDigitsBefore(before, cursor === null ? before.length : cursor);
				input.value = sanitized;
				const newPos = Math.max(0, (cursor === null ? sanitized.length : cursor) - removedBeforeCursor);
				input.setSelectionRange(newPos, newPos);
			}
			commit();
			postEditDebounced();
			refreshError();
		});
		input.addEventListener('blur', () => {
			// No commit here: every keystroke has been committed already. Committing
			// the field's text again would rewrite the count of a field that was only
			// entered and left — and on focus that text is reduced to its digits, so
			// a value that is not a plain number ("1..3", left over from when the
			// table still had a foreign key) would silently become 13.
			postEdit();
			refreshError();
			// Back to the formatted display now that editing has finished.
			input.value = formatRecordsDisplay(recordsOf(node.path));
		});

		refreshError();
		return input;
	}

	// "Chains" tab: which chains of linked records a run creates on top of
	// everything else, and how often. A chain itself is a file of its own
	// (.tdchain, see Chain in src/chain/model.ts) with an editor of its own — the
	// tab lists the chains of the workspace, ticks the ones the project wants
	// (`project.chains`) and holds their count. What is wrong with a selected
	// chain is decided by the extension host alone (validateProjectChains in
	// src/project/chains.ts) and arrives worded as `chainProblems`.

	/** The chains the project selects, an empty list where it has none. @returns {ProjectChain[]} */
	function chainsOf() {
		return Array.isArray(project.chains) ? project.chains : [];
	}

	/**
	 * Takes over what the extension host says about the chains (see
	 * buildDerivedState in src/project/editorProvider.ts). A message that
	 * carries none of it (the tree alone, after a refused deselection) leaves
	 * both as they are.
	 * @param {any} message
	 */
	function readChainState(message) {
		if (Array.isArray(message.chainOptions)) {
			chainOptions = message.chainOptions;
		}
		if (Array.isArray(message.chainProblems)) {
			chainProblems = message.chainProblems;
		}
	}

	/**
	 * Writes the problems of the selected chains into the tab as it stands: the
	 * count a problem is about is marked (and carries the message as its
	 * tooltip, like every other field of the editors), and the message itself
	 * is listed under its chain. Nothing is rebuilt for this, so it can run on
	 * every answer of the extension host — also while a count is being typed.
	 * @param {Element | null} [root] The chains tab, while it is not in the document yet.
	 */
	function applyChainProblems(root) {
		const section = root || app.querySelector('.chains-section');
		if (!(section instanceof HTMLElement)) {
			return;
		}
		// The same problems are not written twice: the list arrives after every keystroke.
		const signature = JSON.stringify(chainProblems);
		if (section.dataset.problems === signature) {
			return;
		}
		section.dataset.problems = signature;
		section.querySelectorAll('[data-problem-field]').forEach((control) => {
			updateFieldError(/** @type {HTMLElement} */ (control), '', false);
		});
		section.querySelectorAll('[data-problem-box]').forEach((box) => {
			box.textContent = '';
			/** @type {HTMLElement} */ (box).hidden = true;
		});
		for (const problem of chainProblems) {
			if (String(problem.kind || '').startsWith('chain-records-')) {
				const control = section.querySelector(`[data-problem-field="${problem.chain}"]`);
				if (control instanceof HTMLElement) {
					updateFieldError(control, problem.message, true);
				}
			}
			const box = section.querySelector(`[data-problem-box="${problem.chain}"]`);
			if (box instanceof HTMLElement) {
				const line = el('div', { className: 'chain-problem' });
				line.appendChild(el('i', { className: 'codicon codicon-error' }));
				line.appendChild(el('span', { text: problem.message }));
				box.appendChild(line);
				box.hidden = false;
			}
		}
	}

	/**
	 * Rebuilds the tab after the selection changed and puts the focus back on
	 * the box that was ticked — the rebuild would otherwise leave it nowhere.
	 * @param {string} [focusKey] `data-focus-key` of the control to focus.
	 */
	function renderChains(focusKey) {
		render();
		const target = focusKey ? app.querySelector(`[data-focus-key="${focusKey}"]`) : null;
		if (target instanceof HTMLElement) {
			target.focus();
		}
	}

	/**
	 * The rows of the tab: every chain of the workspace, each with the entry of
	 * the project that selects it (the first of that name), and after them the
	 * entries of the project that select nothing the workspace has — a chain
	 * that was deleted or renamed, an entry without a name, a chain that is
	 * still written into the project, the same chain selected a second time.
	 * @returns {{name:string, option?: ProjectChainOption, index: number}[]} `index`: position of the entry in the project, -1 for a chain it does not select.
	 */
	function chainRows() {
		const selected = chainsOf();
		const used = new Set();
		const rows = chainOptions.map((option) => {
			const index = selected.findIndex(
				(entry, position) => !used.has(position) && !Array.isArray(entry.steps) && (entry.name || '').trim() === option.name,
			);
			if (index >= 0) {
				used.add(index);
			}
			return { name: option.name, option, index };
		});
		selected.forEach((entry, index) => {
			if (!used.has(index)) {
				rows.push({ name: (entry.name || '').trim() || `#${index + 1}`, option: undefined, index });
			}
		});
		return rows;
	}

	function renderChainsTab() {
		const section = el('section', { className: 'tab-panel chains-section' });

		const intro = el('div', { className: 'chains-intro' });
		intro.appendChild(el('h2', { className: 'chains-title', text: strings.chainsTitle }));
		intro.appendChild(el('p', { className: 'hint', text: strings.chainsIntro }));
		section.appendChild(intro);

		const inline = chainsOf().filter((entry) => Array.isArray(entry.steps)).length;
		if (inline > 0) {
			// Chains from before they were files of their own: offered to be moved.
			const notice = el('div', { className: 'chains-notice' });
			notice.appendChild(el('i', { className: 'codicon codicon-info' }));
			notice.appendChild(el('span', { text: strings.chainsInlineNotice }));
			notice.appendChild(
				renderToolbarButton('arrow-right', strings.chainsInlineMoveButton, () => vscode.postMessage({ type: 'moveInlineChains' })),
			);
			section.appendChild(notice);
		}

		const rows = chainRows();
		if (rows.length === 0) {
			const empty = el('div', { className: 'empty-state' });
			empty.appendChild(el('i', { className: 'codicon codicon-link' }));
			empty.appendChild(el('p', { text: strings.chainsEmptyText }));
			section.appendChild(empty);
		} else {
			const list = el('div', { className: 'chain-picker' });
			list.setAttribute('role', 'list');
			rows.forEach((row, position) => list.appendChild(renderChainRow(row, position)));
			section.appendChild(list);
		}

		const newChain = renderToolbarButton('add', strings.chainNewButton, () => vscode.postMessage({ type: 'newChain' }));
		const actions = el('div', { className: 'chains-actions' });
		actions.appendChild(newChain);
		section.appendChild(actions);

		applyChainProblems(section);
		return section;
	}

	/**
	 * One chain as a row: the box that selects it, its name with the tables of
	 * its steps, how often it is created, and the button that opens it.
	 * @param {{name:string, option?: ProjectChainOption, index: number}} row
	 * @param {number} position Position of the row in the list.
	 */
	function renderChainRow(row, position) {
		const entry = row.index >= 0 ? chainsOf()[row.index] : undefined;
		const item = el('div', { className: 'chain-pick' + (entry ? ' chain-pick-selected' : '') });
		item.setAttribute('role', 'listitem');
		const main = el('div', { className: 'chain-pick-main' });

		const checkbox = /** @type {HTMLInputElement} */ (el('input', { className: 'tree-checkbox' }));
		checkbox.type = 'checkbox';
		checkbox.checked = !!entry;
		checkbox.id = `chain-pick-${position}`;
		checkbox.dataset.focusKey = `pick-${position}`;
		checkbox.addEventListener('change', () => {
			if (checkbox.checked) {
				project.chains = [...chainsOf(), { name: row.name, records: '1' }];
				// The extension host adds the tables the chain needs (see
				// withChainTables in src/project/editorProvider.ts).
				vscode.postMessage({ type: 'edit', project, selectChain: row.name });
			} else {
				project.chains = chainsOf().filter((_, index) => index !== row.index);
				// The entries behind it move up: no message at the wrong chain
				// until the extension host has answered the edit.
				chainProblems = chainProblems.flatMap((problem) =>
					problem.chain === row.index ? [] : [problem.chain > row.index ? { ...problem, chain: problem.chain - 1 } : problem],
				);
				postEdit();
			}
			// An entry without a chain file has no row once it is unticked.
			renderChains(`pick-${Math.min(position, chainRows().length - 1)}`);
		});
		main.appendChild(checkbox);

		const text = /** @type {HTMLLabelElement} */ (el('label', { className: 'chain-pick-text' }));
		text.htmlFor = checkbox.id;
		text.appendChild(el('span', { className: 'chain-pick-name', text: row.name }));
		if (row.option) {
			if (row.option.description) {
				text.title = row.option.description;
			}
			const steps = row.option.steps;
			text.appendChild(
				el('span', {
					className: 'chain-pick-steps',
					text: steps.length === 0 ? strings.chainNoStepsText : steps.map((step) => step || '?').join(' → '),
				}),
			);
			text.appendChild(el('span', { className: 'chain-pick-path', text: row.option.path }));
		} else if (entry && Array.isArray(entry.steps)) {
			text.appendChild(el('span', { className: 'chain-pick-steps', text: strings.chainInlineNote }));
		}
		main.appendChild(text);

		if (entry) {
			// How many such chains a run creates — kept as typed, like the record
			// counts of the tables tab: whether it is a number the extension host says.
			const count = el('div', { className: 'chain-pick-count' });
			count.title = strings.chainCountTitle;
			const countInput = /** @type {HTMLInputElement} */ (el('input', { className: 'text-input records-input' }));
			countInput.type = 'text';
			countInput.inputMode = 'numeric';
			countInput.placeholder = strings.chainCountPlaceholder;
			countInput.value = entry.records || '';
			countInput.setAttribute('aria-label', `${row.name}: ${strings.chainCountLabel}`);
			countInput.dataset.focusKey = `count-${position}`;
			countInput.dataset.problemField = String(row.index);
			countInput.addEventListener('input', () => {
				// A plain count loses its leading zeros ("05" -> "5"), as in the file.
				entry.records = stripLeadingZeros(countInput.value.trim());
				postEditDebounced();
			});
			countInput.addEventListener('blur', () => {
				postEdit();
				countInput.value = entry.records || '';
			});
			count.appendChild(countInput);
			count.appendChild(el('span', { className: 'chain-pick-times', text: '×' }));
			main.appendChild(count);
		}

		const option = row.option;
		if (option) {
			const openBtn = /** @type {HTMLButtonElement} */ (el('button', { className: 'icon-button' }));
			openBtn.type = 'button';
			openBtn.title = strings.chainOpenLabel;
			openBtn.setAttribute('aria-label', `${row.name}: ${strings.chainOpenLabel}`);
			openBtn.appendChild(el('i', { className: 'codicon codicon-go-to-file' }));
			openBtn.addEventListener('click', () => vscode.postMessage({ type: 'openChain', path: option.path }));
			main.appendChild(openBtn);
		}
		item.appendChild(main);

		if (entry) {
			// Where the messages of the chain are listed, see applyChainProblems.
			const box = el('div', { className: 'chain-problems' });
			box.dataset.problemBox = String(row.index);
			box.hidden = true;
			item.appendChild(box);
		}
		return item;
	}

	// "ER Diagram" tab: read-only ER diagram of the selected tables (automatic
	// layout and SVG rendering live in media/diagram.js)

	function renderDiagramTab() {
		const section = el('section', { className: 'tab-panel diagram-section' });

		if (!diagram || diagram.tables.length === 0) {
			const empty = el('div', { className: 'empty-state' });
			empty.appendChild(el('i', { className: 'codicon codicon-type-hierarchy-sub' }));
			empty.appendChild(el('p', { text: strings.diagramEmptyText }));
			section.appendChild(empty);
			return section;
		}

		// eslint-disable-next-line no-undef
		section.appendChild(
			window.DatenschmiedeDiagram.renderErDiagram(diagram, {
				strings,
				formatNumber: formatRecordsNumber,
				formatDateTime,
				view: diagramView,
				onOpenTable: (path) => vscode.postMessage({ type: 'openTable', path }),
				// The extension host asks where to and writes the file (see saveDiagram).
				onExport: (svg) => vscode.postMessage({ type: 'exportDiagram', svg }),
			}),
		);
		return section;
	}

	window.addEventListener('message', (event) => {
		const message = event.data;
		switch (message.type) {
			case 'init':
				strings = message.strings;
				pickerTree = Array.isArray(message.pickerTree) ? message.pickerTree : [];
				outputFiles = Array.isArray(message.outputFiles) ? message.outputFiles : [];
				readLastRun(message);
				readChainState(message);
				diagram = message.diagram || null;
				pythonStatus = message.pythonStatus || null;
				treeIcons = message.icons || null;
				columnWidths = message.columnWidths && typeof message.columnWidths === 'object' ? message.columnWidths : {};
				parseError = 'parseError' in message ? message.parseError : null;
				if ('project' in message) {
					project = message.project;
				}
				render();
				break;
			case 'update': {
				parseError = null;
				project = message.project;
				pickerTree = Array.isArray(message.pickerTree) ? message.pickerTree : [];
				outputFiles = Array.isArray(message.outputFiles) ? message.outputFiles : [];
				readLastRun(message);
				readChainState(message);
				diagram = message.diagram || null;
				pythonStatus = message.pythonStatus || null;
				// A chain ticked on the chains tab comes back from the extension
				// host with its tables added: the box that was ticked keeps the focus.
				const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.focusKey : undefined;
				renderChains(focused);
				break;
			}
			case 'parseError':
				parseError = message.message;
				render();
				break;
			case 'pickerTree': {
				// What the extension host derives, without the project itself:
				// after file changes in the workspace, after a run, and as its
				// answer to an edit made in this form. The project is deliberately
				// not part of it — the answer to one keystroke may arrive after the
				// next one, and the form's own model is the newer of the two.
				pickerTree = Array.isArray(message.pickerTree) ? message.pickerTree : [];
				if (Array.isArray(message.outputFiles)) {
					outputFiles = message.outputFiles;
					readLastRun(message);
				}
				if (message.diagram) {
					diagram = message.diagram;
				}
				readChainState(message);
				// Drawn only if the visible tab would look different (see
				// hostViewKey) — the other tabs pick the new state up when they
				// are switched to — and then deferred while an input has focus
				// (see renderSoon): otherwise the field would lose focus and
				// cursor while typing. A re-render that is already waiting keeps
				// waiting even if this state is the drawn one again: a search may
				// have redrawn the tree from what came in between.
				if (!parseError && hostViewKey() !== renderedHostView) {
					deferredRender.renderSoon();
				}
				// The problems of the chains go into the form as it stands: no
				// field is rebuilt for them, so typing goes on undisturbed.
				applyChainProblems();
				break;
			}
		}
	});

	vscode.postMessage({ type: 'ready' });
})();
