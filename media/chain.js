// @ts-check
// Webview script for the chain editor (.tdchain). The counterpart to
// project.js for a chain of linked records: the "Chain" tab is the form (name,
// description, the steps with what joins them and what their records have to
// meet), the "Diagram" tab shows the same chain as a small ER diagram, one box
// per step (drawn by diagram.js). It shares the stateless building blocks with
// the other editors via common.js (loaded before this script, see getHtml in
// chain/editorProvider.ts).
//
// What is wrong with the chain is decided by the extension host alone
// (validateChain in src/chain/validation.ts) and arrives worded as `problems`
// — this script holds no copy of those rules, it shows each message where it
// belongs.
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
		debounce,
		renderTabButton: renderTabButtonCommon,
		renderToolbarButton,
		renderTextField,
		renderLabeledMarkdownField,
		renderErrorState,
		createDeferredRenderer,
		updateFieldError,
		wrapSelectWithChevron,
		populateSelectOptions,
	} = window.DatenschmiedeCommon;

	/** @typedef {{column:string,operator:string,value:string}} ChainCondition */
	/** @typedef {{table:string,link?:{table:string,column:string},conditions:ChainCondition[]}} ChainStep */
	/** @typedef {{name:string,description:string,steps:ChainStep[]}} Chain */
	/** @typedef {import('../src/chain/view').ChainTableOption} ChainTableOption */
	/** @typedef {import('../src/chain/view').ChainProblem} ChainProblem */
	/** @typedef {import('../src/chain/diagram').ChainDiagram} ChainDiagram */
	/** @typedef {import('../src/chain/webviewStrings').ChainWebviewStrings} ChainWebviewStrings */

	/** @type {ChainWebviewStrings | null} the strings arrive once via the 'init' message from the extension host */
	let strings = null;
	/** @type {Chain} */
	let chain = { name: '', description: '', steps: [] };
	/** Name of the file without its extension — what the chain is called while it has no name of its own. */
	let fileName = '';
	/** @type {string | null} */
	let parseError = null;
	/** @type {'chain' | 'diagram'} */
	let activeTab = 'chain';
	/**
	 * The tables a step can name — every table of the workspace — with their
	 * columns and foreign keys (see buildChainTableOptions in src/chain/view.ts),
	 * supplied by the extension host.
	 * @type {ChainTableOption[]}
	 */
	let tables = [];
	/**
	 * What is wrong with the chain as the extension host last read it, each
	 * problem placed (step, condition) and worded (see buildChainProblems in
	 * src/chain/view.ts).
	 * @type {ChainProblem[]}
	 */
	let problems = [];
	/** @type {ChainDiagram | null} The chain as a diagram (see src/chain/diagram.ts), supplied by the extension host. */
	let diagram = null;
	/**
	 * Where the view onto the diagram stands (see diagramView in project.js):
	 * kept here and changed in place by media/diagram.js, so that the view does
	 * not jump back when the tab is rebuilt.
	 */
	const diagramView = { scale: 1, tx: 0, ty: 0, fitted: true, allColumns: false };

	/** The comparisons a condition can make — FK_CONDITION_OPERATORS in src/table/model.ts. */
	const CONDITION_OPERATORS = ['=', '!=', '<', '<=', '>', '>=', 'in'];

	const numberFormat = new Intl.NumberFormat(document.documentElement.lang === 'de' ? 'de-DE' : 'en-US');

	const app = document.getElementById('app');

	/**
	 * Sends the chain to the extension host, which writes it into the document.
	 * @param {boolean} [typing] The change is a pause in typing, not a finished
	 *   input: the extension host waits for the field to be left before it takes
	 *   a changed name for a rename.
	 */
	function postEdit(typing) {
		vscode.postMessage({ type: 'edit', chain, typing: typing === true });
	}

	const postEditDebounced = debounce(() => postEdit(true), 250);
	/** A finished input (a select changed, a field left, something added or removed). */
	const commit = () => postEdit(false);

	/** What the visible tab showed of the extension host's state when it was last rendered (see hostViewKey). */
	let renderedHostView = '';

	/**
	 * What the visible tab shows of the state the extension host supplies, as
	 * one comparable string (see hostViewKey in project.js). The problems are
	 * not part of it: they are written into the form as it stands (see
	 * applyProblems), so that an answer to a keystroke does not rebuild the
	 * field being typed in.
	 */
	function hostViewKey() {
		return activeTab === 'diagram' ? JSON.stringify(diagram) : JSON.stringify(tables);
	}

	const deferredRender = createDeferredRenderer(() => render());

	function render() {
		const restoreScroll = keepTabScroll(app, activeTab);
		app.innerHTML = '';
		deferredRender.clearPending();
		renderedHostView = hostViewKey();
		if (!strings) {
			return;
		}
		const content = el('div', { className: 'tab-content' });
		if (parseError) {
			content.appendChild(renderErrorState(strings, parseError));
			app.appendChild(content);
			return;
		}
		app.appendChild(renderTabs());
		content.appendChild(activeTab === 'chain' ? renderChainTab() : renderDiagramTab());
		app.appendChild(content);
		restoreScroll(content);
	}

	function renderTabs() {
		const bar = el('div', { className: 'tabbar' });
		bar.setAttribute('role', 'tablist');
		bar.appendChild(renderTabButton('chain', `${strings.tabChain} (${stepsOf().length})`));
		bar.appendChild(renderTabButton('diagram', strings.tabDiagram));
		return bar;
	}

	/** @param {'chain'|'diagram'} tab @param {string} label */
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

	/** The steps of the chain — the list itself, so that it can be changed in place. @returns {ChainStep[]} */
	function stepsOf() {
		if (!Array.isArray(chain.steps)) {
			chain.steps = [];
		}
		return chain.steps;
	}

	/** The conditions of a step — the list itself, so that it can be changed in place. @param {ChainStep} step */
	function conditionsOf(step) {
		if (!Array.isArray(step.conditions)) {
			step.conditions = [];
		}
		return step.conditions;
	}

	/** A table of the workspace by its logical name. @param {string} label @returns {ChainTableOption | undefined} */
	function tableOf(label) {
		return tables.find((table) => table.label === label);
	}

	/**
	 * Takes over what the extension host derives from the chain and the
	 * workspace (see buildDerivedState in src/chain/editorProvider.ts).
	 * @param {any} message
	 */
	function readDerived(message) {
		if (Array.isArray(message.tables)) {
			tables = message.tables;
		}
		if (Array.isArray(message.problems)) {
			problems = message.problems;
		}
		if (message.diagram) {
			diagram = message.diagram;
		}
		if (typeof message.fileName === 'string') {
			fileName = message.fileName;
		}
	}

	/**
	 * The foreign keys that can join a step's table to the table of the step
	 * before — the counterpart to chainLinkOptions in src/chain/validation.ts:
	 * every foreign key column of either table that points at the other one,
	 * those of the step's own table first.
	 * @param {string} tableLabel
	 * @param {string} previousLabel
	 * @returns {{table:string,column:string,target:string}[]}
	 */
	function linkOptions(tableLabel, previousLabel) {
		if (!tableLabel || !previousLabel || tableLabel === previousLabel) {
			return [];
		}
		const between = (/** @type {string} */ from, /** @type {string} */ to) => {
			const table = tableOf(from);
			return (table ? table.foreignKeys : [])
				.filter((foreignKey) => foreignKey.table === to)
				.map((foreignKey) => ({ table: from, column: foreignKey.column, target: to }));
		};
		return [...between(tableLabel, previousLabel), ...between(previousLabel, tableLabel)];
	}

	/**
	 * Makes the link of one step fit the tables it now stands between — after
	 * the table of the step or of the step before changed, or a step was
	 * removed. The first step has nothing before it and loses its link; a link
	 * that no longer joins the two tables is cleared; and where exactly one
	 * foreign key can join them, that one is taken.
	 * @param {number} index
	 */
	function settleLink(index) {
		const steps = stepsOf();
		const step = steps[index];
		if (!step) {
			return;
		}
		if (index === 0) {
			delete step.link;
			return;
		}
		const options = linkOptions((step.table || '').trim(), (steps[index - 1].table || '').trim());
		const link = step.link;
		if (link && !options.some((option) => option.table === link.table && option.column === link.column)) {
			delete step.link;
		}
		if (!step.link && options.length === 1) {
			step.link = { table: options[0].table, column: options[0].column };
		}
	}

	/**
	 * Which field a problem is about, going by its kind (see ChainIssueKind in
	 * src/chain/validation.ts) — '' for one of the chain or the step as a whole.
	 * @param {string} kind
	 */
	function problemField(kind) {
		if (kind.startsWith('chain-table-')) {
			return 'table';
		}
		if (kind.startsWith('chain-link-')) {
			return 'link';
		}
		if (kind.startsWith('chain-condition-column-')) {
			return 'column';
		}
		if (kind === 'chain-condition-operator-invalid') {
			return 'operator';
		}
		return kind === 'chain-condition-value-missing' ? 'value' : '';
	}

	/**
	 * The place of a problem as one text: of the chain, a step of it, a
	 * condition of that — and, for a field, which one.
	 * @param {number} [step]
	 * @param {number} [condition]
	 * @param {string} [field]
	 */
	function problemKey(step, condition, field) {
		return [step === undefined ? '' : step, condition === undefined ? '' : condition, field || ''].join('|');
	}

	/**
	 * Writes the problems of the chain into the form as it stands: the field a
	 * problem is about is marked (and carries the message as its tooltip, like
	 * every other field of the editors), and the message itself is listed under
	 * the step it belongs to. Nothing is rebuilt for this, so it can run on
	 * every answer of the extension host — also while a field of the form has
	 * the focus.
	 * @param {Element | null} [root] The chain tab, while it is not in the document yet.
	 */
	function applyProblems(root) {
		const section = root || app.querySelector('.chains-section');
		if (!(section instanceof HTMLElement)) {
			return;
		}
		// The same problems are not written twice: the list arrives after every keystroke.
		const signature = JSON.stringify(problems);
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
		for (const problem of problems) {
			const field = problemField(String(problem.kind || ''));
			if (field) {
				const control = section.querySelector(`[data-problem-field="${problemKey(problem.step, problem.condition, field)}"]`);
				if (control instanceof HTMLElement) {
					updateFieldError(control, problem.message, true);
				}
			}
			const box = section.querySelector(`[data-problem-box="${problemKey(problem.step)}"]`);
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
	 * Forgets the problems of a step or condition that was just removed and
	 * renumbers the ones behind it, so that no message shows at the wrong place
	 * until the extension host has answered the edit.
	 * @param {{step:number,condition?:number}} removed
	 */
	function dropProblems(removed) {
		problems = problems.flatMap((problem) => {
			if (problem.step === undefined) {
				return [problem];
			}
			if (removed.condition === undefined) {
				if (problem.step === removed.step) {
					return [];
				}
				return [problem.step > removed.step ? { ...problem, step: problem.step - 1 } : problem];
			}
			if (problem.step !== removed.step || problem.condition === undefined) {
				return [problem];
			}
			if (problem.condition === removed.condition) {
				return [];
			}
			return [problem.condition > removed.condition ? { ...problem, condition: problem.condition - 1 } : problem];
		});
	}

	/**
	 * Rebuilds the form after the chain changed in structure (a step or
	 * condition added or removed, another table chosen) and puts the focus
	 * where the user goes on — the rebuild would otherwise leave it nowhere.
	 * @param {string} [focusKey] `data-focus-key` of the control to focus.
	 */
	function renderForm(focusKey) {
		render();
		const target = focusKey ? app.querySelector(`[data-focus-key="${focusKey}"]`) : null;
		if (target instanceof HTMLElement) {
			target.focus();
		}
	}

	/** A remove button of the form. @param {string} label @param {() => void} onClick */
	function renderRemoveButton(label, onClick) {
		const button = /** @type {HTMLButtonElement} */ (el('button', { className: 'icon-button icon-button-danger' }));
		button.type = 'button';
		button.title = label;
		button.setAttribute('aria-label', label);
		button.appendChild(el('i', { className: 'codicon codicon-trash' }));
		button.addEventListener('click', onClick);
		return button;
	}

	/** Where the messages of the chain (or of one of its steps) are listed, see applyProblems. @param {number} [step] */
	function renderProblemBox(step) {
		const box = el('div', { className: 'chain-problems' });
		box.dataset.problemBox = problemKey(step);
		box.hidden = true;
		return box;
	}

	// "Chain" tab: what the chain is called, and its steps.

	function renderChainTab() {
		const section = el('section', { className: 'tab-panel chains-section' });

		const general = el('section', { className: 'field-group card' });
		const nameField = renderTextField(
			'f-name',
			strings.fieldNameLabel,
			chain.name || '',
			// Without a name of its own the chain is called by its file.
			strings.fieldNamePlaceholder.replace('{0}', fileName),
			(v) => {
				chain.name = v;
			},
			postEditDebounced,
			commit,
			'title-input',
		);
		nameField.appendChild(el('p', { className: 'hint', text: strings.fieldNameHint }));
		general.appendChild(nameField);
		general.appendChild(
			renderLabeledMarkdownField(
				strings.fieldDescriptionLabel,
				strings.fieldDescriptionPlaceholder,
				chain.description || '',
				(v) => {
					chain.description = v;
				},
				postEditDebounced,
				commit,
				(target) => vscode.postMessage({ type: 'openRelative', target }),
			),
		);
		section.appendChild(general);

		const card = el('section', { className: 'field-group card chain-card' });
		const intro = el('div', { className: 'chains-intro' });
		intro.appendChild(el('h2', { className: 'chains-title', text: strings.stepsTitle }));
		intro.appendChild(el('p', { className: 'hint', text: strings.stepsIntro }));
		card.appendChild(intro);
		if (tables.length === 0) {
			// Nothing a step could name yet.
			card.appendChild(el('p', { className: 'hint chains-note', text: strings.noTablesText }));
		}
		card.appendChild(renderProblemBox());

		const steps = stepsOf();
		const list = el('ol', { className: 'chain-steps' });
		steps.forEach((step, index) => list.appendChild(renderStep(step, index)));
		card.appendChild(list);

		const addStep = renderToolbarButton('add', strings.stepAddButton, () => {
			steps.push({ table: '', conditions: [] });
			commit();
			renderForm(`s${steps.length - 1}-table`);
		});
		addStep.dataset.focusKey = 'add-step';
		const actions = el('div', { className: 'chains-actions' });
		actions.appendChild(addStep);
		card.appendChild(actions);
		section.appendChild(card);

		applyProblems(section);
		return section;
	}

	/**
	 * One step of the chain: what joins it to the step before (from the second
	 * step on), its table, and the conditions its record has to meet.
	 * @param {ChainStep} step
	 * @param {number} si Index of the step in the chain.
	 */
	function renderStep(step, si) {
		const steps = stepsOf();
		const stepName = strings.stepLabel.replace('{0}', String(si + 1));
		const item = el('li', { className: 'chain-step' });
		if (si > 0) {
			item.appendChild(renderLink(step, si, stepName));
		}

		const body = el('div', { className: 'chain-step-body' });
		body.setAttribute('role', 'group');
		body.setAttribute('aria-label', stepName);

		const head = el('div', { className: 'chain-step-head' });
		const number = el('span', { className: 'chain-step-number', text: String(si + 1) });
		number.title = stepName;
		head.appendChild(number);

		const current = (step.table || '').trim();
		const tableSelect = /** @type {HTMLSelectElement} */ (el('select', { className: 'text-input' }));
		tableSelect.setAttribute('aria-label', `${stepName}: ${strings.tableLabel}`);
		tableSelect.dataset.focusKey = `s${si}-table`;
		tableSelect.dataset.problemField = problemKey(si, undefined, 'table');
		const addOption = (/** @type {string} */ value, /** @type {string} */ text, /** @type {boolean} */ disabled) => {
			const option = /** @type {HTMLOptionElement} */ (el('option', { text }));
			option.value = value;
			option.disabled = disabled;
			tableSelect.appendChild(option);
		};
		addOption('', strings.tableEmptyOption, false);
		if (current && !tableOf(current)) {
			// A table that is set but not on offer (any more) stays on display —
			// what is wrong with it the message under the step says.
			addOption(current, `${current}${strings.notAvailableSuffix}`, false);
		}
		for (const table of tables) {
			// One record per row of its lookup list: a chain cannot create one in
			// such a table. It is shown, and only stays selectable where it is set.
			addOption(
				table.label,
				table.drivingLookup ? `${table.label}${strings.tableLookupLedSuffix}` : table.label,
				!!table.drivingLookup && table.label !== current,
			);
		}
		tableSelect.value = current;
		tableSelect.addEventListener('change', () => {
			step.table = tableSelect.value;
			// Both links this step is part of stand between other tables now.
			settleLink(si);
			settleLink(si + 1);
			commit();
			renderForm(`s${si}-table`);
		});
		head.appendChild(wrapSelectWithChevron(tableSelect));

		head.appendChild(
			renderRemoveButton(strings.stepRemoveLabel, () => {
				steps.splice(si, 1);
				// The step that moved up stands behind another one now — or is the first.
				settleLink(si);
				dropProblems({ step: si });
				commit();
				renderForm(steps.length === 0 ? 'add-step' : `s${Math.min(si, steps.length - 1)}-table`);
			}),
		);
		body.appendChild(head);
		body.appendChild(renderProblemBox(si));
		body.appendChild(renderConditions(step, si));
		item.appendChild(body);
		return item;
	}

	/**
	 * The foreign key that joins a step to the one before, as a select between
	 * the two: every foreign key of either table that points at the other one,
	 * each named with its direction (`orders.customer → customers`).
	 * @param {ChainStep} step
	 * @param {number} si
	 * @param {string} stepName
	 */
	function renderLink(step, si, stepName) {
		const tableLabel = (step.table || '').trim();
		const previousLabel = (stepsOf()[si - 1].table || '').trim();
		const options = linkOptions(tableLabel, previousLabel);
		const stored = step.link && (step.link.table || step.link.column) ? step.link : null;
		const valueOf = (/** @type {{table:string,column:string}} */ link) => JSON.stringify([link.table, link.column]);

		const row = el('div', { className: 'chain-link' });
		row.appendChild(el('i', { className: 'codicon codicon-arrow-down' }));
		row.appendChild(el('span', { className: 'chain-link-label', text: strings.linkLabel }));

		const select = /** @type {HTMLSelectElement} */ (el('select', { className: 'text-input' }));
		select.setAttribute('aria-label', `${stepName}: ${strings.linkLabel}`);
		select.dataset.focusKey = `s${si}-link`;
		select.dataset.problemField = problemKey(si, undefined, 'link');
		const addOption = (/** @type {string} */ value, /** @type {string} */ text) => {
			const option = /** @type {HTMLOptionElement} */ (el('option', { text }));
			option.value = value;
			select.appendChild(option);
		};
		addOption('', strings.linkEmptyOption);
		if (stored && !options.some((option) => option.table === stored.table && option.column === stored.column)) {
			// A link that is stored but joins nothing (any more) stays on display.
			addOption(valueOf(stored), `${stored.table}.${stored.column}${strings.notAvailableSuffix}`);
		}
		for (const option of options) {
			addOption(valueOf(option), `${option.table}.${option.column} → ${option.target}`);
		}
		select.value = stored ? valueOf(stored) : '';
		// Nothing to choose from until both steps name a table.
		select.disabled = options.length === 0 && !stored;
		select.addEventListener('change', () => {
			if (select.value === '') {
				delete step.link;
			} else {
				const [table, column] = JSON.parse(select.value);
				step.link = { table, column };
			}
			commit();
		});
		row.appendChild(wrapSelectWithChevron(select));

		if (options.length === 0 && tableLabel !== previousLabel && tableOf(tableLabel) && tableOf(previousLabel)) {
			// Both tables are there, and nothing joins them — which the empty select alone would not say.
			row.appendChild(el('span', { className: 'hint chain-link-none', text: strings.linkNoneText }));
		}
		return row;
	}

	/**
	 * The conditions of a step — column, comparison, value, like those of a
	 * foreign key in the table editor (see renderFkConditions in table.js).
	 * @param {ChainStep} step
	 * @param {number} si
	 */
	function renderConditions(step, si) {
		const conditions = conditionsOf(step);
		const table = tableOf((step.table || '').trim());
		const columns = table ? table.columns : [];

		const section = el('div', { className: 'fk-conditions chain-conditions' });
		section.setAttribute('role', 'group');
		section.setAttribute('aria-label', strings.conditionsLabel);
		if (conditions.length > 0) {
			section.appendChild(el('span', { className: 'fk-conditions-title', text: strings.conditionsLabel }));
		}
		const list = el('div', { className: 'fk-conditions-list' });
		conditions.forEach((condition, ki) => {
			const row = el('div', { className: 'fk-condition' });

			const columnSelect = /** @type {HTMLSelectElement} */ (el('select', { className: 'text-input' }));
			populateSelectOptions(
				columnSelect,
				columns,
				(condition.column || '').trim(),
				strings.conditionColumnEmptyOption,
				strings.notAvailableSuffix,
			);
			columnSelect.setAttribute('aria-label', strings.conditionColumnLabel);
			columnSelect.dataset.focusKey = `s${si}-k${ki}-column`;
			columnSelect.dataset.problemField = problemKey(si, ki, 'column');

			const operatorSelect = /** @type {HTMLSelectElement} */ (el('select', { className: 'text-input' }));
			// A comparison nobody knows (a hand-edited file) stays on display.
			const current = (condition.operator || '').trim() || '=';
			for (const operator of CONDITION_OPERATORS.includes(current) ? CONDITION_OPERATORS : [current, ...CONDITION_OPERATORS]) {
				const option = /** @type {HTMLOptionElement} */ (el('option', { text: operator }));
				option.value = operator;
				operatorSelect.appendChild(option);
			}
			operatorSelect.value = current;
			operatorSelect.setAttribute('aria-label', strings.conditionOperatorLabel);
			operatorSelect.dataset.problemField = problemKey(si, ki, 'operator');

			const valueInput = /** @type {HTMLInputElement} */ (el('input', { className: 'text-input' }));
			valueInput.type = 'text';
			valueInput.value = condition.value || '';
			valueInput.setAttribute('aria-label', strings.conditionValueLabel);
			valueInput.dataset.problemField = problemKey(si, ki, 'value');

			/** Says what the value field takes for the comparison chosen. */
			const refreshPlaceholder = () => {
				const operator = (condition.operator || '').trim() || '=';
				valueInput.placeholder =
					operator === 'in'
						? strings.conditionListPlaceholder
						: operator === '=' || operator === '!='
							? strings.conditionEmptyPlaceholder
							: strings.conditionValueLabel;
			};
			refreshPlaceholder();

			columnSelect.addEventListener('change', () => {
				condition.column = columnSelect.value;
				commit();
			});
			operatorSelect.addEventListener('change', () => {
				condition.operator = operatorSelect.value;
				refreshPlaceholder();
				commit();
			});
			bindText(
				valueInput,
				(v) => {
					condition.value = v;
				},
				postEditDebounced,
				commit,
			);

			row.appendChild(wrapSelectWithChevron(columnSelect));
			row.appendChild(wrapSelectWithChevron(operatorSelect));
			row.appendChild(valueInput);
			row.appendChild(
				renderRemoveButton(strings.conditionRemoveLabel, () => {
					conditions.splice(ki, 1);
					dropProblems({ step: si, condition: ki });
					commit();
					renderForm(conditions.length === 0 ? `s${si}-add-condition` : `s${si}-k${Math.min(ki, conditions.length - 1)}-column`);
				}),
			);
			list.appendChild(row);
		});
		list.hidden = conditions.length === 0;
		section.appendChild(list);

		const addButton = /** @type {HTMLButtonElement} */ (el('button', { className: 'link-button fk-condition-add' }));
		addButton.type = 'button';
		addButton.dataset.focusKey = `s${si}-add-condition`;
		addButton.appendChild(el('i', { className: 'codicon codicon-add' }));
		addButton.appendChild(document.createTextNode(strings.conditionAddButton));
		addButton.addEventListener('click', () => {
			conditions.push({ column: '', operator: '=', value: '' });
			commit();
			renderForm(`s${si}-k${conditions.length - 1}-column`);
		});
		section.appendChild(addButton);
		return section;
	}

	// "Diagram" tab: the chain as a read-only diagram, one box per step in the
	// order of the steps (automatic layout and SVG rendering live in
	// media/diagram.js).

	function renderDiagramTab() {
		const section = el('section', { className: 'tab-panel diagram-section' });

		if (!diagram || diagram.tables.length === 0) {
			const empty = el('div', { className: 'empty-state' });
			empty.appendChild(el('i', { className: 'codicon codicon-type-hierarchy-sub' }));
			empty.appendChild(el('p', { text: strings.diagramEmptyText }));
			section.appendChild(empty);
			return section;
		}

		// The number of its step is what a box carries in place of a record count.
		const shown = {
			...diagram,
			tables: diagram.tables.map((table) => ({ ...table, badge: strings.stepLabel.replace('{0}', String(table.step)) })),
		};
		// eslint-disable-next-line no-undef
		section.appendChild(
			window.DatenschmiedeDiagram.renderErDiagram(shown, {
				strings,
				formatNumber: (n) => numberFormat.format(n),
				formatDateTime,
				view: diagramView,
				onOpenTable: (path) => vscode.postMessage({ type: 'openTable', path }),
				// The extension host asks where to and writes the file (see saveDiagram in src/diagramExport.ts).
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
				readDerived(message);
				parseError = 'parseError' in message ? message.parseError : null;
				if ('chain' in message) {
					chain = message.chain;
				}
				render();
				break;
			case 'update':
				parseError = null;
				chain = message.chain;
				readDerived(message);
				render();
				break;
			case 'parseError':
				parseError = message.message;
				render();
				break;
			case 'derived': {
				// What the extension host derives, without the chain itself: after
				// file changes in the workspace, and as its answer to an edit made
				// in this form. The chain is deliberately not part of it — the
				// answer to one keystroke may arrive after the next one, and the
				// form's own model is the newer of the two.
				readDerived(message);
				// Drawn only if the visible tab would look different (see
				// hostViewKey), and then deferred while an input has focus.
				if (!parseError && hostViewKey() !== renderedHostView) {
					deferredRender.renderSoon();
				}
				// The problems go into the form as it stands: no field is rebuilt
				// for them, so typing goes on undisturbed.
				applyProblems();
				break;
			}
		}
	});

	vscode.postMessage({ type: 'ready' });
})();
