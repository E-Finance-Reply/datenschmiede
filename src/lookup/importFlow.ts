import * as vscode from 'vscode';
import * as path from 'path';
import { decodeBytes, detectDelimiter, parseDelimited } from '../import/delimited';
import { WeightSource, guessWeightColumn, looksLikeHeader, recordsToLookup } from './import';
import { LookupList } from './model';

/**
 * The questions between a CSV file and the rows of a lookup list: which file,
 * whether its first line is a header, and where the weights come from. Used
 * by the lookup editor ("Import CSV…") and by the command that makes a new
 * list out of a file.
 */

/** Largest file read as a list — a lookup list is edited in a grid, row by row. */
const MAX_FILE_BYTES = 20 * 1024 * 1024;
/** Rows from which the user is asked before the grid is filled: it draws every one of them. */
const MANY_ROWS = 2000;

/** What the questions yield: the list's columns and rows, and the file they came from. */
export interface ImportedRows {
	file: vscode.Uri;
	columns: LookupList['columns'];
	rows: LookupList['rows'];
}

interface Choice<T> extends vscode.QuickPickItem {
	value: T;
}

/** Asks for the file, unless one is given. */
async function pickFile(defaultFolder: vscode.Uri | undefined): Promise<vscode.Uri | undefined> {
	const picked = await vscode.window.showOpenDialog({
		title: vscode.l10n.t('File with the values of the list'),
		canSelectMany: false,
		canSelectFiles: true,
		canSelectFolders: false,
		defaultUri: defaultFolder,
		filters: { [vscode.l10n.t('Delimited text')]: ['csv', 'tsv', 'txt'], [vscode.l10n.t('All files')]: ['*'] },
	});
	return picked?.[0];
}

/**
 * Reads a delimited file and asks how to take it as a list.
 *
 * @param file The file, if the caller already knows it (started on one in the explorer).
 * @param defaultFolder Where the file dialog starts otherwise.
 * @returns The rows, or `undefined` if the user backed out (or the file was no use, which this function has said).
 */
export async function askLookupImport(file: vscode.Uri | undefined, defaultFolder: vscode.Uri | undefined): Promise<ImportedRows | undefined> {
	const uri = file ?? (await pickFile(defaultFolder));
	if (!uri) {
		return undefined;
	}
	const name = path.posix.basename(uri.path);
	let bytes: Uint8Array;
	try {
		const stat = await vscode.workspace.fs.stat(uri);
		if (stat.size > MAX_FILE_BYTES) {
			void vscode.window.showErrorMessage(vscode.l10n.t('"{0}" is too large to become a lookup list.', name));
			return undefined;
		}
		bytes = await vscode.workspace.fs.readFile(uri);
	} catch (err) {
		void vscode.window.showErrorMessage(vscode.l10n.t('"{0}" could not be read: {1}', name, err instanceof Error ? err.message : String(err)));
		return undefined;
	}
	const { text } = decodeBytes(bytes);
	const records = parseDelimited(text, detectDelimiter(text));
	if (records.length === 0) {
		void vscode.window.showWarningMessage(vscode.l10n.t('"{0}" contains no rows.', name));
		return undefined;
	}

	// The likely answer comes first, so that Enter takes it.
	const headerGuess = looksLikeHeader(records);
	const preview = records[0].slice(0, 6).join(' · ');
	const headerChoices: Choice<boolean>[] = [
		{ value: true, label: vscode.l10n.t('The first row holds the column names'), description: preview },
		{ value: false, label: vscode.l10n.t('The first row is a value row like the others'), description: preview },
	];
	const header = await vscode.window.showQuickPick(headerGuess ? headerChoices : headerChoices.reverse(), {
		title: vscode.l10n.t('Import "{0}" (1/2)', name),
		placeHolder: vscode.l10n.t('What is the first row?'),
	});
	if (!header) {
		return undefined;
	}

	const names = header.value ? records[0] : null;
	const data = header.value ? records.slice(1) : records;
	const width = Math.max(0, ...records.map((row) => row.length));
	const weightGuess = guessWeightColumn(names, data);
	const weightChoices: Choice<WeightSource>[] = [
		{ value: { kind: 'equal' }, label: vscode.l10n.t('No weights: every row is equally likely') },
		...Array.from({ length: width }, (_unused, index): Choice<WeightSource> => ({
			value: { kind: 'column', index },
			label: vscode.l10n.t('Weights from column "{0}"', names?.[index]?.trim() || String(index + 1)),
			description: data
				.slice(0, 4)
				.map((row) => row[index] ?? '')
				.join(' · '),
		})),
		{ value: { kind: 'count' }, label: vscode.l10n.t('Count identical rows'), detail: vscode.l10n.t('Each different row once, weighted by how often it occurs in the file.') },
	];
	if (weightGuess !== null) {
		weightChoices.unshift(...weightChoices.splice(weightGuess + 1, 1));
	}
	const weights = await vscode.window.showQuickPick(weightChoices, {
		title: vscode.l10n.t('Import "{0}" (2/2)', name),
		placeHolder: vscode.l10n.t('Where do the weights come from?'),
	});
	if (!weights) {
		return undefined;
	}

	const built = recordsToLookup(records, header.value, weights.value);
	if (built.rows.length > MANY_ROWS) {
		const proceed = vscode.l10n.t('Import');
		const choice = await vscode.window.showWarningMessage(
			vscode.l10n.t('"{0}" has {1} rows. A lookup list of that size is slow to edit.', name, built.rows.length),
			{ modal: true },
			proceed,
		);
		if (choice !== proceed) {
			return undefined;
		}
	}
	return { file: uri, columns: built.columns, rows: built.rows };
}
