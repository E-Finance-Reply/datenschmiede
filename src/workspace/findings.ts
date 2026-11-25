import { ParseError } from '../tomlUtil';
import { WorkspaceItem } from './items';

/**
 * A problem found in a workspace file, with its place in the raw text — what
 * the Problems view shows as a diagnostic and the command line prints as
 * `path:line:column`.
 */
export interface Finding {
	/** 0-based line in the raw text. */
	line: number;
	/** 0-based column the finding starts at. */
	column: number;
	/** 0-based column it ends at: the end of the line. */
	endColumn: number;
	message: string;
	/** Rule code, e.g. `fk-table-not-found`. */
	code: string;
	/** A warning leaves the file usable; an error does not. */
	warning: boolean;
}

/** The findings of every checked file, by its item (see WorkspaceItems). */
export type WorkspaceFindings = Map<WorkspaceItem, Finding[]>;

/** A finding on a whole line of the raw text (clamped to the lines there are). */
export function lineFinding(lines: string[], line: number, message: string, code: string, warning: boolean): Finding {
	const index = Math.min(Math.max(0, line), Math.max(0, lines.length - 1));
	return { line: index, column: 0, endColumn: lines[index]?.length ?? 0, message, code, warning };
}

/** A syntax error (broken TOML/CSV) at its position — nothing for an error that names none. */
export function parseErrorFindings(err: ParseError, lines: string[]): Finding[] {
	if (err.line === undefined || err.column === undefined) {
		return [];
	}
	const line = Math.min(Math.max(0, err.line - 1), Math.max(0, lines.length - 1));
	const lineText = lines[line] ?? '';
	const column = Math.min(Math.max(0, err.column - 1), lineText.length);
	return [{ line, column, endColumn: lineText.length, message: err.rawMessage, code: 'parse-error', warning: false }];
}

/** Adds findings to those already collected for a file. */
export function addFindings(all: WorkspaceFindings, item: WorkspaceItem, findings: Finding[]): void {
	const list = all.get(item);
	if (list) {
		list.push(...findings);
	} else {
		all.set(item, [...findings]);
	}
}
