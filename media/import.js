// @ts-check
// Review of an import (see src/import/reviewPanel.ts): shows what a source —
// an SQL script, a BigQuery schema export, data files — yields before anything
// is written, and lets the user decide what of it becomes files: which tables
// and columns, under which names, where, and which of the proposed value lists.
//
// The draft lives here as plain data and goes to the extension host after every
// change; the host answers with the plan (target paths, problems, warnings),
// which is all this script shows about files. It never builds a path itself.
//
// Everything that comes from the source — names, types, values of a proposed
// list — is set as text (textContent), never as HTML.
(function () {
	'use strict';

	// @ts-ignore — provided by VS Code inside a webview.
	const vscode = acquireVsCodeApi();
	// @ts-ignore — media/common.js is loaded before this script.
	const { el, debounce, wrapSelectWithChevron } = window.DatenschmiedeCommon;
	const app = /** @type {HTMLElement} */ (document.getElementById('app'));

	/** @typedef {{code: string, detail?: string, table?: number, lookup?: number}} Message */
	/** @typedef {{tables: {path: string, existingPath?: string}[], lookups: {path: string}[], projectPath?: string, problems: Message[], warnings: Message[], fileCount: number, replaceCount: number, tableCount: number, lookupCount: number}} PlanView */

	/** @type {any} Translated texts (see src/import/webviewStrings.ts). */
	let strings = null;
	/** @type {any} The draft (see ImportDraft in src/import/model.ts). */
	let draft = null;
	/** @type {any} ImportOptions. */
	let options = null;
	/** @type {PlanView | null} */
	let plan = null;
	/** @type {{columnTypes: string[], sqlDialects: string[], fileTypes: string[], sourceDetail: string}} */
	let meta = { columnTypes: [], sqlDialects: [], fileTypes: [], sourceDetail: '' };

	/** Functions that bring one part of the page up to date with the plan and the draft; filled while rendering. */
	/** @type {(() => void)[]} */
	let refreshers = [];

	/** Fills the `{n}` placeholders of a text. @param {string} template @param {...(string | number)} values */
	function fill(template, ...values) {
		return String(template || '').replace(/\{(\d+)\}/g, (_match, index) => String(values[Number(index)] ?? ''));
	}

	/** @param {{code: string, detail?: string}} note */
	function noteText(note) {
		const template = strings.notes[note.code];
		return template ? fill(template, note.detail || '') : note.detail || note.code;
	}

	/** @param {Message} message */
	function messageText(message) {
		const template = strings.messages[message.code];
		return template ? fill(template, message.detail || '') : message.detail || message.code;
	}

	const sendUpdate = debounce(() => vscode.postMessage({ type: 'update', draft, options }), 200);

	/** After every change: tell the host, and redraw what depends on the draft alone. */
	function changed() {
		sendUpdate();
		refresh();
	}

	function refresh() {
		for (const run of refreshers) {
			run();
		}
	}

	/**
	 * Logical name of a draft table, as foreign keys name it — the same rule as
	 * logicalTableName in src/table/model.ts.
	 * @param {any} table
	 */
	function labelOf(table) {
		const schema = String(table.schema || '').trim();
		const name = String(table.name || '').trim();
		return schema && name ? `${schema}.${name}` : name;
	}

	/**
	 * Whether a table hangs on a foreign key to another table — then its
	 * records are counted per parent (the same rule as drivingForeignKey in
	 * src/import/model.ts).
	 * @param {any} table
	 */
	function hangsOnParent(table) {
		const own = labelOf(table);
		return table.columns.some(
			(/** @type {any} */ column) =>
				column.include && String(column.name).trim() !== '' && column.fk && column.fk.enabled && String(column.fk.table).trim() !== '' && String(column.fk.table).trim() !== own,
		);
	}

	/** @param {any} column */
	function lookupOf(column) {
		return column.lookupId ? draft.lookups.find((/** @type {any} */ lookup) => lookup.id === column.lookupId) : undefined;
	}

	/**
	 * What will fill a column, in a few words.
	 * @param {any} column
	 */
	function generatorText(column) {
		if (column.fk && column.fk.enabled) {
			return strings.generatorForeignKey;
		}
		const lookup = lookupOf(column);
		if (lookup && lookup.include) {
			return fill(strings.generatorLookup, lookup.name);
		}
		const generator = column.generator;
		if (!generator || generator.id === 'default') {
			return strings.generatorDefault;
		}
		const values = Object.keys(generator.params || {}).map((key) => `${key} ${generator.params[key]}`);
		return values.length > 0 ? `${generator.id}: ${values.join(', ')}` : generator.id;
	}

	/**
	 * A checkbox with an accessible name.
	 * @param {boolean} checked @param {string} label @param {(checked: boolean) => void} onChange
	 */
	function checkbox(checked, label, onChange) {
		const input = /** @type {HTMLInputElement} */ (document.createElement('input'));
		input.type = 'checkbox';
		input.checked = checked;
		input.title = label;
		input.setAttribute('aria-label', label);
		input.addEventListener('change', () => onChange(input.checked));
		return input;
	}

	/**
	 * A text input bound to a value.
	 * @param {string} value @param {string} placeholder @param {string} label @param {(value: string) => void} onInput @param {string} [className]
	 */
	function textInput(value, placeholder, label, onInput, className) {
		const input = /** @type {HTMLInputElement} */ (document.createElement('input'));
		input.type = 'text';
		input.className = className || 'text-input';
		input.value = value;
		input.placeholder = placeholder;
		input.spellcheck = false;
		input.setAttribute('aria-label', label);
		input.addEventListener('input', () => onInput(input.value));
		return input;
	}

	/**
	 * A select over fixed values with translated labels.
	 * @param {string[]} values @param {Record<string, string> | null} labels @param {string} value @param {string} label @param {(value: string) => void} onChange @param {string} [className]
	 */
	function select(values, labels, value, label, onChange, className) {
		const input = /** @type {HTMLSelectElement} */ (document.createElement('select'));
		input.className = className || 'text-input';
		input.setAttribute('aria-label', label);
		for (const item of values.includes(value) ? values : [value, ...values]) {
			const option = document.createElement('option');
			option.value = item;
			option.textContent = (labels && labels[item]) || item;
			input.appendChild(option);
		}
		input.value = value;
		input.addEventListener('change', () => onChange(input.value));
		return input;
	}

	/**
	 * A list of messages; hidden while there are none.
	 * @param {string} kind 'problem' | 'warning' | 'note'
	 * @param {() => string[]} texts
	 */
	function messageList(kind, texts) {
		const list = el('ul', { className: `import-messages import-messages-${kind}` });
		refreshers.push(() => {
			const lines = texts();
			list.textContent = '';
			list.hidden = lines.length === 0;
			for (const line of lines) {
				const item = el('li');
				item.appendChild(el('i', { className: `codicon codicon-${kind === 'problem' ? 'error' : kind === 'warning' ? 'warning' : 'info'}` }));
				item.appendChild(el('span', { text: line }));
				list.appendChild(item);
			}
		});
		return list;
	}

	/** @param {Message[]} messages @param {'table' | 'lookup'} key @param {number} index */
	function messagesFor(messages, key, index) {
		return messages.filter((message) => message[key] === index).map(messageText);
	}

	// --- Header ---

	function renderHeader() {
		const header = el('header', { className: 'import-header' });
		header.appendChild(el('h1', { text: strings.title }));
		header.appendChild(el('p', { className: 'hint', text: fill(strings.sourceLine, strings.sources[draft.source] || draft.source, meta.sourceDetail) }));
		if (draft.warnings.length > 0) {
			const card = el('section', { className: 'card' });
			card.appendChild(el('h2', { className: 'card-title', text: strings.sourceNotesTitle }));
			const list = el('ul', { className: 'import-messages import-messages-warning' });
			for (const warning of draft.warnings) {
				const item = el('li');
				item.appendChild(el('i', { className: 'codicon codicon-warning' }));
				item.appendChild(el('span', { text: messageText(warning) }));
				list.appendChild(item);
			}
			card.appendChild(list);
			header.appendChild(card);
		}
		return header;
	}

	// --- Target ---

	/** @param {string} labelText @param {HTMLElement} control @param {string} [hint] */
	function field(labelText, control, hint) {
		const wrap = el('div', { className: 'field' });
		wrap.appendChild(el('label', { text: labelText }));
		wrap.appendChild(control);
		if (hint) {
			wrap.appendChild(el('p', { className: 'hint', text: hint }));
		}
		return wrap;
	}

	/** @param {HTMLInputElement} input @param {string} labelText */
	function checkboxField(input, labelText) {
		const label = el('label', { className: 'checkbox-field' });
		label.appendChild(input);
		label.appendChild(el('span', { text: labelText }));
		return label;
	}

	function renderTarget() {
		const card = el('section', { className: 'card' });
		card.appendChild(el('h2', { className: 'card-title', text: strings.targetTitle }));
		const grid = el('div', { className: 'import-target' });

		const folderRow = el('div', { className: 'import-folder' });
		const folder = textInput(options.baseFolder, strings.baseFolderPlaceholder, strings.baseFolderLabel, (value) => {
			options.baseFolder = value;
			changed();
		});
		folder.dataset.role = 'base-folder';
		folderRow.appendChild(folder);
		const browse = el('button', { className: 'toolbar-btn', text: strings.browse });
		browse.type = 'button';
		browse.addEventListener('click', () => vscode.postMessage({ type: 'browseFolder' }));
		folderRow.appendChild(browse);
		grid.appendChild(field(strings.baseFolderLabel, folderRow));

		grid.appendChild(
			checkboxField(
				checkbox(options.schemaFolders, strings.schemaFolders, (checked) => {
					options.schemaFolders = checked;
					changed();
				}),
				strings.schemaFolders,
			),
		);

		const typeRow = el('div', { className: 'field-pair' });
		typeRow.appendChild(
			field(
				strings.fileTypeLabel,
				wrapSelectWithChevron(
					select(meta.fileTypes, strings.fileTypes, options.fileType, strings.fileTypeLabel, (value) => {
						options.fileType = value;
						changed();
					}),
				),
			),
		);
		const dialect = field(
			strings.sqlDialectLabel,
			wrapSelectWithChevron(
				select(meta.sqlDialects, strings.sqlDialects, options.sqlDialect, strings.sqlDialectLabel, (value) => {
					options.sqlDialect = value;
					changed();
				}),
			),
		);
		refreshers.push(() => {
			dialect.hidden = options.fileType !== 'sql';
		});
		typeRow.appendChild(dialect);
		grid.appendChild(typeRow);

		// Only a source that says "nullable" without saying how often has use for this.
		const knowsNullable = draft.tables.some((/** @type {any} */ table) => table.columns.some((/** @type {any} */ column) => column.nullable === true && !column.nullPercent));
		if (knowsNullable && draft.source !== 'profile') {
			const nullable = textInput(options.nullablePercent, '0', strings.nullableLabel, (value) => {
				options.nullablePercent = value;
				changed();
			});
			nullable.classList.add('import-narrow');
			nullable.inputMode = 'decimal';
			grid.appendChild(field(strings.nullableLabel, nullable, strings.nullableHint));
		}

		const projectRow = el('div', { className: 'field-pair' });
		projectRow.appendChild(
			checkboxField(
				checkbox(options.createProject, strings.createProject, (checked) => {
					options.createProject = checked;
					changed();
				}),
				strings.createProject,
			),
		);
		const projectName = field(
			strings.projectNameLabel,
			textInput(options.projectName, strings.projectNamePlaceholder, strings.projectNameLabel, (value) => {
				options.projectName = value;
				changed();
			}),
		);
		refreshers.push(() => {
			projectName.hidden = !options.createProject;
		});
		projectRow.appendChild(projectName);
		grid.appendChild(projectRow);

		card.appendChild(grid);
		return card;
	}

	// --- Tables ---

	/**
	 * The column grid of one table; built when the table is opened for the first time.
	 * @param {any} table
	 */
	function renderColumns(table) {
		const wrap = el('div', { className: 'columns-table-wrap' });
		const grid = el('table', { className: 'columns-table import-columns' });
		const head = el('tr');
		/** @type {[string, string][]} */
		const headers = [
			['', strings.includeColumn],
			[strings.colName, ''],
			[strings.colType, ''],
			[strings.colSourceType, ''],
			[strings.colPk, strings.colPkTitle],
			[strings.colFk, strings.colFkTitle],
			[strings.colUnique, strings.colUniqueTitle],
			[strings.colNull, strings.colNullTitle],
			[strings.colGenerator, ''],
			[strings.colNotes, ''],
		];
		for (const [text, title] of headers) {
			const cell = el('th', { text });
			if (title) {
				cell.title = title;
			}
			head.appendChild(cell);
		}
		const thead = el('thead');
		thead.appendChild(head);
		grid.appendChild(thead);

		const body = el('tbody');
		table.columns.forEach((/** @type {any} */ column) => {
			const row = el('tr');
			/** @param {HTMLElement | string} content @param {string} [className] */
			const cell = (content, className) => {
				const td = el('td', className ? { className } : undefined);
				if (typeof content === 'string') {
					td.textContent = content;
				} else {
					td.appendChild(content);
				}
				row.appendChild(td);
				return td;
			};

			cell(
				checkbox(column.include, strings.includeColumn, (checked) => {
					column.include = checked;
					changed();
				}),
				'import-check',
			);
			cell(
				textInput(
					column.name,
					'',
					strings.colName,
					(value) => {
						column.name = value;
						changed();
					},
					'text-input cell-input',
				),
			);
			cell(
				wrapSelectWithChevron(
					select(
						meta.columnTypes,
						null,
						column.type,
						strings.colType,
						(value) => {
							column.type = value;
							changed();
						},
						'text-input cell-input',
					),
				),
			);
			const source = cell(column.sourceType || '', 'import-muted');
			if (column.nullable !== undefined) {
				source.title = column.nullable ? strings.nullableYes : strings.nullableNo;
			}
			cell(
				checkbox(column.pk, strings.colPkTitle, (checked) => {
					column.pk = checked;
					changed();
				}),
				'import-check',
			);
			// A foreign key can be switched off here; where it leads is the source's business.
			const fkCell = el('div', { className: 'import-fk' });
			if (column.fk) {
				fkCell.appendChild(
					checkbox(column.fk.enabled, strings.colFkTitle, (checked) => {
						column.fk.enabled = checked;
						changed();
					}),
				);
				fkCell.appendChild(el('span', { text: `→ ${column.fk.table}${column.fk.column ? `.${column.fk.column}` : ''}` }));
			}
			cell(fkCell);
			cell(
				checkbox(column.unique, strings.colUniqueTitle, (checked) => {
					column.unique = checked;
					changed();
				}),
				'import-check',
			);
			const empty = textInput(
				column.nullPercent,
				'',
				strings.colNullTitle,
				(value) => {
					column.nullPercent = value;
					changed();
				},
				'text-input cell-input',
			);
			empty.inputMode = 'decimal';
			cell(empty, 'col-null');
			const generator = cell('', 'import-muted');
			const notes = el('td', { className: 'import-notes' });
			for (const note of [...(column.sourceName ? [{ code: 'renamed', detail: column.sourceName }] : []), ...column.notes]) {
				notes.appendChild(el('div', { text: noteText(note) }));
			}
			row.appendChild(notes);

			refreshers.push(() => {
				row.classList.toggle('import-off', !column.include);
				generator.textContent = generatorText(column);
			});
			body.appendChild(row);
		});
		grid.appendChild(body);
		wrap.appendChild(grid);
		return wrap;
	}

	/** @param {any} table @param {number} index */
	function renderTable(table, index) {
		const block = el('div', { className: 'import-table' });
		const row = el('div', { className: 'import-table-row' });

		row.appendChild(
			checkbox(table.include, strings.includeTable, (checked) => {
				table.include = checked;
				changed();
			}),
		);
		const name = el('div', { className: 'import-table-name' });
		const schema = textInput(table.schema, strings.schemaPlaceholder, strings.schemaPlaceholder, (value) => {
			table.schema = value;
			changed();
		});
		schema.classList.add('import-schema');
		name.appendChild(schema);
		name.appendChild(el('span', { text: '.' }));
		name.appendChild(
			textInput(table.name, strings.namePlaceholder, strings.namePlaceholder, (value) => {
				table.name = value;
				changed();
			}),
		);
		row.appendChild(name);

		// Records: one field for the two values a table can have (see DraftTable.records).
		const records = el('label', { className: 'import-records' });
		const recordsLabel = el('span');
		const recordsInput = /** @type {HTMLInputElement} */ (document.createElement('input'));
		recordsInput.type = 'text';
		recordsInput.className = 'text-input';
		recordsInput.spellcheck = false;
		recordsInput.addEventListener('input', () => {
			if (hangsOnParent(table)) {
				table.recordsPerParent = recordsInput.value;
			} else {
				table.records = recordsInput.value;
			}
			changed();
		});
		records.appendChild(recordsLabel);
		records.appendChild(recordsInput);
		row.appendChild(records);

		const toggle = el('button', { className: 'toolbar-btn import-toggle' });
		toggle.type = 'button';
		const chevron = el('i', { className: 'codicon codicon-chevron-right' });
		toggle.appendChild(chevron);
		toggle.appendChild(el('span', { text: fill(strings.columnsToggle, table.columns.length) }));
		toggle.setAttribute('aria-expanded', 'false');
		row.appendChild(toggle);
		block.appendChild(row);

		const status = el('div', { className: 'import-table-status' });
		const target = el('span', { className: 'import-target-path' });
		status.appendChild(target);
		if (table.sourceName && table.sourceName !== labelOf(table)) {
			status.appendChild(el('span', { className: 'import-muted', text: fill(strings.fromSource, table.sourceName) }));
		}
		const overwrite = checkbox(table.overwrite, '', (checked) => {
			table.overwrite = checked;
			changed();
		});
		const overwriteText = el('span');
		const overwriteField = el('label', { className: 'checkbox-field' });
		overwriteField.appendChild(overwrite);
		overwriteField.appendChild(overwriteText);
		status.appendChild(overwriteField);
		block.appendChild(status);

		if (table.notes.length > 0) {
			const notes = el('ul', { className: 'import-messages import-messages-note' });
			for (const note of table.notes) {
				const item = el('li');
				item.appendChild(el('i', { className: 'codicon codicon-info' }));
				item.appendChild(el('span', { text: noteText(note) }));
				notes.appendChild(item);
			}
			block.appendChild(notes);
		}
		block.appendChild(messageList('problem', () => (plan ? messagesFor(plan.problems, 'table', index) : [])));
		block.appendChild(messageList('warning', () => (plan ? messagesFor(plan.warnings, 'table', index) : [])));

		/** @type {HTMLElement | null} */
		let columns = null;
		toggle.addEventListener('click', () => {
			const open = toggle.getAttribute('aria-expanded') !== 'true';
			toggle.setAttribute('aria-expanded', String(open));
			chevron.className = `codicon codicon-chevron-${open ? 'down' : 'right'}`;
			if (open && !columns) {
				columns = renderColumns(table);
				block.appendChild(columns);
				refresh();
			}
			if (columns) {
				columns.hidden = !open;
			}
		});

		refreshers.push(() => {
			block.classList.toggle('import-off', !table.include);
			const child = hangsOnParent(table);
			records.hidden = !options.createProject;
			recordsLabel.textContent = child ? strings.recordsPerParentLabel : strings.recordsLabel;
			const value = child ? table.recordsPerParent : table.records;
			if (recordsInput.value !== value && document.activeElement !== recordsInput) {
				recordsInput.value = value;
			}
			recordsInput.placeholder = child ? '1..3' : '100';
			const planned = plan ? plan.tables[index] : undefined;
			const existing = planned && planned.existingPath;
			if (!table.include) {
				target.textContent = strings.notImported;
			} else if (planned && planned.path) {
				target.textContent = fill(existing ? strings.targetReplace : strings.targetNew, planned.path);
			} else {
				target.textContent = '';
			}
			overwriteField.hidden = !existing || !table.include;
			overwriteText.textContent = existing ? fill(strings.overwriteLabel, existing) : '';
			const label = existing ? fill(strings.overwriteLabel, existing) : '';
			overwrite.title = label;
			overwrite.setAttribute('aria-label', label);
		});
		return block;
	}

	function renderTables() {
		const card = el('section', { className: 'card' });
		const head = el('div', { className: 'import-card-head' });
		const title = el('h2', { className: 'card-title' });
		head.appendChild(title);
		/** @param {string} text @param {boolean} include */
		const bulk = (text, include) => {
			const button = el('button', { className: 'toolbar-btn', text });
			button.type = 'button';
			button.addEventListener('click', () => {
				for (const table of draft.tables) {
					table.include = include;
				}
				// The boxes themselves have to follow: they are not redrawn from the draft.
				for (const box of card.querySelectorAll('.import-table-row > input[type="checkbox"]')) {
					/** @type {HTMLInputElement} */ (box).checked = include;
				}
				changed();
			});
			return button;
		};
		head.appendChild(bulk(strings.selectAll, true));
		head.appendChild(bulk(strings.selectNone, false));
		card.appendChild(head);
		refreshers.push(() => {
			title.textContent = fill(strings.tablesTitle, draft.tables.filter((/** @type {any} */ table) => table.include).length, draft.tables.length);
		});
		draft.tables.forEach((/** @type {any} */ table, /** @type {number} */ index) => card.appendChild(renderTable(table, index)));
		return card;
	}

	// --- Proposed lists ---

	/** @param {any} lookup @param {number} index */
	function renderList(lookup, index) {
		const owner = draft.tables[lookup.table];
		const block = el('div', { className: 'import-table' });
		const row = el('div', { className: 'import-table-row' });
		row.appendChild(
			checkbox(lookup.include, strings.includeList, (checked) => {
				lookup.include = checked;
				changed();
			}),
		);
		const name = el('div', { className: 'import-table-name' });
		name.appendChild(
			textInput(lookup.name, strings.listNameLabel, strings.listNameLabel, (value) => {
				lookup.name = value;
				changed();
			}),
		);
		row.appendChild(name);
		row.appendChild(el('span', { className: 'import-muted', text: fill(strings.listFor, owner ? labelOf(owner) : '', lookup.column) }));
		const badge = el('span', { className: 'import-badge', text: fill(strings.listContainsValues, owner ? owner.sourceName : '') });
		row.appendChild(badge);

		const toggle = el('button', { className: 'toolbar-btn import-toggle' });
		toggle.type = 'button';
		const chevron = el('i', { className: 'codicon codicon-chevron-right' });
		toggle.appendChild(chevron);
		toggle.appendChild(el('span', { text: fill(strings.listValuesToggle, lookup.rows.length) }));
		toggle.setAttribute('aria-expanded', 'false');
		row.appendChild(toggle);
		block.appendChild(row);
		block.appendChild(messageList('problem', () => (plan ? messagesFor(plan.problems, 'lookup', index) : [])));

		const values = el('div', { className: 'columns-table-wrap' });
		values.hidden = true;
		const grid = el('table', { className: 'columns-table import-values' });
		const head = el('tr');
		head.appendChild(el('th'));
		head.appendChild(el('th', { text: strings.listValueHeader }));
		head.appendChild(el('th', { text: strings.listCountHeader }));
		const thead = el('thead');
		thead.appendChild(head);
		grid.appendChild(thead);
		const body = el('tbody');
		for (const item of lookup.rows) {
			const line = el('tr');
			const box = el('td', { className: 'import-check' });
			box.appendChild(
				checkbox(item.include, item.value, (checked) => {
					item.include = checked;
					line.classList.toggle('import-off', !checked);
					changed();
				}),
			);
			line.appendChild(box);
			line.appendChild(el('td', { text: item.value }));
			line.appendChild(el('td', { className: 'col-num-value', text: String(item.count) }));
			body.appendChild(line);
		}
		grid.appendChild(body);
		values.appendChild(grid);
		if (lookup.otherCount > 0) {
			values.appendChild(el('p', { className: 'hint', text: fill(strings.listOther, lookup.otherCount) }));
		}
		block.appendChild(values);
		toggle.addEventListener('click', () => {
			const open = toggle.getAttribute('aria-expanded') !== 'true';
			toggle.setAttribute('aria-expanded', String(open));
			chevron.className = `codicon codicon-chevron-${open ? 'down' : 'right'}`;
			values.hidden = !open;
		});
		refreshers.push(() => {
			block.classList.toggle('import-off', !lookup.include);
		});
		return block;
	}

	function renderLists() {
		const card = el('section', { className: 'card' });
		const head = el('div', { className: 'import-card-head' });
		head.appendChild(el('h2', { className: 'card-title', text: strings.listsTitle }));
		const all = el('button', { className: 'toolbar-btn', text: strings.acceptAllLists });
		all.type = 'button';
		all.addEventListener('click', () => {
			for (const lookup of draft.lookups) {
				lookup.include = true;
			}
			for (const box of card.querySelectorAll('.import-table-row > input[type="checkbox"]')) {
				/** @type {HTMLInputElement} */ (box).checked = true;
			}
			changed();
		});
		head.appendChild(all);
		card.appendChild(head);
		card.appendChild(el('p', { className: 'hint', text: strings.listsHint }));
		draft.lookups.forEach((/** @type {any} */ lookup, /** @type {number} */ index) => card.appendChild(renderList(lookup, index)));
		return card;
	}

	// --- Footer ---

	function renderFooter() {
		const footer = el('footer', { className: 'import-footer' });
		const texts = el('div', { className: 'import-footer-texts' });
		// What belongs to a table or a list is shown there; here only the count leads to it.
		const problems = messageList('problem', () => (plan ? plan.problems.filter((message) => message.table === undefined && message.lookup === undefined).map(messageText) : []));
		texts.appendChild(problems);
		const summary = el('p', { className: 'import-summary' });
		texts.appendChild(summary);
		footer.appendChild(texts);

		const buttons = el('div', { className: 'import-footer-buttons' });
		const cancel = el('button', { className: 'toolbar-btn', text: strings.cancelButton });
		cancel.type = 'button';
		cancel.addEventListener('click', () => vscode.postMessage({ type: 'cancel' }));
		const run = /** @type {HTMLButtonElement} */ (el('button', { className: 'button-primary', text: strings.importButton }));
		run.type = 'button';
		run.addEventListener('click', () => {
			run.disabled = true;
			vscode.postMessage({ type: 'import', draft, options });
		});
		buttons.appendChild(cancel);
		buttons.appendChild(run);
		footer.appendChild(buttons);

		refreshers.push(() => {
			if (!plan) {
				run.disabled = true;
				summary.textContent = '';
				return;
			}
			const blocked = plan.problems.length > 0;
			run.disabled = blocked;
			if (blocked) {
				const elsewhere = plan.problems.filter((message) => message.table !== undefined || message.lookup !== undefined).length;
				summary.textContent = elsewhere > 0 ? `${strings.problemsTitle} (${elsewhere})` : '';
				return;
			}
			const parts = [fill(strings.summaryTables, plan.tableCount)];
			if (plan.lookupCount > 0) {
				parts.push(fill(strings.summaryLists, plan.lookupCount));
			}
			if (plan.projectPath) {
				parts.push(fill(strings.summaryProject, plan.projectPath));
			}
			if (plan.replaceCount > 0) {
				parts.push(fill(strings.summaryReplaces, plan.replaceCount));
			}
			summary.textContent = `${strings.summary} ${parts.join(' · ')}`;
		});
		return footer;
	}

	function render() {
		refreshers = [];
		app.textContent = '';
		app.classList.add('import-app');
		const content = el('div', { className: 'tab-content import-content' });
		content.appendChild(renderHeader());
		content.appendChild(renderTarget());
		content.appendChild(renderTables());
		if (draft.lookups.length > 0) {
			content.appendChild(renderLists());
		}
		app.appendChild(content);
		app.appendChild(renderFooter());
		refresh();
	}

	window.addEventListener('message', (event) => {
		const message = event.data;
		switch (message.type) {
			case 'init':
				strings = message.strings;
				draft = message.draft;
				options = message.options;
				plan = message.plan || null;
				meta = message.meta;
				render();
				break;
			case 'plan':
				plan = message.plan || null;
				refresh();
				break;
			case 'baseFolder': {
				options.baseFolder = message.baseFolder;
				const input = /** @type {HTMLInputElement | null} */ (app.querySelector('[data-role="base-folder"]'));
				if (input) {
					input.value = message.baseFolder;
				}
				changed();
				break;
			}
			case 'importFailed':
				// The button was disabled on its click; the plan decides again whether it may be pressed.
				refresh();
				break;
		}
	});

	vscode.postMessage({ type: 'ready' });
})();
