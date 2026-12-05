/**
 * Service jobs (desktop `shared/service-jobs.ts`): machine-written work Gora hands to a background helper. The chat timeline gets ONE note
 * about it: an assistant message whose metadata carries `gora: "service-job"` and `serviceJob: {runId, kind, title, status, reason?, summary?}`.
 * Pure helpers, no React. The phone draws the note as a quiet row (AgentNoteRow); it is never an answer an engine gave.
 */
export const SERVICE_JOB_NOTE = 'service-job';
export const SERVICE_JOB_STATUSES = ['running', 'done', 'failed', 'stopped'] as const;
export type ServiceJobStatus = typeof SERVICE_JOB_STATUSES[number];
export interface ServiceJobNote {runId: string; kind: string; title: string; status: ServiceJobStatus; reason?: string; summary?: string}

type Meta = {gora?: unknown; serviceJob?: unknown} | null | undefined;

/** Gora's note about a background job: a row for people, not something an engine said or was told. */
export const isServiceJobNote = (message: unknown): boolean => (message as {metadata?: Meta} | null | undefined)?.metadata?.gora === SERVICE_JOB_NOTE;

/** An answer an engine gave: an assistant message that is not a service-job note. */
export const isEngineAnswer = (message: unknown): boolean => (message as {role?: unknown} | null | undefined)?.role === 'assistant' && !isServiceJobNote(message);

const isStatus = (value: unknown): value is ServiceJobStatus => typeof value === 'string' && (SERVICE_JOB_STATUSES as readonly string[]).includes(value);

/** The note on a message's metadata; null for any other message (or one whose note this phone cannot read). */
export function readServiceJobNote(metadata: Meta): ServiceJobNote | null {
  if (!metadata || metadata.gora !== SERVICE_JOB_NOTE || !metadata.serviceJob || typeof metadata.serviceJob !== 'object') return null;
  const {runId, kind, title, status, reason, summary} = metadata.serviceJob as Record<string, unknown>;
  if (typeof runId !== 'string' || typeof kind !== 'string' || typeof title !== 'string' || !isStatus(status)) return null;
  return {runId, kind, title, status, ...(typeof reason === 'string' && reason ? {reason} : {}), ...(typeof summary === 'string' && summary ? {summary} : {})};
}
