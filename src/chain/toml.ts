import { Chain, ChainStep } from './model';
import { fkConditionLine, toFkConditions } from '../table/toml';
import { parseToml, subTable, toStr, tomlString } from '../tomlUtil';

/** Parses the TOML text of a .tdchain file into our chain model. */
export function parseChainText(text: string): Chain {
	if (!text.trim()) {
		return { name: '', description: '', steps: [] };
	}
	const data = parseToml(text);
	return {
		name: toStr(data.name),
		description: toStr(data.description),
		// Every `[[steps]]` block is kept, an empty one included: the Problems
		// view finds a step's line by its position in the text (see findStepLines).
		steps: toChainSteps(data.steps),
	};
}

/**
 * Reads the steps of a chain: a list of tables, each with what joins it to the
 * step before and what its record has to meet. Lenient with what was written
 * by hand — anything that is no step becomes an empty one, so that positions
 * stay what they are in the text.
 */
export function toChainSteps(raw: unknown): ChainStep[] {
	return (Array.isArray(raw) ? raw : []).map((rawStep): ChainStep => {
		const step = subTable(rawStep);
		const link = subTable(step.link);
		const linkTable = toStr(link.table).trim();
		const linkColumn = toStr(link.column).trim();
		return {
			table: toStr(step.table).trim(),
			...(linkTable || linkColumn ? { link: { table: linkTable, column: linkColumn } } : {}),
			conditions: toFkConditions(step.conditions),
		};
	});
}

/**
 * The lines of the steps of a chain, one block per step under `header`: the
 * step's table first, then what joins it to the step before, then what its
 * record has to meet. The conditions are written like those of a foreign key,
 * one per line, so that changing one shows as one line of a diff.
 */
export function chainStepLines(steps: ChainStep[], header: string): string[] {
	const lines: string[] = [];
	for (const step of steps ?? []) {
		lines.push('');
		lines.push(header);
		lines.push(`table = ${tomlString(step.table ?? '')}`);
		const linkTable = (step.link?.table ?? '').trim();
		const linkColumn = (step.link?.column ?? '').trim();
		if (linkTable || linkColumn) {
			lines.push(`link = { table = ${JSON.stringify(linkTable)}, column = ${JSON.stringify(linkColumn)} }`);
		}
		const conditions = Array.isArray(step.conditions) ? step.conditions : [];
		if (conditions.length > 0) {
			lines.push('conditions = [');
			lines.push(...conditions.map(fkConditionLine));
			lines.push(']');
		}
	}
	return lines;
}

/**
 * Writes our chain model as TOML text — like toml.ts#serializeTable this
 * deliberately emits a lean, fixed format instead of smol-toml's generic output.
 */
export function serializeChain(chain: Chain): string {
	const lines: string[] = [];
	lines.push('# Datenschmiede Verknüpfungskette');
	lines.push(`name = ${tomlString(chain.name ?? '')}`);
	lines.push(`description = ${tomlString(chain.description ?? '')}`);
	lines.push(...chainStepLines(chain.steps, '[[steps]]'));
	lines.push('');
	return lines.join('\n');
}

/**
 * 0-based line of every `[[steps]]` marker, in text order — which is the order
 * of `Chain.steps`, since parseChainText keeps every block.
 */
export function findStepLines(text: string): number[] {
	const result: number[] = [];
	text.split('\n').forEach((line, index) => {
		if (/^\s*\[\[steps\]\]/.test(line)) {
			result.push(index);
		}
	});
	return result;
}
