import type { ReactNode } from "react";
import type { FileStatus } from "../../../../shared/changes-types";
import { translate } from "../../../lib/i18n";

/**
 * File status as a quiet dot in a fixed column; the name (Изменён, Новый файл, Удалён, ...) lives in the tooltip.
 * Colour only carries meaning: new is positive, deleted is negative, everything else is a quiet muted letter.
 */
const STATUS_META: Record<FileStatus, { color: string; titleKey: string }> = {
	modified: { color: "text-muted-foreground", titleKey: "modified" },
	added: { color: "text-positive", titleKey: "added" },
	untracked: { color: "text-positive", titleKey: "untracked" },
	deleted: { color: "text-negative", titleKey: "deleted" },
	renamed: { color: "text-muted-foreground", titleKey: "renamed" },
	copied: { color: "text-muted-foreground", titleKey: "copied" },
};

/**
 * Get text color for status
 */
export function getStatusColor(status: FileStatus): string {
	return STATUS_META[status]?.color ?? "text-muted-foreground";
}

/**
 * Decoded status for a title attribute: "Изменён", "Удалён", ...
 */
export function getStatusTitle(status: FileStatus): string {
	return translate(`shell.changes.status.${STATUS_META[status]?.titleKey ?? "modified"}`);
}

/**
 * Git status indicator: a small coloured dot in a fixed column, the full name in the tooltip (no bare letter)
 */
export function getStatusIndicator(status: FileStatus): ReactNode {
	const meta = STATUS_META[status] ?? STATUS_META.modified;
	const title = translate(`shell.changes.status.${meta.titleKey}`);

	return (
		<span
			title={title}
			aria-label={title}
			className={`inline-flex h-4 w-4 shrink-0 items-center justify-center ${meta.color}`}
		>
			<span className="size-1.5 rounded-full bg-current opacity-70" />
		</span>
	);
}
