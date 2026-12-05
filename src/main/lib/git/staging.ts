import { z } from "zod";
import { publicProcedure, router } from "../trpc";
import { gitCheckoutFile, gitCheckoutFiles, gitStageFile, secureFs } from "./security";

/**
 * Staging writes the diff sidebar uses. Each git write runs under the
 * per-worktree lock (./security/git-commands); the untracked-file deletes go
 * through secureFs (path-validated, no git).
 */
export const createStagingRouter = () => {
	return router({
		stageFile: publicProcedure
			.input(
				z.object({
					worktreePath: z.string(),
					filePath: z.string(),
				}),
			)
			.mutation(async ({ input }): Promise<{ success: boolean }> => {
				await gitStageFile(input.worktreePath, input.filePath);
				return { success: true };
			}),

		discardChanges: publicProcedure
			.input(
				z.object({
					worktreePath: z.string(),
					filePath: z.string(),
				}),
			)
			.mutation(async ({ input }): Promise<{ success: boolean }> => {
				await gitCheckoutFile(input.worktreePath, input.filePath);
				return { success: true };
			}),

		deleteUntracked: publicProcedure
			.input(
				z.object({
					worktreePath: z.string(),
					filePath: z.string(),
				}),
			)
			.mutation(async ({ input }): Promise<{ success: boolean }> => {
				await secureFs.delete(input.worktreePath, input.filePath);
				return { success: true };
			}),

		discardMultipleChanges: publicProcedure
			.input(
				z.object({
					worktreePath: z.string(),
					filePaths: z.array(z.string()),
				}),
			)
			.mutation(async ({ input }): Promise<{ success: boolean }> => {
				await gitCheckoutFiles(input.worktreePath, input.filePaths);
				return { success: true };
			}),

		deleteMultipleUntracked: publicProcedure
			.input(
				z.object({
					worktreePath: z.string(),
					filePaths: z.array(z.string()),
				}),
			)
			.mutation(async ({ input }): Promise<{ success: boolean }> => {
				for (const filePath of input.filePaths) {
					await secureFs.delete(input.worktreePath, filePath);
				}
				return { success: true };
			}),
	});
};
