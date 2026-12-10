import * as vscode from 'vscode';
import { parseTableText } from '../toml';
import { runTablePreview } from '../preview';
import { Table, outputExtension } from '../model';
import { setPreviewContent } from '../previewDocument';
import { customFormatName, isCustomFormat } from '../../filegen/model';
import { setAsTable } from '../../setop/model';
import { runSetPreview } from '../../setop/preview';
import { parseSetText } from '../../setop/toml';
import { tableLabel, toFileGeneratorOptions } from '../../workspace/items';
import { WorkspaceIndex } from '../../workspaceIndex';

/**
 * "Preview File" command (play button in the title bar of the table editor and
 * of the set operation editor, mirroring the run button of the project editor).
 *
 * Generates 20 records with the table's current configuration and opens the
 * resulting file as a read-only document (see table/previewDocument.ts) — the
 * real thing the run would write, for every text file type, so it can be read,
 * searched and copied with the normal editor instead of a dialog. Nothing is
 * written to disk. For a set operation (`.tdset`) the tables it combines are
 * generated that way and the file of their result is shown (see
 * setop/preview.ts).
 *
 * Which file is meant is resolved in three steps, so the one command covers
 * both the button and the Command Palette: an explicitly passed resource (the
 * title bar hands one over), otherwise the editor in front, otherwise the user
 * is asked — with a single such file in the workspace that question is skipped
 * too.
 */
export async function previewFileCommand(
	context: vscode.ExtensionContext,
	index: WorkspaceIndex,
	resource?: vscode.Uri,
): Promise<void> {
	const uri = resource ?? activeTableUri() ?? (await pickTable(index));
	if (!uri) {
		return;
	}

	const document = await vscode.workspace.openTextDocument(uri);
	const isSet = isSetFile(uri);
	// What is written, as a table: for a set operation its result (the column
	// types do not matter here — only the name and the output settings do).
	let table: Table;
	try {
		table = isSet ? setAsTable(parseSetText(document.getText())) : parseTableText(document.getText());
	} catch {
		void vscode.window.showErrorMessage(
			isSet
				? vscode.l10n.t('This .tdset file contains invalid TOML — fix it before generating a preview.')
				: vscode.l10n.t('This .td file contains invalid TOML — fix it before generating a preview.'),
		);
		return;
	}
	const format = (table.output.format || 'csv').trim().toLowerCase();

	if (format === 'temp') {
		// A temporary table writes no file, so there is nothing to preview.
		void vscode.window.showWarningMessage(
			isSet
				? vscode.l10n.t('This set operation is temporary — it writes no file.')
				: vscode.l10n.t('This table is temporary — it generates records but writes no file.'),
		);
		return;
	}

	const result = isSet ? await runSetPreview(context, document) : await runTablePreview(context, document);
	if (!result) {
		// The preview already reported the problem.
		return;
	}
	if (typeof result.text !== 'string') {
		// Binary formats (Excel, a file generator returning bytes) have nothing
		// readable to put in a text editor.
		void vscode.window.showWarningMessage(
			vscode.l10n.t('"{0}" writes a binary file, which cannot be previewed as text.', format.toUpperCase()),
		);
		return;
	}

	// A virtual, read-only document rather than an untitled one: a preview is
	// throwaway, and an untitled editor would ask whether to save it on closing
	// (see table/previewDocument.ts).
	const previewUri = setPreviewContent(await previewFileName(table, format, index), result.text);
	const preview = await vscode.workspace.openTextDocument(previewUri);
	await vscode.languages.setTextDocumentLanguage(preview, previewLanguage(format));
	await vscode.window.showTextDocument(preview, { preview: false });
}

/**
 * Name of the preview tab: the table's logical name plus the extension the run
 * would really write (`.txt` for fixed length, the declared one for a custom
 * file generator) — so the preview announces what it is a preview *of*.
 */
