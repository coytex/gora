import { currentIntlLocale, translate } from "../../../lib/i18n";

export function formatRelativeDate(date: Date): string {
	const now = new Date();
	const diffMs = now.getTime() - date.getTime();
	const diffMinutes = Math.floor(diffMs / 60000);
	const diffHours = Math.floor(diffMinutes / 60);
	const diffDays = Math.floor(diffHours / 24);

	if (diffMinutes < 1) return translate("shell.changes.date.justNow");
	if (diffMinutes < 60) return translate("shell.changes.date.minutesAgo", { n: diffMinutes });
	if (diffHours < 24) return translate("shell.changes.date.hoursAgo", { n: diffHours });
	if (diffDays < 7) return translate("shell.changes.date.daysAgo", { n: diffDays });
	return date.toLocaleDateString(currentIntlLocale());
}
