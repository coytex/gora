/**
 * Check if the error message indicates the upstream branch is missing/deleted
 */
export function isUpstreamMissingError(message: string): boolean {
	return (
		message.includes("no such ref was fetched") ||
		message.includes("no tracking information") ||
		message.includes("couldn't find remote ref")
	);
}

/** A chat folder that is not a repository (Home, a plain or empty project folder) or no longer exists. */
export function isNotGitWorkspace(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error);
	return /not a git repository|directory that does not exist/i.test(message);
}
