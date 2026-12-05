/**
 * The git writes the changes router performs on a worktree: stage one file,
 * discard one file, discard many files. Every one validates the worktree
 * (registered) and the path (no traversal), then runs under the per-worktree
 * lock of the git factory with lock-file retry, so two writes never race on
 * the same index.
 */
import { assertRegisteredWorktree, assertValidGitPath } from "./path-validation";
import { createGit, withGitLock, withLockRetry } from "../git-factory";

/** Files per git invocation, to stay clear of command-line length limits. */
const BATCH_SIZE = 100;

/** `git checkout -- <file>`: discard the working-tree changes of one file. */
export async function gitCheckoutFile(worktreePath: string, filePath: string): Promise<void> {
	assertRegisteredWorktree(worktreePath);
	assertValidGitPath(filePath);
	await withGitLock(worktreePath, async () => {
		const git = createGit(worktreePath);
		// `--` is correct here - we want path semantics
		await withLockRetry(worktreePath, () => git.checkout(["--", filePath]));
	});
}

/** `git checkout -- <files…>` in batches. */
export async function gitCheckoutFiles(worktreePath: string, filePaths: string[]): Promise<void> {
	assertRegisteredWorktree(worktreePath);
	for (const filePath of filePaths) assertValidGitPath(filePath);
	if (filePaths.length === 0) return;
	await withGitLock(worktreePath, async () => {
		const git = createGit(worktreePath);
		for (let i = 0; i < filePaths.length; i += BATCH_SIZE) {
			const batch = filePaths.slice(i, i + BATCH_SIZE);
			await withLockRetry(worktreePath, () => git.checkout(["--", ...batch]));
		}
	});
}

/** `git add -- <file>`. */
export async function gitStageFile(worktreePath: string, filePath: string): Promise<void> {
	assertRegisteredWorktree(worktreePath);
	assertValidGitPath(filePath);
	await withGitLock(worktreePath, async () => {
		const git = createGit(worktreePath);
		await withLockRetry(worktreePath, () => git.add(["--", filePath]));
	});
}