async function previewFileName(table: Table, format: string, index: WorkspaceIndex): Promise<string> {
	const name = (table.schema.trim() ? `${table.schema.trim()}.` : '') + (table.name.trim() || 'preview');
	let extension = outputExtension(format);
	if (isCustomFormat(format)) {
		const options = toFileGeneratorOptions((await index.snapshot()).fileGenerators);
		extension = options.find((option) => option.name === customFormatName(format))?.extension ?? '';
	}
	return `${name}.${extension || 'txt'}`;
}

/** A `.tdset` file: the preview of a set operation rather than of a table. */
function isSetFile(uri: vscode.Uri): boolean {
	return uri.path.toLowerCase().endsWith('.tdset');
}

/** One entry of the table quick pick — carries the `.td` or `.tdset` file it stands for. */
interface TablePickItem extends vscode.QuickPickItem {
	uri: vscode.Uri;
}

/**
 * Asks which table or set operation of the workspace to preview — used when
 * the command is invoked without one in front (typically from the Command
 * Palette). Returns `undefined` when there is nothing to pick or the user
 * cancelled.
 */
async function pickTable(index: WorkspaceIndex): Promise<vscode.Uri | undefined> {
	// Read from the shared workspace index rather than scanning again — it
	// already holds every .td and .tdset including its parsed model.
	const { tables, sets } = await index.snapshot();
	if (tables.length + sets.length === 0) {
		void vscode.window.showErrorMessage(
			vscode.l10n.t('No table definition (.td) was found in this workspace.'),
		);
		return undefined;
	}
	if (tables.length + sets.length === 1) {
		return (tables[0] ?? sets[0]).uri;
	}

	const items: TablePickItem[] = tables.map((entry) => ({
		// A broken table still needs to be pickable — its path is the fallback
		// label, and previewing it reports the real problem.
		label: entry.table ? tableLabel(entry.table, entry.relativePath) : entry.relativePath,
		description: entry.relativePath,
		detail: entry.error
			? vscode.l10n.t('This .td file contains invalid TOML.')
			: // The file type decides what the preview produces, so it is worth
				// seeing before picking.
				vscode.l10n.t('File type: {0}', (entry.table?.output.format || 'csv').toUpperCase()),
		uri: entry.uri,
	}));
	for (const entry of sets) {
		items.push({
			label: entry.label,
			description: entry.relativePath,
			detail: entry.set
				? vscode.l10n.t('Set operation · File type: {0}', (entry.set.output.format || 'csv').toUpperCase())
				: vscode.l10n.t('This .tdset file contains invalid TOML.'),
			uri: entry.uri,
		});
	}

	const picked = await vscode.window.showQuickPick(items, {
		title: vscode.l10n.t('Preview File'),
		placeHolder: sets.length > 0 ? vscode.l10n.t('Select the table or set operation to preview') : vscode.l10n.t('Select the table to preview'),
		matchOnDescription: true,
	});
	return picked?.uri;
}

/** URI of the `.td` or `.tdset` file in the active editor, or `undefined`. */
function activeTableUri(): vscode.Uri | undefined {
	const previewable = (uri: vscode.Uri) => uri.path.endsWith('.td') || isSetFile(uri);
	const active = vscode.window.activeTextEditor?.document.uri;
	if (active && previewable(active)) {
		return active;
	}
	// A custom editor is not an active *text* editor — fall back to the tab.
	const tab = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
	if (tab && typeof tab === 'object' && 'uri' in tab) {
		const uri = (tab as { uri: vscode.Uri }).uri;
		if (previewable(uri)) {
			return uri;
		}
	}
	return undefined;
}

/**
 * Language mode of the preview editor, so the result gets syntax highlighting.
 * CSV and fixed length have no built-in language in VS Code — plain text keeps
 * them readable without pulling in an extension.
 */
function previewLanguage(format: string): string {
	if (isCustomFormat(format)) {
		// A file generator declares its extension, not a language — plain text
		// is the safe default for whatever it writes.
		return 'plaintext';
	}
	switch (format) {
		case 'json':
			return 'json';
		case 'xml':
			return 'xml';
		case 'sql':
			return 'sql';
		default:
			return 'plaintext';
	}
}
