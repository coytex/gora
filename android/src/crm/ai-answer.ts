/** Assistant answer model shared by the web and the Android client, built from run events or persisted parts. */
import type { AiLabel } from './ai-i18n';
/** Labels arrive as catalog keys; answers saved before localisation may still hold plain strings. */
export type Step = { id: string; name: string; label: AiLabel | string; brief?: AiLabel | string; ok?: boolean; scope?: string;
  /** Gora agent log (src/gora/tool-steps.ts ToolStep): set for coding-agent tool calls; the CRM assistant's steps never carry them. */
  kind?: import('../gora/tool-steps').ToolKind; status?: import('../gora/tool-steps').StepStatus; index?: number; state?: string;
  input?: unknown; output?: unknown; error?: string | null; part?: number; parent?: string; capped?: boolean;
  todos?: import('../gora/tool-steps').TodoItem[]; questions?: import('../gora/tool-steps').QuestionItem[]; plan?: string };
export type Source = { n: number; url: string; title: string; snippet?: string; read?: boolean };
export type PlanItem = { title: string; status: string };
export type ResearchStep = { id: number; title: string; status: string };
export type ActionCard = { actionId: string; summary: string; method?: string; path?: string; body?: unknown; status: string };
/** An answer that came back from a project's assistant chat after work was handed over (older ones: from a team chat). */
export type Handoff = { projectId: string; projectName: string; conversationId?: string | null; channelId?: string; messageId: string };
export type Answer = {
  mode: 'chat' | 'research';
  text: string;
  report: string;
  reasoning: string;
  steps: Step[];
  sources: Source[];
  plan: PlanItem[];
  research: { stage: string; goal: string; steps: ResearchStep[] } | null;
  queries: string[];
  actions: ActionCard[];
  status: 'running' | 'waiting' | 'done' | 'failed' | 'stopped';
  error: AiLabel | string | null;
  handoff?: Handoff | null;
};
export type RunEvent = { seq: number; type: string; [key: string]: unknown };

export const emptyAnswer = (mode: Answer['mode']): Answer => ({ mode, text: '', report: '', reasoning: '', steps: [], sources: [], plan: [], research: mode === 'research' ? { stage: 'plan', goal: '', steps: [] } : null, queries: [], actions: [], status: 'running', error: null });

export function applyEvent(answer: Answer, event: RunEvent): Answer {
  const next = { ...answer };
  switch (event.type) {
    case 'text': next.text += String(event.text); break;
    case 'text_break': if (next.text && !next.text.endsWith('\n\n')) next.text += '\n\n'; break;
    case 'reasoning': if (event.scope === 'main' || !event.scope) next.reasoning += String(event.text); break;
    case 'report_delta': next.report += String(event.text); break;
    case 'tool_start': next.steps = [...next.steps, { id: String(event.id), name: String(event.name), label: event.label as AiLabel | string, scope: event.scope as string | undefined }]; break;
    case 'tool_end': next.steps = next.steps.map((step) => step.id === event.id && step.ok === undefined ? { ...step, ok: event.ok as boolean, brief: event.brief as AiLabel | string | undefined } : step); break;
    case 'source': if (!next.sources.some((s) => s.n === event.n)) next.sources = [...next.sources, { n: Number(event.n), url: String(event.url), title: String(event.title), snippet: event.snippet as string | undefined }]; break;
    case 'source_read': next.sources = next.sources.map((s) => s.n === event.n ? { ...s, read: true, title: String(event.title || s.title) } : s); break;
    case 'search': next.queries = [...next.queries, String(event.query)]; break;
    case 'plan': next.plan = event.items as PlanItem[]; break;
    case 'research_stage': next.research = { ...(next.research ?? { goal: '', steps: [] }), stage: String(event.stage) } as Answer['research']; break;
    case 'research_plan': next.research = { ...(next.research ?? { stage: 'search' }), goal: String(event.goal), steps: (event.items as PlanItem[]).map((item, id) => ({ id, title: item.title, status: 'pending' })) } as Answer['research']; break;
    case 'research_plan_add': if (next.research) next.research = { ...next.research, steps: [...next.research.steps, ...(event.items as ResearchStep[])] }; break;
    case 'research_step': if (next.research) next.research = { ...next.research, steps: next.research.steps.some((s) => s.id === event.id) ? next.research.steps.map((s) => s.id === event.id ? { ...s, status: String(event.status) } : s) : [...next.research.steps, { id: Number(event.id), title: String(event.title), status: String(event.status) }] }; break;
    case 'action_request': next.actions = [...next.actions, { actionId: String(event.actionId), summary: String(event.summary), method: event.method as string, path: event.path as string, body: event.body, status: 'pending' }]; next.status = 'waiting'; break;
    case 'action_decided': next.actions = next.actions.map((a) => a.actionId === event.actionId ? { ...a, status: event.approved ? 'approved' : 'rejected' } : a); next.status = 'running'; break;
    case 'action_done': next.actions = next.actions.map((a) => a.actionId === event.actionId ? { ...a, status: event.ok ? 'done' : 'failed' } : a); break;
    case 'done': next.status = event.status as Answer['status']; next.error = (event.error as AiLabel | string | null) ?? null; break;
  }
  return next;
}

type Parts = { mode?: Answer['mode']; status?: Answer['status']; steps?: Step[]; sources?: Source[]; plan?: PlanItem[] | null; research?: { question?: string; report?: string } | null; actions?: { id: string; summary: string; status: string }[]; error?: AiLabel | string; handoff?: Handoff };
export function answerFromMessage(content: string, raw: unknown): Answer {
  const parts = (raw ?? {}) as Parts;
  const mode = parts.mode ?? 'chat';
  const report = parts.research?.report ?? '';
  return {
    mode,
    text: mode === 'research' ? '' : content,
    report,
    reasoning: '',
    steps: (parts.steps ?? []).map((s, i) => ({ ...s, id: s.id ?? String(i) })),
    sources: parts.sources ?? [],
    plan: parts.plan ?? [],
    research: report ? { stage: 'done', goal: parts.research?.question ?? '', steps: [] } : null,
    queries: [],
    actions: (parts.actions ?? []).map((a) => ({ actionId: a.id, summary: a.summary, status: a.status })),
    status: parts.status ?? (parts.error ? 'failed' : 'done'),
    error: parts.error ?? null,
    handoff: parts.handoff ?? null,
  };
}

export const host = (url: string) => { try { return new URL(url).host.replace(/^www\./u, ''); } catch { return url; } };
