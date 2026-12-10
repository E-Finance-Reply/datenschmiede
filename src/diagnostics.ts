import * as vscode from 'vscode';
import { PythonCodeChecks } from './pythonCodeChecks';
import { prepareCodeChecks } from './workspace/codeChecks';
import { Finding } from './workspace/findings';
import { validateWorkspace } from './workspace/validate';
import { WorkspaceIndex } from './workspaceIndex';

/**
 * Workspace-wide background validation: validates *all* `.td`, `.tdproject`,
 * `.lkp`, `.tdgen`, `.filegen` and `.tdchain` files of the workspace and reports problems in the
 * Problems view — including files that are not open in any editor. The webviews
 * still surface the same rules inline on the respective field.
 *
 * What is checked lives in src/workspace (validate.ts, codeChecks.ts), without
 * VS Code, so the command line reports the same findings; here they become
 * diagnostics. Nothing is read here directly either: the shared workspace index
 * (src/workspaceIndex.ts) supplies raw text and parsed models for all files and
 * reports (debounced) every change — from file changes on disk through typing
 * in open editors to closing an editor.
 */
export class WorkspaceDiagnostics implements vscode.Disposable {
	public static register(context: vscode.ExtensionContext, index: WorkspaceIndex): vscode.Disposable {
		return new WorkspaceDiagnostics(context, index);
	}

	private readonly collection = vscode.languages.createDiagnosticCollection('datenschmiede');
	private readonly changeSub: vscode.Disposable;
	/** Reentrancy guard: while a scan is running, at most one further scan is queued. */
	private refreshing = false;
	private refreshQueued = false;
	private readonly pythonChecks: PythonCodeChecks;

	constructor(
		context: vscode.ExtensionContext,
		private readonly index: WorkspaceIndex,
	) {
		this.pythonChecks = new PythonCodeChecks(context);
		this.changeSub = index.onDidChange(() => void this.refreshAll());
		// Initial scan right on activation.
		void this.refreshAll();
	}

	public dispose(): void {
		this.collection.dispose();
		this.changeSub.dispose();
	}

	/** Re-validates the entire workspace and replaces the diagnostic collection wholesale. */
	private async refreshAll(): Promise<void> {
		if (this.refreshing) {
			this.refreshQueued = true;
			return;
		}
		this.refreshing = true;
		try {
			const snapshot = await this.index.snapshot();
			const findings = validateWorkspace(snapshot);

			// Python checks of the code cells (batched into a single Python
			// invocation): syntax errors per .tdgen and .filegen plus each
			// generator's own validate check for every column that uses it —
			// appended to the findings already collected for the respective file.
			const codeChecks = prepareCodeChecks(snapshot);
			if (codeChecks) {
				const result = await this.pythonChecks.run(codeChecks.payloadJson);
				if (result) {
					codeChecks.apply(result, findings);
				}
			}

			const results: [vscode.Uri, vscode.Diagnostic[]][] = [];
			for (const entry of [
				...snapshot.tables,
				...snapshot.generators,
				...snapshot.fileGenerators,
				...snapshot.lookups,
				...snapshot.chains,
				...snapshot.projects,
			]) {
				results.push([entry.uri, (findings.get(entry) ?? []).map(toDiagnostic)]);
			}

			// Full replacement: also drops entries for files that were deleted.
			this.collection.clear();
			this.collection.set(results);
		} finally {
			this.refreshing = false;
			if (this.refreshQueued) {
				this.refreshQueued = false;
				void this.refreshAll();
			}
		}
	}
}

/** A finding as a diagnostic tagged with this extension's source and the rule code. */
function toDiagnostic(finding: Finding): vscode.Diagnostic {
	const diagnostic = new vscode.Diagnostic(
		new vscode.Range(finding.line, finding.column, finding.line, finding.endColumn),
		finding.message,
		finding.warning ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Error,
	);
	diagnostic.source = 'Datenschmiede';
	diagnostic.code = finding.code;
	return diagnostic;
}
