// @ts-check
// ER diagram of the project editor (the "ER Diagram" tab) and of the chain
// editor (the "Diagram" tab, where a box is a step of the chain): draws the
// tables with their columns and FK edges as a read-only SVG — the
// boxes cannot be edited or rearranged, the view onto them can be moved and
// zoomed. The layout is fully automatic (a Sugiyama approach, like the lineage
// diagram of the MLA project): longest-path layering (referenced tables on the
// left, referencing ones on the right), barycenter sweeps to minimize
// crossings, and a vertical relaxation that pulls boxes close to their
// neighbours. All colours come exclusively from VS Code theme variables (see
// .er-* in main.css), so light, dark and high-contrast themes all work; the
// SVG export writes the colours of the moment into the file. Loaded before
// project.js and chain.js (see getHtml in project/editorProvider.ts and
// chain/editorProvider.ts).
(function () {
	'use strict';

	// A box is told apart by `id` where it has one, by its `label` otherwise —
	// the edges name their ends the same way. A chain needs the `id`: the same
	// table can be the table of two steps. `badge` is a counter-like label of the
	// box that is not a record count (the number of a step), `note` what a row
	// says in place of the column's type (the conditions of a step), and with
	// `sequence` the boxes stand left to right in the order they are given.
	/** @typedef {{name:string,type:string,pk:boolean,fk:boolean,key:boolean,hidden:boolean,note?:string}} DiagramColumn */
	/** @typedef {{id?:string,path:string,label:string,schema:string,name:string,columns:DiagramColumn[],records?:string,estimatedMin?:number,estimatedMax?:number,secondary:boolean,referencedTable?:string,lastRunRecords?:number,badge?:string,badgeTitle?:string}} DiagramTable */
	/** @typedef {{fromTable:string,fromColumn:string,toTable:string,toColumn:string,cardinality?:string,conditions?:string[],additional?:number,deferred?:boolean}} DiagramEdge */
	/** @typedef {{tables:DiagramTable[],edges:DiagramEdge[],lastRunAt?:number,sequence?:boolean}} ProjectDiagram */
	/**
	 * @typedef {Object} DiagramOptions
	 * @property {any} strings Translated texts (see project/webviewStrings.ts).
	 * @property {(n: number) => string} formatNumber Number with the webview language's thousands separator.
	 * @property {(v: number|undefined) => string} formatDateTime Time as `yyyy-MM-dd HH:mm:ss` (see common.js).
	 * @property {(path: string) => void} onOpenTable Opens the `.td` file of a box; not called for a box without a file.
	 * @property {(svg: string) => void} onExport Takes the diagram as the text of an SVG file, to be saved.
	 * @property {DiagramView} [view] Where the view stands; changed in place, kept by the caller across re-renders.
	 */
	/**
	 * @typedef {Object} DiagramView
	 * @property {number} scale Zoom factor (1 = natural size).
	 * @property {number} tx Offset of the drawing in the window, in pixels.
	 * @property {number} ty
	 * @property {boolean} fitted `true` while the view shows the whole diagram and follows the window's size.
	 * @property {boolean} allColumns Every column in the boxes rather than the key columns only.
	 */

	const SVG_NS = 'http://www.w3.org/2000/svg';

	// Geometry — row height and header height must match the font sizes of the
	// .er-* classes in main.css (see FONT_* below).

	const ROW_H = 22;
	const HEAD_H = 46;
	const PAD = 28;
	const GAP_X = 110;
	const GAP_Y = 32;
	const MIN_BOX_W = 240;
	const MAX_BOX_W = 320;
	const PILL_H = 20;
	/** X position of the column names — leaves room on the left for the PK/FK icon. */
	const COL_TEXT_X = 30;
	/** Extra width of the drawing for the loop of a table that refers to itself. */
	const LOOP_ROOM = 24;
	/** Edge length of the PK/FK icons (see ICON_PATHS). */
	const ICON_SIZE = 12;
	/** Non-key columns a box lists at most when it shows all columns; the rest becomes one "+n more" row. */
	const MAX_EXTRA_COLUMNS = 30;
	/** Widest a column's type is written at the right of its row, and widest a note in its place. */
	const MAX_TYPE_W = 80;
	const MAX_NOTE_W = 170;

	// The view: zoom range, the factor of one zoom step, how much of the
	// drawing stays in the window however far it is moved, and the pointer
	// travel from which a press is a drag and no longer a click.

	const MIN_SCALE = 0.1;
	const MAX_SCALE = 3;
	const ZOOM_STEP = 1.2;
	const KEEP_VISIBLE = 60;
	const DRAG_THRESHOLD = 4;

	// Text widths: measured once via a canvas, using the same font sizes as the
	// .er-* classes in main.css — only then do box width and truncation match
	// the actual rendering.

	const measureCtx = /** @type {CanvasRenderingContext2D} */ (document.createElement('canvas').getContext('2d'));

	/** Font strings for measure() — the family comes from the editor body (VS Code theme). */
	function fontSet() {
		const family = getComputedStyle(document.body).fontFamily || 'sans-serif';
		return {
			schema: `600 10px ${family}`,
			name: `600 13px ${family}`,
			col: `12px ${family}`,
			colPk: `600 12px ${family}`,
			type: `11px ${family}`,
			note: `600 11px ${family}`,
			pill: `600 11px ${family}`,
		};
	}

	/**
	 * Measures the pixel width of `text` in `font` (cached canvas context).
	 * @param {string} text
	 * @param {string} font
	 */
	function measure(text, font) {
		measureCtx.font = font;
		return measureCtx.measureText(text).width;
	}

	/**
	 * Truncates `text` with an ellipsis to `maxWidth` pixels (in `font`).
	 * @param {string} text
	 * @param {string} font
	 * @param {number} maxWidth
	 */
	function truncate(text, font, maxWidth) {
		if (measure(text, font) <= maxWidth) {
			return text;
		}
		let result = text;
		while (result.length > 1 && measure(result + '…', font) > maxWidth) {
			result = result.slice(0, -1);
		}
		return result + '…';
	}

	/**
	 * The PK and FK icons as line drawings of our own in an ICON_SIZE box: a key,
	 * and an arrow that points away. Shapes rather than glyphs of the codicon
	 * font, because that font exists only inside VS Code — an exported diagram
	 * would show empty squares in their place.
	 */
	const ICON_PATHS = {
		pk: 'M6.2 6a2.4 2.4 0 1 1-4.8 0a2.4 2.4 0 0 1 4.8 0z M6.2 6H11 M9 6v2.2 M11 6v1.6',
		fk: 'M3 9L9 3 M4.6 3H9v4.4',
	};

	/**
	 * The icon of a key column, to be placed with a `transform` (rows) or inside
	 * a small `<svg>` (legend).
	 * @param {'pk' | 'fk'} kind
	 */
	function iconPath(kind) {
		return svgEl('path', { class: `er-col-icon er-icon-${kind}`, d: ICON_PATHS[kind] });
	}

	/**
	 * Creates an SVG element with the given attributes.
	 * @param {string} tag
	 * @param {Record<string, string | number>} [attrs]
	 */
	function svgEl(tag, attrs) {
		const element = document.createElementNS(SVG_NS, tag);
		if (attrs) {
			for (const key of Object.keys(attrs)) {
				element.setAttribute(key, String(attrs[key]));
			}
		}
		return element;
	}

	/**
	 * Path data for a rectangle whose TOP corners are rounded and whose bottom
	 * edge is straight — the table box header, which sits flush against the
	 * column rows below it.
	 * @param {number} width
	 * @param {number} height
	 * @param {number} radius
	 */
	function roundedTopPath(width, height, radius) {
		const r = Math.min(radius, width / 2, height);
		return `M0,${r} A${r},${r} 0 0 1 ${r},0 H${width - r} A${r},${r} 0 0 1 ${width},${r} V${height} H0 Z`;
	}

	/**
	 * Appends a <title> child, which the browser shows as a native tooltip.
	 * @param {SVGElement} parent
	 * @param {string} text
	 */
	function appendTitle(parent, text) {
		const title = svgEl('title');
		title.textContent = text;
		parent.appendChild(title);
	}

	// Automatic layout (Sugiyama approach) — a port of the layout from the MLA
	// lineage diagram (lineage_svg.py): layering, barycenter ordering, vertical
	// relaxation.

	/**
	 * Longest-path layering: referenced (parent) tables on the left, referencing
	 * (child) tables on the right. `layoutEdges` therefore point from the parent
	 * to the child table. Cycles (possible with hand-written TOML) fall back to
	 * layer 0.
	 * @param {{src:string,tgt:string}[]} layoutEdges
	 * @param {string[]} tables
	 * @returns {Map<string, number>}
	 */
	function layerTables(layoutEdges, tables) {
		/** @type {Map<string, Set<string>>} */
		const sources = new Map();
		for (const { src, tgt } of layoutEdges) {
			if (src !== tgt) {
				let set = sources.get(tgt);
				if (!set) {
					set = new Set();
					sources.set(tgt, set);
				}
				set.add(src);
			}
		}
		/** @type {Map<string, number>} */
		const layers = new Map();
		/**
		 * Layer of one table = 1 + the maximum layer of its parents (memoized).
		 * @param {string} table
		 * @param {Set<string>} path
		 * @returns {number}
		 */
		function layerOf(table, path) {
			const known = layers.get(table);
			if (known !== undefined) {
				return known;
			}
			if (path.has(table)) {
				return 0; // Zyklus
			}
			const deps = sources.get(table);
			let value = -1;
			if (deps) {
				const next = new Set(path);
				next.add(table);
				for (const source of deps) {
					value = Math.max(value, layerOf(source, next));
				}
			}
			value += 1;
			layers.set(table, value);
			return value;
		}
		for (const table of tables) {
			layerOf(table, new Set());
		}
		return layers;
	}

	/**
	 * Positions of all boxes: layers from left to right, ordered inside each
	 * layer by barycenter sweeps (fewer crossings) and then relaxed vertically
	 * towards their neighbours.
	 * @param {{src:string,tgt:string}[]} layoutEdges
	 * @param {string[]} tables
	 * @param {Map<string, number>} heights
	 * @param {number} boxW
	 * @returns {{pos: Map<string, {x:number,y:number}>, width: number, height: number}}
	 */
	function layout(layoutEdges, tables, heights, boxW) {
		const layers = layerTables(layoutEdges, tables);
		/** @type {Map<number, string[]>} */
		const byLayer = new Map();
		for (const table of [...tables].sort()) {
			const layer = /** @type {number} */ (layers.get(table));
			let list = byLayer.get(layer);
			if (!list) {
				list = [];
				byLayer.set(layer, list);
			}
			list.push(table);
		}
		const levels = [...byLayer.keys()].sort((a, b) => a - b);

		// Weighted adjacency: the number of column edges between two tables.
		/** @type {Map<string, Map<string, number>>} */
		const neighbors = new Map();
		/**
		 * Records one edge between `a` and `b` in the (symmetric) adjacency map.
		 * @param {string} a
		 * @param {string} b
		 */
		const addNeighbor = (a, b) => {
			let map = neighbors.get(a);
			if (!map) {
				map = new Map();
				neighbors.set(a, map);
			}
			map.set(b, (map.get(b) || 0) + 1);
		};
		for (const { src, tgt } of layoutEdges) {
			if (src !== tgt && heights.has(src) && heights.has(tgt)) {
				addNeighbor(src, tgt);
				addNeighbor(tgt, src);
			}
		}

		// Crossing minimization: alternating barycenter sweeps.
		/** @type {Map<string, number>} */
		const order = new Map();
		for (const level of levels) {
			const list = /** @type {string[]} */ (byLayer.get(level));
			list.forEach((table, index) => order.set(table, index));
		}
		for (let sweep = 0; sweep < 4; sweep++) {
			const sweepLevels = sweep % 2 ? [...levels].reverse() : levels;
			for (const level of sweepLevels) {
				const list = /** @type {string[]} */ (byLayer.get(level));
				/** Barycenter of a table = mean order index of its neighbours. @param {string} table */
				const barycenter = (table) => {
					const map = neighbors.get(table);
					let weighted = 0;
					let total = 0;
					if (map) {
						for (const [other, weight] of map) {
							if (layers.get(other) !== level) {
								weighted += /** @type {number} */ (order.get(other)) * weight;
								total += weight;
							}
						}
					}
					return total > 0 ? weighted / total : /** @type {number} */ (order.get(table));
				};
				list.sort((a, b) => {
					const diff = barycenter(a) - barycenter(b);
					return diff !== 0 ? diff : a < b ? -1 : a > b ? 1 : 0;
				});
				list.forEach((table, index) => order.set(table, index));
			}
		}

		// Vertical starting positions: simple stacking in sweep order.
		/** @type {Map<string, number>} */
		const y = new Map();
		for (const level of levels) {
			let cursor = PAD;
			for (const table of /** @type {string[]} */ (byLayer.get(level))) {
				y.set(table, cursor);
				cursor += /** @type {number} */ (heights.get(table)) + GAP_Y;
			}
		}

		// Relaxation: pull every box towards the mean of its neighbours while
		// preserving order and minimum spacing inside the layer.
		for (let iteration = 0; iteration < 8; iteration++) {
			for (const level of levels) {
				const list = /** @type {string[]} */ (byLayer.get(level));
				const desired = list.map((table) => {
					const map = neighbors.get(table);
					let weighted = 0;
					let total = 0;
					if (map) {
						for (const [other, weight] of map) {
							if (layers.get(other) !== level) {
								const center = /** @type {number} */ (y.get(other)) + /** @type {number} */ (heights.get(other)) / 2;
								weighted += center * weight;
								total += weight;
							}
						}
					}
					if (total === 0) {
						return /** @type {number} */ (y.get(table));
					}
					return weighted / total - /** @type {number} */ (heights.get(table)) / 2;
				});
				let cursor = PAD;
				list.forEach((table, index) => {
					const next = Math.max(desired[index], cursor);
					y.set(table, next);
					cursor = next + /** @type {number} */ (heights.get(table)) + GAP_Y;
				});
			}
			// Compensate for the whole layer drifting downwards.
			const shift = Math.min(...y.values()) - PAD;
			if (shift > 0) {
				for (const table of y.keys()) {
					y.set(table, /** @type {number} */ (y.get(table)) - shift);
				}
			}
		}

		// A box without relationships has nothing to be pulled to: it would stay
		// where the stacking put it, far above the others once those have moved
		// down to their neighbours. It joins the box below it instead.
		for (const level of levels) {
			const list = /** @type {string[]} */ (byLayer.get(level));
			for (let index = list.length - 2; index >= 0; index--) {
				const table = list[index];
				if (!neighbors.has(table)) {
					const below = /** @type {number} */ (y.get(list[index + 1]));
					y.set(table, below - /** @type {number} */ (heights.get(table)) - GAP_Y);
				}
			}
		}
		const top = Math.min(...y.values()) - PAD;
		if (Number.isFinite(top) && top !== 0) {
			for (const table of y.keys()) {
				y.set(table, /** @type {number} */ (y.get(table)) - top);
			}
		}

		const layerCount = levels.length > 0 ? levels[levels.length - 1] + 1 : 1;
		/** @type {Map<string, {x:number,y:number}>} */
		const pos = new Map();
		for (const table of tables) {
			pos.set(table, {
				x: PAD + /** @type {number} */ (layers.get(table)) * (boxW + GAP_X),
				y: /** @type {number} */ (y.get(table)),
			});
		}
		let height = PAD;
		for (const table of tables) {
			height = Math.max(height, /** @type {number} */ (y.get(table)) + /** @type {number} */ (heights.get(table)));
		}
		return {
			pos,
			width: 2 * PAD + layerCount * boxW + (layerCount - 1) * GAP_X,
			height: height + PAD,
		};
	}

	/**
	 * Cubic Bézier edge between two anchors; `dir` states, per side, in which
	 * direction the curve leaves the box (+1 right, -1 left).
	 * @param {number} x1 @param {number} y1 @param {number} dir1
	 * @param {number} x2 @param {number} y2 @param {number} dir2
	 */
	function edgePath(x1, y1, dir1, x2, y2, dir2) {
		const dx = Math.max(40, Math.abs(x2 - x1) * 0.45);
		return `M${x1},${y1} C${x1 + dir1 * dx},${y1} ${x2 + dir2 * dx},${y2} ${x2},${y2}`;
	}

	/**
	 * Point of the cubic Bézier curve at t=0.5 — the position of the edge label.
	 * @param {number} x1 @param {number} y1 @param {number} dir1
	 * @param {number} x2 @param {number} y2 @param {number} dir2
	 */
	function edgeMidpoint(x1, y1, dir1, x2, y2, dir2) {
		const dx = Math.max(40, Math.abs(x2 - x1) * 0.45);
		const c1x = x1 + dir1 * dx;
		const c2x = x2 + dir2 * dx;
		return {
			x: (x1 + 3 * c1x + 3 * c2x + x2) / 8,
			y: (y1 + 3 * y1 + 3 * y2 + y2) / 8,
		};
	}

	/** Arrowhead markers (normal + highlighted) — colours via CSS (see main.css). */
	function buildDefs() {
		const defs = svgEl('defs');
		for (const id of ['er-arrow', 'er-arrow-hot']) {
			const marker = svgEl('marker', {
				id,
				viewBox: '0 0 10 10',
				refX: 9,
				refY: 5,
				markerWidth: 7,
				markerHeight: 7,
				orient: 'auto-start-reverse',
			});
			marker.appendChild(svgEl('path', { d: 'M0,0 L10,5 L0,10 z' }));
			defs.appendChild(marker);
		}
		return defs;
	}

	/**
	 * The columns a box lists: the key columns only, or all of them — up to
	 * MAX_EXTRA_COLUMNS non-key ones, the rest is counted in `more`.
	 * @param {DiagramTable} table
	 * @param {boolean} allColumns
	 * @returns {{columns: DiagramColumn[], more: number}}
	 */
	function shownColumns(table, allColumns) {
		if (!allColumns) {
			return { columns: table.columns.filter((column) => column.key), more: 0 };
		}
		/** @type {DiagramColumn[]} */
		const columns = [];
		let extra = 0;
		for (const column of table.columns) {
			if (column.key) {
				columns.push(column);
			} else if (extra < MAX_EXTRA_COLUMNS) {
				columns.push(column);
				extra++;
			}
		}
		return { columns, more: table.columns.length - columns.length };
	}

	/**
	 * Lays the diagram out and draws it at its natural size: the arrowhead
	 * definitions and one group with the edges and the boxes. Where that group
	 * sits in the view and how large is not decided here (see renderErDiagram).
	 * @param {ProjectDiagram} diagram
	 * @param {DiagramOptions} options
	 * @param {boolean} allColumns
	 */
	function buildScene(diagram, options, allColumns) {
		const { strings, formatNumber, formatDateTime, onOpenTable } = options;
		const fonts = fontSet();

		/** What tells a box apart, and what the edges name. @param {DiagramTable} table */
		const idOf = (table) => table.id || table.label;
		/** @type {Map<string, DiagramTable>} */
		const tableById = new Map();
		for (const table of diagram.tables) {
			tableById.set(idOf(table), table);
		}
		/** The name of the table an edge ends at, for the tooltips. @param {string} id */
		const labelOf = (id) => {
			const table = tableById.get(id);
			return table ? table.label : id;
		};

		/** @type {Map<string, {columns: DiagramColumn[], more: number}>} */
		const shown = new Map();
		for (const table of diagram.tables) {
			shown.set(idOf(table), shownColumns(table, allColumns));
		}
		/** @param {DiagramTable} table */
		const columnsOf = (table) => /** @type {{columns: DiagramColumn[], more: number}} */ (shown.get(idOf(table)));
		/**
		 * What a row says at its right: the note of the column where it has one,
		 * its type otherwise — with the font and the room each of them gets.
		 * @param {DiagramColumn} column
		 */
		const sideOf = (column) =>
			column.note
				? { text: column.note, font: fonts.note, max: MAX_NOTE_W, note: true }
				: { text: column.type, font: fonts.type, max: MAX_TYPE_W, note: false };
		/** @param {number} count */
		const moreText = (count) => strings.diagramMoreColumns.replace('{0}', formatNumber(count));

		/**
		 * What a run WILL produce: the estimated min/max count ("100..300", the
		 * cardinality multiplied along the FK chain) or, when that is not
		 * computable, the configured value. Empty when nothing is known.
		 * @param {DiagramTable} table
		 */
		function estimateText(table) {
			if (table.estimatedMin !== undefined && table.estimatedMax !== undefined) {
				return table.estimatedMin === table.estimatedMax
					? formatNumber(table.estimatedMin)
					: `${formatNumber(table.estimatedMin)}..${formatNumber(table.estimatedMax)}`;
			}
			const raw = (table.records || '').trim();
			// As in formatRecordsDisplay (project.js): a count too large to be an
			// exact number is shown as it stands rather than rounded.
			return /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? formatNumber(Number(raw)) : raw;
		}

		/**
		 * The counters of a box, right-aligned in the header in this order: what
		 * the last run really produced, then what the next one will produce.
		 * Both are shown, because a single number could not say which of the two
		 * it is - and they differ exactly when the configuration changed since
		 * the run.
		 * @param {DiagramTable} table
		 * @returns {{text:string,kind:'last'|'estimate',title:string}[]}
		 */
		function recordPills(table) {
			/** @type {{text:string,kind:'last'|'estimate',title:string}[]} */
			const pills = [];
			if (table.badge) {
				pills.push({ text: table.badge, kind: 'estimate', title: table.badgeTitle || table.badge });
			}
			// The configured value as text: for referenced tables including
			// "per record of ...", otherwise the fixed count.
			const configured = table.records
				? table.secondary
					? `${table.records} ${strings.outputFilesPerRecordSuffix.replace('{0}', table.referencedTable || '')}`
					: table.records
				: '';
			if (table.lastRunRecords !== undefined) {
				pills.push({
					text: formatNumber(table.lastRunRecords),
					kind: 'last',
					title: strings.diagramRecordsLastRun
						.replace('{0}', formatNumber(table.lastRunRecords))
						.replace('{1}', lastRunText),
				});
			}
			const estimate = estimateText(table);
			if (estimate) {
				let title = strings.diagramRecordsTitle;
				if (configured && (table.secondary || table.lastRunRecords !== undefined)) {
					title += `\n${strings.diagramRecordsConfigured.replace('{0}', configured)}`;
				}
				pills.push({ text: estimate, kind: 'estimate', title });
			}
			return pills;
		}

		/**
		 * Total width of a box's counters including the gap between them.
		 * @param {DiagramTable} table
		 */
		function pillsWidth(table) {
			const pills = recordPills(table);
			return (
				pills.reduce((sum, pill) => sum + measure(pill.text, fonts.pill) + 16, 0) +
				Math.max(0, pills.length - 1) * 4
			);
		}

		// Time of the last run, formatted in the webview language — for the
		// tooltips of counters showing real counts.
		const lastRunText = formatDateTime(diagram.lastRunAt);

		// --- Derive the box width from the contents (uniform for all boxes) ---
		let needed = MIN_BOX_W;
		for (const table of diagram.tables) {
			const pillW = pillsWidth(table);
			needed = Math.max(needed, 12 + measure(table.name, fonts.name) + 8 + pillW + 12);
			if (table.schema) {
				needed = Math.max(needed, 12 + measure(table.schema.toUpperCase(), fonts.schema) + table.schema.length * 0.6 + 8 + pillW + 12);
			}
			for (const column of columnsOf(table).columns) {
				const side = sideOf(column);
				const sideW = Math.min(measure(side.text, side.font), side.max);
				needed = Math.max(needed, COL_TEXT_X + measure(column.name, column.pk ? fonts.colPk : fonts.col) + 10 + sideW + 12);
			}
		}
		const boxW = Math.min(MAX_BOX_W, Math.ceil(needed));

		// --- Layout: edges used for layering point parent -> child ---
		const labels = diagram.tables.map(idOf);
		// A foreign key that is filled in afterwards points back at a table that
		// is generated later; it takes no part in the layering, so two tables
		// that reference each other still stand side by side in generation order.
		// A sequence is laid out as given, whichever way its foreign keys point:
		// each box stands right of the one before it.
		const layoutEdges = diagram.sequence
			? labels.slice(1).map((id, index) => ({ src: labels[index], tgt: id }))
			: diagram.edges.filter((edge) => !edge.deferred).map((edge) => ({ src: edge.toTable, tgt: edge.fromTable }));
		/** @type {Map<string, number>} */
		const heights = new Map();
		for (const table of diagram.tables) {
			const { columns, more } = columnsOf(table);
			const rows = columns.length + (more > 0 ? 1 : 0);
			heights.set(idOf(table), HEAD_H + rows * ROW_H + (rows > 0 ? 6 : 0));
		}
		const placed = layout(layoutEdges, labels, heights, boxW);
		const { pos, height } = placed;
		// A table that refers to itself gets a loop on its right side, which
		// reaches beyond the margin the layout leaves there.
		const width = placed.width + (diagram.edges.some((edge) => edge.fromTable === edge.toTable) ? LOOP_ROOM : 0);

		// --- Row anchors of the columns (for column-precise edges) ---
		/** @type {Map<string, number>} `id|column` -> row index */
		const rowIndex = new Map();
		for (const table of diagram.tables) {
			columnsOf(table).columns.forEach((column, index) => rowIndex.set(`${idOf(table)}|${column.name}`, index));
		}
		/**
		 * Y anchor of a column (row centre) — the header centre if the column was not found.
		 * @param {string} label
		 * @param {string} column
		 */
		function anchorY(label, column) {
			const position = /** @type {{x:number,y:number}} */ (pos.get(label));
			const index = column ? rowIndex.get(`${label}|${column}`) : undefined;
			return index !== undefined ? position.y + HEAD_H + index * ROW_H + ROW_H / 2 : position.y + HEAD_H / 2;
		}

		const content = svgEl('g', { class: 'er-content' });

		// --- Edges (drawn beneath the boxes) ---
		const edgeLayer = svgEl('g');
		content.appendChild(edgeLayer);
		/** @type {{group: SVGElement, path: SVGElement, from: string, to: string}[]} */
		const edgeItems = [];
		for (const edge of diagram.edges) {
			const childPos = pos.get(edge.fromTable);
			const parentPos = pos.get(edge.toTable);
			if (!childPos || !parentPos) {
				continue;
			}
			// Anchors on the sides facing each other; within the same layer (the
			// cycle fallback) both on the right, drawn as a loop.
			let x1;
			let dir1;
			let x2;
			let dir2;
			if (childPos.x > parentPos.x) {
				// Normal case: the parent table is on the left — the edge leaves
				// the child on its left and meets the parent on its right.
				x1 = childPos.x;
				dir1 = -1;
				x2 = parentPos.x + boxW;
				dir2 = 1;
			} else if (childPos.x < parentPos.x) {
				x1 = childPos.x + boxW;
				dir1 = 1;
				x2 = parentPos.x;
				dir2 = -1;
			} else {
				x1 = childPos.x + boxW;
				dir1 = 1;
				x2 = parentPos.x + boxW;
				dir2 = 1;
			}
			const y1 = anchorY(edge.fromTable, edge.fromColumn);
			const y2 = anchorY(edge.toTable, edge.toColumn);

			const group = svgEl('g', { class: 'er-edge-group' });
			const d = edgePath(x1, y1, dir1, x2, y2, dir2);
			// An invisible wide twin serves as the hover target — the visible
			// edge itself would be nearly impossible to hit at 1.6px.
			group.appendChild(svgEl('path', { class: 'er-edge-hit', d }));
			const path = svgEl('path', { class: 'er-edge' + (edge.deferred ? ' er-edge-deferred' : ''), d, 'marker-end': 'url(#er-arrow)' });
			group.appendChild(path);

			const toLabel = labelOf(edge.toTable);
			const target = edge.toColumn ? `${toLabel}.${edge.toColumn}` : toLabel;
			let tooltip = `${labelOf(edge.fromTable)}.${edge.fromColumn} ${edge.deferred ? '⇢' : '→'} ${target}`;
			if (edge.deferred) {
				tooltip += `\n${strings.diagramEdgeDeferred}`;
			}
			if (edge.cardinality) {
				tooltip += `\n${edge.cardinality} ${strings.outputFilesPerRecordSuffix.replace('{0}', toLabel)}`;
				const mid = edgeMidpoint(x1, y1, dir1, x2, y2, dir2);
				const label = svgEl('text', { class: 'er-edge-label', x: mid.x, y: mid.y - 6, 'text-anchor': 'middle' });
				label.textContent = edge.cardinality;
				group.appendChild(label);
			}
			// The conditions of the foreign key: which records it points at at all.
			if (edge.conditions && edge.conditions.length > 0) {
				tooltip += `\n${strings.diagramEdgeConditions.replace('{0}', edge.conditions.join(', '))}`;
				// …and how many such records the foreign key adds to the referenced table.
				if (edge.additional) {
					tooltip += `\n${strings.diagramEdgeAdditional.replace('{0}', formatNumber(edge.additional)).replace('{1}', toLabel)}`;
				}
			}
			appendTitle(group, tooltip);

			edgeLayer.appendChild(group);
			edgeItems.push({ group, path, from: edge.fromTable, to: edge.toTable });
		}

		// --- Highlighting: hovering a box reveals its edges and dims the rest ---
		/** @type {Map<string, SVGElement>} */
		const tableGroups = new Map();
		/** Highlights one box and its edges; `null` resets the highlight. @param {string | null} label The id of the box. */
		function highlight(label) {
			/** @type {Set<string>} */
			const connected = new Set();
			for (const item of edgeItems) {
				const hot = label !== null && (item.from === label || item.to === label);
				item.group.classList.toggle('er-hot', hot);
				item.group.classList.toggle('er-dim', label !== null && !hot);
				item.path.setAttribute('marker-end', hot ? 'url(#er-arrow-hot)' : 'url(#er-arrow)');
				if (hot) {
					connected.add(item.from);
					connected.add(item.to);
				}
			}
			if (label !== null) {
				connected.add(label);
			}
			for (const [tableLabel, group] of tableGroups) {
				group.classList.toggle('er-dim', label !== null && !connected.has(tableLabel));
			}
		}

		// --- Boxes ---
		/** @type {Map<string, {x:number,y:number,width:number,height:number}>} */
		const boxes = new Map();
		const accentByPrefix = new Map();
		for (const table of diagram.tables) {
			const id = idOf(table);
			const position = /** @type {{x:number,y:number}} */ (pos.get(id));
			const boxH = /** @type {number} */ (heights.get(id));
			const { columns, more } = columnsOf(table);
			boxes.set(id, { x: position.x, y: position.y, width: boxW, height: boxH });

			// Accent colour per top-level schema segment (stable across boxes).
			const prefix = table.schema ? table.schema.split('.')[0] : '';
			if (!accentByPrefix.has(prefix)) {
				accentByPrefix.set(prefix, accentByPrefix.size % 6);
			}
			const accent = accentByPrefix.get(prefix);

			// A box without a file (a step whose table is not there) opens nothing.
			const group = svgEl('g', {
				class: 'er-table' + (table.path ? '' : ' er-table-missing'),
				transform: `translate(${position.x}, ${position.y})`,
				tabindex: 0,
				...(table.path ? { role: 'button' } : {}),
			});
			const caption = table.badge ? `${table.badge}: ${table.label}` : table.label;
			group.setAttribute('aria-label', caption);
			appendTitle(group, table.path ? `${caption}\n${table.path}\n${strings.diagramOpenHint}` : caption);

			group.appendChild(svgEl('rect', { class: 'er-box', width: boxW, height: boxH, rx: 8 }));
			// The header is ONE shape on purpose: its fill is a translucent tint
			// (see .er-head in main.css), so two overlapping rectangles — the
			// former way of squaring off the bottom corners — would compound
			// their alpha and show up as a lighter bar across the header.
			if (columns.length > 0) {
				// Only the top corners are rounded; the column rows follow
				// directly below the straight bottom edge.
				group.appendChild(svgEl('path', { class: 'er-head', d: roundedTopPath(boxW, HEAD_H, 8) }));
			} else {
				// Without columns the header IS the whole box — same rounding.
				group.appendChild(svgEl('rect', { class: 'er-head', width: boxW, height: HEAD_H, rx: 8 }));
			}
			group.appendChild(svgEl('rect', { class: `er-stripe er-accent-${accent}`, y: HEAD_H - 2, width: boxW, height: 2 }));

			const pills = recordPills(table);
			const pillW = pillsWidth(table);

			if (table.schema) {
				const schema = svgEl('text', { class: `er-schema er-accent-text-${accent}`, x: 12, y: 18 });
				schema.textContent = truncate(table.schema.toUpperCase(), fonts.schema, boxW - 24 - pillW);
				group.appendChild(schema);
			}
			const name = svgEl('text', { class: 'er-name', x: 12, y: table.schema ? 36 : HEAD_H / 2 + 5 });
			name.textContent = truncate(table.name, fonts.name, boxW - 24 - pillW - (pillW ? 8 : 0));
			group.appendChild(name);

			// Right-aligned, in reading order: last run first, next run last.
			let pillX = boxW - 12 - pillW;
			for (const pill of pills) {
				const pillWidth = measure(pill.text, fonts.pill) + 16;
				const pillGroup = svgEl('g', { class: 'er-pill-group' });
				appendTitle(pillGroup, pill.title);
				pillGroup.appendChild(
					svgEl('rect', {
						class: pill.kind === 'last' ? 'er-pill er-pill-last' : 'er-pill',
						x: pillX,
						y: (HEAD_H - PILL_H) / 2,
						width: pillWidth,
						height: PILL_H,
						rx: PILL_H / 2,
					}),
				);
				const pillLabel = svgEl('text', {
					class: pill.kind === 'last' ? 'er-pill-text er-pill-text-last' : 'er-pill-text',
					x: pillX + pillWidth / 2,
					y: HEAD_H / 2 + 4,
					'text-anchor': 'middle',
				});
				pillLabel.textContent = pill.text;
				pillGroup.appendChild(pillLabel);
				group.appendChild(pillGroup);
				pillX += pillWidth + 4;
			}

			columns.forEach((column, index) => {
				const rowY = HEAD_H + index * ROW_H;
				if (index % 2 === 1) {
					group.appendChild(svgEl('rect', { class: 'er-row-alt', x: 1, y: rowY, width: boxW - 2, height: ROW_H }));
				}
				const row = svgEl('g', { class: 'er-col' + (column.hidden ? ' er-col-hidden' : '') });

				// Tooltip of the row: name (type), its note, plus the PK/FK explanation.
				const lines = [`${column.name}${column.type ? ` (${column.type})` : ''}`];
				if (column.note) {
					lines.push(column.note);
				}
				if (column.pk) {
					lines.push(strings.diagramLegendPk);
				}
				if (column.fk) {
					const outgoing = diagram.edges.find((edge) => edge.fromTable === id && edge.fromColumn === column.name);
					const outgoingLabel = outgoing ? labelOf(outgoing.toTable) : '';
					lines.push(
						outgoing
							? `${strings.diagramLegendFk} ${outgoing.deferred ? '⇢' : '→'} ${outgoing.toColumn ? `${outgoingLabel}.${outgoing.toColumn}` : outgoingLabel}`
							: strings.diagramLegendFk,
					);
				}
				appendTitle(row, lines.join('\n'));

				// PK/FK icon (the same shapes as in the legend); PK wins for
				// bridge columns that are both.
				if (column.pk || column.fk) {
					const icon = iconPath(column.pk ? 'pk' : 'fk');
					icon.setAttribute('transform', `translate(11, ${rowY + (ROW_H - ICON_SIZE) / 2})`);
					row.appendChild(icon);
				}

				const side = sideOf(column);
				const typeText = truncate(side.text, side.font, side.max);
				const typeW = side.text ? measure(typeText, side.font) : 0;
				const nameEl = svgEl('text', {
					class: 'er-col-name' + (column.pk ? ' er-col-pk' : ''),
					x: COL_TEXT_X,
					y: rowY + 15,
				});
				nameEl.textContent = truncate(column.name, column.pk ? fonts.colPk : fonts.col, boxW - COL_TEXT_X - 12 - typeW - 10);
				row.appendChild(nameEl);

				if (side.text) {
					const typeEl = svgEl('text', {
						class: side.note ? 'er-col-type er-col-note' : 'er-col-type',
						x: boxW - 12,
						y: rowY + 15,
						'text-anchor': 'end',
					});
					typeEl.textContent = typeText;
					row.appendChild(typeEl);
				}
				group.appendChild(row);
			});
			if (more > 0) {
				// The columns that were left out, as one closing row.
				const rest = svgEl('text', { class: 'er-col-more', x: COL_TEXT_X, y: HEAD_H + columns.length * ROW_H + 15 });
				rest.textContent = moreText(more);
				group.appendChild(rest);
			}

			if (table.path) {
				group.addEventListener('click', () => onOpenTable(table.path));
				group.addEventListener('keydown', (event) => {
					if (event.key === 'Enter' || event.key === ' ') {
						event.preventDefault();
						onOpenTable(table.path);
					}
				});
			}
			group.addEventListener('mouseenter', () => highlight(id));
			group.addEventListener('mouseleave', () => highlight(null));

			tableGroups.set(id, group);
			content.appendChild(group);
		}

		// Highlight an individual edge under the pointer as well.
		for (const item of edgeItems) {
			item.group.addEventListener('mouseenter', () => {
				item.group.classList.add('er-hot');
				item.path.setAttribute('marker-end', 'url(#er-arrow-hot)');
			});
			item.group.addEventListener('mouseleave', () => {
				item.group.classList.remove('er-hot');
				item.path.setAttribute('marker-end', 'url(#er-arrow)');
			});
		}

		return { defs: buildDefs(), content, width, height, boxes, tableGroups, highlight };
	}

	// The diagram as a file of its own: a copy of the drawing in which everything
	// main.css says about its look stands as an attribute — outside the editor
	// there is neither that style sheet nor a theme variable to resolve.

	/** Canvas for the colours no pattern below reads (see parsePaint). */
	const colorCtx = /** @type {CanvasRenderingContext2D} */ (
		document.createElement('canvas').getContext('2d', { willReadFrequently: true })
	);

	/**
	 * A computed colour as `#rrggbb` plus opacity — the form every SVG reader
	 * knows. A theme colour mixed with `color-mix()` computes to
	 * `color(srgb r g b / a)`, which Inkscape and the Office programs do not
	 * read. `null` for no paint at all.
	 * @param {string} value
	 * @returns {{color: string, opacity: number} | null}
	 */
	function parsePaint(value) {
		if (!value || value === 'none') {
			return null;
		}
		/** @type {number[]} */
		let rgb;
		let alpha = 1;
		const legacy = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/i.exec(value);
		const modern = /^color\(srgb\s+([\d.e+-]+)\s+([\d.e+-]+)\s+([\d.e+-]+)(?:\s*\/\s*([\d.e+-]+)(%?))?\s*\)$/i.exec(value);
		const match = legacy || modern;
		if (match) {
			const factor = legacy ? 1 : 255;
			rgb = [match[1], match[2], match[3]].map((part) => Number(part) * factor);
			if (match[4] !== undefined) {
				alpha = Number(match[4]) / (match[5] ? 100 : 1);
			}
		} else {
			// Anything else the browser can paint: read it back from one pixel.
			colorCtx.clearRect(0, 0, 1, 1);
			colorCtx.fillStyle = value;
			colorCtx.fillRect(0, 0, 1, 1);
			const pixel = colorCtx.getImageData(0, 0, 1, 1).data;
			rgb = [pixel[0], pixel[1], pixel[2]];
			alpha = pixel[3] / 255;
		}
		if (!(alpha > 0)) {
			return null;
		}
		const hex = rgb.map((part) => Math.min(255, Math.max(0, Math.round(part))).toString(16).padStart(2, '0')).join('');
		return { color: `#${hex}`, opacity: Math.round(Math.min(1, alpha) * 1000) / 1000 };
	}

	/**
	 * Writes a fill or a stroke as attributes.
	 * @param {SVGElement} target
	 * @param {'fill' | 'stroke'} property
	 * @param {string} value Computed value.
	 * @returns {boolean} Whether there is anything to paint.
	 */
	function writePaint(target, property, value) {
		const paint = parsePaint(value);
		if (!paint) {
			// No stroke is what SVG assumes anyway; no fill has to be said.
			if (property === 'fill') {
				target.setAttribute('fill', 'none');
			}
			return false;
		}
		target.setAttribute(property, paint.color);
		if (paint.opacity < 1) {
			target.setAttribute(`${property}-opacity`, String(paint.opacity));
		}
		return true;
	}

	const SHAPE_TAGS = new Set(['rect', 'path', 'circle', 'ellipse', 'line', 'polygon', 'polyline']);
	/** What only the live diagram needs: classes (the style sheet stays behind) and everything about operating it. */
	const LIVE_ONLY_ATTRIBUTES = new Set(['class', 'style', 'tabindex', 'role', 'aria-label']);
	/** Groups whose opacity says where the pointer is, not what the diagram looks like. */
	const POINTER_STATE_CLASSES = ['er-table', 'er-edge-group'];

	/**
	 * The copy of a node of the live diagram for the file, or `null` for what
	 * does not belong there.
	 * @param {Node} live
	 * @returns {Node | null}
	 */
	function exportNode(live) {
		if (live.nodeType === Node.TEXT_NODE) {
			return document.createTextNode(live.textContent || '');
		}
		if (live.nodeType !== Node.ELEMENT_NODE) {
			return null;
		}
		const element = /** @type {SVGElement} */ (live);
		// The wide hover twin of an edge and the arrowhead of a highlighted one.
		if (element.classList.contains('er-edge-hit') || element.id === 'er-arrow-hot') {
			return null;
		}
		const tag = element.tagName.toLowerCase();
		const copy = svgEl(tag);
		for (const attribute of Array.from(element.attributes)) {
			if (!LIVE_ONLY_ATTRIBUTES.has(attribute.name)) {
				copy.setAttribute(attribute.name, attribute.value);
			}
		}
		if (copy.hasAttribute('marker-end')) {
			copy.setAttribute('marker-end', 'url(#er-arrow)');
		}
		if (tag === 'title') {
			// The tooltip of a box ends with "click to open" — true in the editor only.
			const owner = element.parentElement;
			copy.textContent =
				owner && owner.classList.contains('er-table') ? owner.getAttribute('aria-label') || '' : element.textContent;
			return copy;
		}

		const style = getComputedStyle(element);
		const isText = tag === 'text';
		if (isText || SHAPE_TAGS.has(tag)) {
			writePaint(copy, 'fill', style.fill);
			if (writePaint(copy, 'stroke', style.stroke)) {
				copy.setAttribute('stroke-width', String(parseFloat(style.strokeWidth) || 1));
				if (style.strokeLinecap && style.strokeLinecap !== 'butt') {
					copy.setAttribute('stroke-linecap', style.strokeLinecap);
				}
				if (style.strokeLinejoin && style.strokeLinejoin !== 'miter') {
					copy.setAttribute('stroke-linejoin', style.strokeLinejoin);
				}
				// The dashes of a foreign key that is filled in afterwards.
				if (style.strokeDasharray && style.strokeDasharray !== 'none') {
					copy.setAttribute('stroke-dasharray', style.strokeDasharray.replace(/px/g, ''));
				}
				if (isText && style.paintOrder && style.paintOrder !== 'normal') {
					copy.setAttribute('paint-order', style.paintOrder);
				}
			}
		}
		if (isText) {
			// A generic family at the end: the editor's font may not exist where the file is opened.
			const family = style.fontFamily || 'sans-serif';
			copy.setAttribute('font-family', /(^|,\s*)(sans-serif|serif|monospace)\s*$/.test(family) ? family : `${family}, sans-serif`);
			copy.setAttribute('font-size', String(parseFloat(style.fontSize) || 12));
			if (style.fontWeight && style.fontWeight !== '400' && style.fontWeight !== 'normal') {
				copy.setAttribute('font-weight', style.fontWeight);
			}
			if (style.fontStyle && style.fontStyle !== 'normal') {
				copy.setAttribute('font-style', style.fontStyle);
			}
			if (style.letterSpacing && style.letterSpacing !== 'normal') {
				copy.setAttribute('letter-spacing', String(parseFloat(style.letterSpacing) || 0));
			}
		}
		const opacity = Number(style.opacity);
		if (opacity < 1 && !POINTER_STATE_CLASSES.some((name) => element.classList.contains(name))) {
			copy.setAttribute('opacity', String(opacity));
		}

		for (const child of Array.from(element.childNodes)) {
			const childCopy = exportNode(child);
			if (childCopy) {
				copy.appendChild(childCopy);
			}
		}
		return copy;
	}

	/**
	 * The drawn diagram as the text of a self-contained SVG file, at its natural
	 * size and on the editor's background. The scene has to be in the document:
	 * the colours are read from what the browser computed for it.
	 * @param {{defs: SVGElement, content: SVGElement, width: number, height: number}} scene
	 */
	function sceneAsSvg(scene) {
		const root = svgEl('svg', {
			width: scene.width,
			height: scene.height,
			viewBox: `0 0 ${scene.width} ${scene.height}`,
		});
		const background = parsePaint(getComputedStyle(document.body).backgroundColor);
		if (background) {
			root.appendChild(svgEl('rect', { width: scene.width, height: scene.height, fill: background.color }));
		}
		const defs = exportNode(scene.defs);
		if (defs) {
			root.appendChild(defs);
		}
		const content = /** @type {SVGElement | null} */ (exportNode(scene.content));
		if (content) {
			// Where the view happens to stand is not part of the picture.
			content.removeAttribute('transform');
			root.appendChild(content);
		}
		return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(root)}\n`;
	}

	/**
	 * A value held inside a range; a range that is empty collapses to its lower end.
	 * @param {number} value @param {number} low @param {number} high
	 */
	function clamp(value, low, high) {
		return Math.min(Math.max(value, low), Math.max(low, high));
	}

	/**
	 * Draws the complete diagram and returns the finished element for the tab
	 * content: a bar with the legend and the controls, and below it the view —
	 * a window onto the drawing that can be moved and zoomed.
	 *
	 * Where the view stands lives in `options.view`, which the caller keeps: the
	 * tab is rebuilt whenever the extension host sends new data, and the view
	 * must not jump back each time.
	 * @param {ProjectDiagram} diagram
	 * @param {DiagramOptions} options
	 */
	function renderErDiagram(diagram, options) {
		const { strings } = options;
		const view = options.view || { scale: 1, tx: 0, ty: 0, fitted: true, allColumns: false };

		const wrap = document.createElement('div');
		wrap.className = 'er-wrap';

		// --- Bar: legend on the left, controls on the right ---
		const bar = document.createElement('div');
		bar.className = 'er-bar';
		const legend = document.createElement('div');
		legend.className = 'er-legend';
		/**
		 * One legend entry: the icon of the rows plus what it stands for.
		 * @param {'pk' | 'fk'} kind
		 * @param {string} text
		 */
		const legendItem = (kind, text) => {
			const item = document.createElement('span');
			item.className = 'er-legend-item';
			const icon = svgEl('svg', { class: 'er-legend-icon', width: 14, height: 14, viewBox: `0 0 ${ICON_SIZE} ${ICON_SIZE}` });
			icon.setAttribute('aria-hidden', 'true');
			icon.appendChild(iconPath(kind));
			item.appendChild(icon);
			const label = document.createElement('span');
			label.textContent = text;
			item.appendChild(label);
			return item;
		};
		legend.appendChild(legendItem('pk', strings.diagramLegendPk));
		legend.appendChild(legendItem('fk', strings.diagramLegendFk));
		const hint = document.createElement('span');
		hint.className = 'er-legend-hint';
		hint.textContent = `${strings.diagramOpenHint} · ${strings.diagramMoveHint}`;
		legend.appendChild(hint);
		bar.appendChild(legend);

		const controls = document.createElement('div');
		controls.className = 'er-controls';
		/**
		 * A button of the bar: a codicon, a text, or both.
		 * @param {{icon?: string, text?: string, title: string, onClick: () => void}} config
		 */
		const tool = (config) => {
			const button = document.createElement('button');
			button.type = 'button';
			button.className = 'er-tool';
			button.title = config.title;
			button.setAttribute('aria-label', config.title);
			if (config.icon) {
				const icon = document.createElement('i');
				icon.className = `codicon codicon-${config.icon}`;
				icon.setAttribute('aria-hidden', 'true');
				button.appendChild(icon);
			}
			if (config.text !== undefined) {
				const label = document.createElement('span');
				label.textContent = config.text;
				button.appendChild(label);
			}
			button.addEventListener('click', config.onClick);
			return button;
		};

		const columnsToggle = tool({
			icon: 'list-flat',
			text: strings.diagramAllColumns,
			title: strings.diagramAllColumnsTitle,
			onClick: () => {
				view.allColumns = !view.allColumns;
				rebuild();
				place();
			},
		});
		const zoomOut = tool({ icon: 'zoom-out', title: strings.diagramZoomOut, onClick: () => zoomTo(view.scale / ZOOM_STEP) });
		const level = tool({ text: '100 %', title: strings.diagramZoomReset, onClick: () => zoomTo(1) });
		level.classList.add('er-tool-level');
		const levelText = /** @type {HTMLElement} */ (level.lastElementChild);
		const zoomIn = tool({ icon: 'zoom-in', title: strings.diagramZoomIn, onClick: () => zoomTo(view.scale * ZOOM_STEP) });
		const fitButton = tool({ icon: 'screen-full', title: strings.diagramFit, onClick: () => fit() });
		const zoomGroup = document.createElement('div');
		zoomGroup.className = 'er-tool-group';
		zoomGroup.append(zoomOut, level, zoomIn, fitButton);
		const exportButton = tool({
			icon: 'export',
			text: 'SVG',
			title: strings.diagramExport,
			onClick: () => {
				// Without a highlight: the file shows the diagram, not where the pointer last was.
				scene.highlight(null);
				options.onExport(sceneAsSvg(scene));
			},
		});
		controls.append(columnsToggle, zoomGroup, exportButton);
		bar.appendChild(controls);
		wrap.appendChild(bar);

		// --- The view ---
		const viewport = document.createElement('div');
		viewport.className = 'er-viewport';
		viewport.tabIndex = 0;
		viewport.setAttribute('role', 'group');
		viewport.setAttribute('aria-label', strings.diagramViewLabel);
		const svg = svgEl('svg', { class: 'er-svg', width: '100%', height: '100%' });
		viewport.appendChild(svg);
		wrap.appendChild(viewport);

		/** @type {ReturnType<typeof buildScene>} */
		let scene;
		/** Lays out and draws anew — after the choice of columns changed. */
		function rebuild() {
			svg.textContent = '';
			scene = buildScene(diagram, options, view.allColumns);
			svg.appendChild(scene.defs);
			svg.appendChild(scene.content);
			columnsToggle.setAttribute('aria-pressed', String(view.allColumns));
			for (const [label, group] of scene.tableGroups) {
				// Reached with the keyboard, a box outside the view comes into it.
				// Not on a click: that opens the table, and the view should stay.
				group.addEventListener('focus', () => {
					if (group.matches(':focus-visible')) {
						reveal(label);
					}
				});
			}
		}

		/** Writes the view to the drawing, after pulling it back if the diagram left the window. */
		function apply() {
			const vw = viewport.clientWidth;
			const vh = viewport.clientHeight;
			if (vw > 0 && vh > 0) {
				view.tx = clamp(view.tx, KEEP_VISIBLE - scene.width * view.scale, vw - KEEP_VISIBLE);
				view.ty = clamp(view.ty, KEEP_VISIBLE - scene.height * view.scale, vh - KEEP_VISIBLE);
			}
			scene.content.setAttribute(
				'transform',
				`translate(${Math.round(view.tx * 100) / 100} ${Math.round(view.ty * 100) / 100}) scale(${view.scale})`,
			);
			levelText.textContent = `${Math.round(view.scale * 100)} %`;
			zoomOut.disabled = view.scale <= MIN_SCALE;
			zoomIn.disabled = view.scale >= MAX_SCALE;
			fitButton.setAttribute('aria-pressed', String(view.fitted));
		}

		/** Shows the whole diagram: scaled down as far as needed, never up, centred sideways. */
		function fit() {
			const vw = viewport.clientWidth;
			const vh = viewport.clientHeight;
			view.fitted = true;
			if (vw <= 0 || vh <= 0) {
				// Not on screen yet: the size observer below comes back to it.
				return;
			}
			view.scale = clamp(Math.min(vw / scene.width, vh / scene.height, 1), MIN_SCALE, 1);
			view.tx = Math.max(0, (vw - scene.width * view.scale) / 2);
			view.ty = 0;
			apply();
		}

		/** The view as the user left it — or fitted again, as long as they never moved it. */
		function place() {
			if (view.fitted) {
				fit();
			} else {
				apply();
			}
		}

		/**
		 * Zooms to `scale`, keeping the point of the drawing under (`x`, `y`) of
		 * the window where it is — the centre of the window by default.
		 * @param {number} scale @param {number} [x] @param {number} [y]
		 */
		function zoomTo(scale, x, y) {
			const next = clamp(scale, MIN_SCALE, MAX_SCALE);
			const px = x === undefined ? viewport.clientWidth / 2 : x;
			const py = y === undefined ? viewport.clientHeight / 2 : y;
			view.tx = px - ((px - view.tx) / view.scale) * next;
			view.ty = py - ((py - view.ty) / view.scale) * next;
			view.scale = next;
			view.fitted = false;
			apply();
		}

		/** @param {number} dx @param {number} dy */
		function panBy(dx, dy) {
			view.tx += dx;
			view.ty += dy;
			view.fitted = false;
			apply();
		}

		/** Moves the view just far enough for a box to be inside it. @param {string} label The id of the box. */
		function reveal(label) {
			const box = scene.boxes.get(label);
			if (!box) {
				return;
			}
			const margin = 12;
			const left = view.tx + box.x * view.scale;
			const top = view.ty + box.y * view.scale;
			const right = left + box.width * view.scale;
			const bottom = top + box.height * view.scale;
			// The near edge wins where a box is larger than the window.
			const dx = left < margin ? margin - left : Math.min(0, Math.max(viewport.clientWidth - margin - right, margin - left));
			const dy = top < margin ? margin - top : Math.min(0, Math.max(viewport.clientHeight - margin - bottom, margin - top));
			if (dx !== 0 || dy !== 0) {
				panBy(dx, dy);
			}
		}

		// --- Wheel: with Ctrl (which is also what a pinch on a trackpad sends)
		// it zooms at the pointer, without it moves the view — a plain wheel
		// that zoomed would take two-finger scrolling away.
		viewport.addEventListener(
			'wheel',
			(event) => {
				event.preventDefault();
				// Line-wise deltas (some mice) in pixels.
				const unit = event.deltaMode === 1 ? 16 : 1;
				if (event.ctrlKey || event.metaKey) {
					const rect = viewport.getBoundingClientRect();
					zoomTo(view.scale * Math.exp(-event.deltaY * unit * 0.002), event.clientX - rect.left, event.clientY - rect.top);
				} else if (event.shiftKey && event.deltaX === 0) {
					panBy(-event.deltaY * unit, 0);
				} else {
					panBy(-event.deltaX * unit, -event.deltaY * unit);
				}
			},
			{ passive: false },
		);

		// --- Drag: moves the view, also when it starts on a box. Only past a
		// few pixels, so a click with an unsteady hand still opens the table.
		/** @type {{id: number, x: number, y: number, moved: boolean} | null} */
		let drag = null;
		let swallowClick = false;
		viewport.addEventListener('pointerdown', (event) => {
			if (event.button === 0) {
				drag = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
			}
		});
		viewport.addEventListener('pointermove', (event) => {
			if (!drag || event.pointerId !== drag.id) {
				return;
			}
			const dx = event.clientX - drag.x;
			const dy = event.clientY - drag.y;
			if (!drag.moved) {
				if (Math.hypot(dx, dy) < DRAG_THRESHOLD) {
					return;
				}
				drag.moved = true;
				viewport.setPointerCapture(event.pointerId);
				viewport.classList.add('er-panning');
			}
			drag.x = event.clientX;
			drag.y = event.clientY;
			panBy(dx, dy);
		});
		/** @param {PointerEvent} event */
		const endDrag = (event) => {
			if (!drag || event.pointerId !== drag.id) {
				return;
			}
			if (drag.moved) {
				viewport.classList.remove('er-panning');
				// The click that follows the release belongs to the drag. One that
				// never comes (released outside the view) must not cost the next
				// real click, hence the timer.
				swallowClick = true;
				window.setTimeout(() => {
					swallowClick = false;
				}, 0);
			}
			drag = null;
		};
		viewport.addEventListener('pointerup', endDrag);
		viewport.addEventListener('pointercancel', endDrag);
		viewport.addEventListener(
			'click',
			(event) => {
				if (swallowClick) {
					swallowClick = false;
					event.stopPropagation();
					event.preventDefault();
				}
			},
			true,
		);

		// --- Keys, for the view itself and for a box in it ---
		viewport.addEventListener('keydown', (event) => {
			if (event.ctrlKey || event.metaKey || event.altKey) {
				return;
			}
			const step = event.shiftKey ? 240 : 48;
			switch (event.key) {
				case '+':
				case '=':
					zoomTo(view.scale * ZOOM_STEP);
					break;
				case '-':
				case '_':
					zoomTo(view.scale / ZOOM_STEP);
					break;
				case '0':
					zoomTo(1);
					break;
				case 'f':
				case 'F':
					fit();
					break;
				// An arrow moves the window over the drawing, so the drawing goes the other way.
				case 'ArrowLeft':
					panBy(step, 0);
					break;
				case 'ArrowRight':
					panBy(-step, 0);
					break;
				case 'ArrowUp':
					panBy(0, step);
					break;
				case 'ArrowDown':
					panBy(0, -step);
					break;
				default:
					return;
			}
			event.preventDefault();
		});

		rebuild();
		apply();
		// The element is not in the document yet, so it has no size: the observer
		// reports the first one, and every later one (panel resized, split view).
		if (typeof ResizeObserver === 'function') {
			new ResizeObserver(place).observe(viewport);
		}

		return wrap;
	}

	// @ts-ignore — deliberately exposed as a global module for project.js and chain.js (webviews are unbundled).
	window.DatenschmiedeDiagram = { renderErDiagram };
})();
