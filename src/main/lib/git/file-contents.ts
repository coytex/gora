import { z } from "zod";
import { publicProcedure, router } from "../trpc";
import { secureFs } from "./security";

/** Maximum file size for reading (2 MiB) */
const MAX_FILE_SIZE = 2 * 1024 * 1024;

/** Bytes to scan for binary detection */
const BINARY_CHECK_SIZE = 8192;

/**
 * Detects if a buffer contains binary content by checking for NUL bytes
 */
function isBinaryContent(buffer: Buffer): boolean {
	const checkLength = Math.min(buffer.length, BINARY_CHECK_SIZE);
	for (let i = 0; i < checkLength; i++) {
		if (buffer[i] === 0) {
			return true;
		}
	}
	return false;
}

/** Working-tree reads for the diff view (path-validated, no git process). */
export const createFileContentsRouter = () => {
	return router({
		/**
		 * Read multiple working tree files in a single IPC call.
		 * Used for batch prefetching file contents for diff view.
		 */
		readMultipleWorkingFiles: publicProcedure
			.input(
				z.object({
					worktreePath: z.string(),
					files: z.array(
						z.object({
							key: z.string(),
							filePath: z.string(),
						}),
					),
				}),
			)
			.query(
				async ({
					input,
				}): Promise<Record<string, { ok: true; content: string } | { ok: false }>> => {
					const results: Record<string, { ok: true; content: string } | { ok: false }> = {};

					// Read all files in parallel within the same IPC call
					await Promise.all(
						input.files.map(async ({ key, filePath }) => {
							try {
								const stats = await secureFs.stat(input.worktreePath, filePath);
								if (stats.size > MAX_FILE_SIZE) {
									results[key] = { ok: false };
									return;
								}

								const buffer = await secureFs.readFileBuffer(
									input.worktreePath,
									filePath,
								);

								if (isBinaryContent(buffer)) {
									results[key] = { ok: false };
									return;
								}

								results[key] = {
									ok: true,
									content: buffer.toString("utf-8"),
								};
							} catch {
								results[key] = { ok: false };
							}
						}),
					);

					return results;
				},
			),
	});
};
