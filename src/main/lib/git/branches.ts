import { eq } from "drizzle-orm";
import { getDatabase, chats } from "../db";
import simpleGit from "simple-git";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { publicProcedure, router } from "../trpc";
import { assertRegisteredWorktree } from "./security";
import { createGit, createGitForNetwork, withGitLock, withLockRetry } from "./git-factory";
import { isNotGitWorkspace } from "./git-utils";

/** Regex for valid branch names */
const BRANCH_NAME_REGEX = /^[a-zA-Z0-9._/-]+$/;
/** Invalid branch name patterns */
const INVALID_BRANCH_PATTERNS = [/^-/, /\.\./, /\.$/, /^\./, /@\{/, /\\/, /\s/];

export interface BranchList {
	current: string;
	local: Array<{ branch: string; lastCommitDate: number }>;
	remote: string[];
	defaultBranch: string;
	checkedOutBranches: Record<string, string>;
}

/**
 * Branches of a chat's folder. A chat that does not run in a git repository
 * has none: the answer is an empty list, not an error (every open chat asks,
 * so each non-git chat used to log an INTERNAL_SERVER_ERROR per view).
 */
export async function listBranches(worktreePath: string): Promise<BranchList> {
	let git: ReturnType<typeof createGit>;
	let branchSummary: Awaited<ReturnType<ReturnType<typeof createGit>["branch"]>>;
	try {
		git = createGit(worktreePath);
		branchSummary = await git.branch(["-a"]);
	} catch (error) {
		if (!isNotGitWorkspace(error)) throw error;
		return { current: "", local: [], remote: [], defaultBranch: "main", checkedOutBranches: {} };
	}

	const localBranches: string[] = [];
	const remote: string[] = [];

	for (const name of Object.keys(branchSummary.branches)) {
		if (name.startsWith("remotes/origin/")) {
			if (name === "remotes/origin/HEAD") continue;
			const remoteName = name.replace("remotes/origin/", "");
			remote.push(remoteName);
		} else {
			localBranches.push(name);
		}
	}

	const local = await getLocalBranchesWithDates(git, localBranches);
	const defaultBranch = await getDefaultBranch(git, remote);
	const checkedOutBranches = await getCheckedOutBranches(git, worktreePath);

	return {
		current: branchSummary.current,
		local,
		remote: remote.sort(),
		defaultBranch,
		checkedOutBranches,
	};
}

export const createBranchesRouter = () => {
	return router({
		getBranches: publicProcedure
			.input(z.object({ worktreePath: z.string() }))
			.query(async ({ input }): Promise<BranchList> => {
				assertRegisteredWorktree(input.worktreePath);
				return listBranches(input.worktreePath);
			}),

		createBranch: publicProcedure
			.input(
				z.object({
					projectPath: z.string(),
					branchName: z.string(),
					baseBranch: z.string(),
				}),
			)
			.mutation(async ({ input }): Promise<{ success: boolean; branchName: string }> => {
				assertRegisteredWorktree(input.projectPath);

				// Validate branch name
				if (!BRANCH_NAME_REGEX.test(input.branchName)) {
					throw new Error(
						"Branch name can only contain letters, numbers, dots, hyphens, underscores, and slashes"
					);
				}
				for (const pattern of INVALID_BRANCH_PATTERNS) {
					if (pattern.test(input.branchName)) {
						throw new Error(`Invalid branch name: '${input.branchName}'`);
					}
				}
				if (input.branchName.length > 250) {
					throw new Error("Branch name too long (max 250 characters)");
				}
				// The base is passed to `git branch` as a start point: never as an option.
				if (input.baseBranch.startsWith("-")) {
					throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid base branch" });
				}

				return withGitLock(input.projectPath, async () => {
					const git = createGit(input.projectPath);

					// Check if branch already exists
					const branchSummary = await git.branch(["-a"]);
					const allBranches = Object.keys(branchSummary.branches);

					if (allBranches.includes(input.branchName)) {
						throw new Error(`Branch '${input.branchName}' already exists`);
					}

					// Determine the start point (prefer remote, fallback to local)
					let startPoint = input.baseBranch;
					if (allBranches.includes(`remotes/origin/${input.baseBranch}`)) {
						startPoint = `origin/${input.baseBranch}`;
					}

					// Create the new branch (without switching to it)
					await withLockRetry(input.projectPath, () =>
						git.branch([input.branchName, startPoint])
					);

					return { success: true, branchName: input.branchName };
				});
			}),

		fetchRemote: publicProcedure
			.input(z.object({ worktreePath: z.string() }))
			.mutation(async ({ input }): Promise<{ success: boolean }> => {
				assertRegisteredWorktree(input.worktreePath);
				return withGitLock(input.worktreePath, async () => {
					const git = createGitForNetwork(input.worktreePath);
					await git.fetch(["--prune", "--all"]);
					return { success: true };
				});
			}),
	});
};

async function getLocalBranchesWithDates(
	git: ReturnType<typeof simpleGit>,
	localBranches: string[],
): Promise<Array<{ branch: string; lastCommitDate: number }>> {
	try {
		const branchInfo = await git.raw([
			"for-each-ref",
			"--sort=-committerdate",
			"--format=%(refname:short) %(committerdate:unix)",
			"refs/heads/",
		]);

		const local: Array<{ branch: string; lastCommitDate: number }> = [];
		for (const line of branchInfo.trim().split("\n")) {
			if (!line) continue;
			const lastSpaceIdx = line.lastIndexOf(" ");
			const branch = line.substring(0, lastSpaceIdx);
			const timestamp = Number.parseInt(line.substring(lastSpaceIdx + 1), 10);
			if (localBranches.includes(branch)) {
				local.push({
					branch,
					lastCommitDate: timestamp * 1000,
				});
			}
		}
		return local;
	} catch {
		return localBranches.map((branch) => ({ branch, lastCommitDate: 0 }));
	}
}

async function getDefaultBranch(
	git: ReturnType<typeof simpleGit>,
	remoteBranches: string[],
): Promise<string> {
	try {
		const headRef = await git.raw(["symbolic-ref", "refs/remotes/origin/HEAD"]);
		const match = headRef.match(/refs\/remotes\/origin\/(.+)/);
		if (match) {
			return match[1].trim();
		}
	} catch {
		if (remoteBranches.includes("master") && !remoteBranches.includes("main")) {
			return "master";
		}
	}
	return "main";
}

async function getCheckedOutBranches(
	git: ReturnType<typeof simpleGit>,
	currentWorktreePath: string,
): Promise<Record<string, string>> {
	const checkedOutBranches: Record<string, string> = {};

	try {
		const worktreeList = await git.raw(["worktree", "list", "--porcelain"]);
		const lines = worktreeList.split("\n");
		let currentPath: string | null = null;

		for (const line of lines) {
			if (line.startsWith("worktree ")) {
				currentPath = line.substring(9).trim();
			} else if (line.startsWith("branch ")) {
				const branch = line.substring(7).trim().replace("refs/heads/", "");
				if (currentPath && currentPath !== currentWorktreePath) {
					checkedOutBranches[branch] = currentPath;
				}
			}
		}
	} catch {}

	return checkedOutBranches;
}
