/**
 * The call of the command line for a project, as text to paste into a
 * terminal or a pipeline — what the command "Copy Command Line" of the editor
 * puts on the clipboard.
 */

/**
 * Quotes an argument for the shells of a platform. On Windows a path cannot
 * hold a double quote, so double quotes do for PowerShell and cmd alike;
 * elsewhere single quotes keep everything literal, and one inside the value is
 * written as `'\''`.
 */
export function quoteArgument(value: string, platform: NodeJS.Platform): string {
	if (/^[A-Za-z0-9_\-./\\:]+$/.test(value)) {
		return value;
	}
	return platform === 'win32' ? `"${value}"` : `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * `node <cli> run <project> --root <folder>`: the run of one project.
 *
 * @param cliPath Path of `dist/cli.js` inside the installed extension.
 * @param rootPath Workspace folder of the project, if it lies in one: named, so
 * the call does not depend on where it is made from.
 */
export function runCommandLine(cliPath: string, projectPath: string, rootPath: string | undefined, platform: NodeJS.Platform): string {
	const parts = ['node', quoteArgument(cliPath, platform), 'run', quoteArgument(projectPath, platform)];
	if (rootPath) {
		parts.push('--root', quoteArgument(rootPath, platform));
	}
	return parts.join(' ');
}
