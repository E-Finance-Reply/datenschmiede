/**
 * What the two notebook mappings share (generator/notebookCells.ts for `.tdgen`,
 * filegen/notebookCells.ts for `.filegen`): how a method body sits beneath its
 * fixed signature in a cell, how the heading cell carries name and description,
 * and where cells end up that the user added. Deliberately vscode-free.
 */

/** Indents a method body for display beneath its signature in the cell. */
export function indentBody(body: string): string {
	return (body || 'pass')
		.split('\n')
		.map((line) => (line.trim() === '' ? line : `    ${line}`))
		.join('\n');
}

/** Removes the indentation of a function body again (counterpart to indentBody). */
function dedentBody(text: string): string {
	return text
		.split('\n')
		.map((line) => (line.startsWith('    ') ? line.slice(4) : line.startsWith('\t') ? line.slice(1) : line))
		.join('\n');
}

/**
 * Extracts the body from a method cell: if the cell starts with
 * `def <method>(`, everything after it counts (dedented) as the body; otherwise
 * the whole cell is the body (the canonical signature is restored the next time
 * the file is opened).
 */
export function extractMethodBody(method: string, cellText: string): string {
	const lines = cellText.split('\n');
	let firstIndex = 0;
	while (firstIndex < lines.length && lines[firstIndex].trim() === '') {
		firstIndex++;
	}
	const normalize = (body: string) => {
		const trimmed = body.replace(/\s+$/, '');
		// Empty cells are rendered as `pass` (indentBody) — normalize them back
		// to empty when reading, so the file stays stable.
		return trimmed.trim() === 'pass' ? '' : trimmed;
	};
	if (firstIndex < lines.length && new RegExp(`^def\\s+${method}\\s*\\(`).test(lines[firstIndex].trim())) {
		return normalize(dedentBody(lines.slice(firstIndex + 1).join('\n')));
	}
	return normalize(cellText);
}

/** The heading cell: `# <name>`, with the description below it when there is one. */
export function headerCellText(name: string, description: string): string {
	return description.trim() ? `# ${name.trim()}\n\n${description.trim()}` : `# ${name.trim()}`;
}

/**
 * Reads the heading cell back. Without a `# ` heading the whole cell is the
 * description and `name` is `null`: the caller keeps the previous name (the
 * background validation reports a missing name anyway).
 */
export function readHeaderCell(cellText: string): { name: string | null; description: string } {
	const lines = cellText.split('\n');
	const headingIndex = lines.findIndex((line) => line.trim().startsWith('# '));
	if (headingIndex < 0) {
		return { name: null, description: cellText.trim() };
	}
	return {
		name: lines[headingIndex].trim().replace(/^#\s+/, '').trim(),
		description: lines
			.slice(headingIndex + 1)
			.join('\n')
			.trim(),
	};
}

/** A cell the user added, as it is kept in the scratch cell: code as it is, markdown as comment lines. */
export function extraCellText(kind: 'markdown' | 'code', value: string): string {
	return kind === 'markdown' ? value.replace(/^/gm, '# ') : value;
}

/**
 * The scratch content to save: the scratch cell itself, followed by every cell
 * the user added — nothing typed into a notebook is lost on save. The marker
 * line is file content and stays German.
 */
export function scratchWithExtras(scratch: string, extras: string[]): string {
	return [scratch, ...extras.map((extra) => `# --- zusätzliche Zelle ---\n${extra}`)].filter((part) => part.trim()).join('\n\n');
}
