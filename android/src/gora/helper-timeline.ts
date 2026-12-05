/**
 * The step list of one helper (`subagents.runActivity`): the live activity events as rows. Copied from the desktop's helper-timeline.ts
 * (timelineFromEvents): adjacent text and thinking deltas merge, and one tool call is one row — an engine announces a call twice (input started,
 * then input complete) before its result, and all three land on the same row. Pure.
 */
export type ActivityEvent =
  | {seq: number; at: number; type: 'text-delta'; text: string}
  | {seq: number; at: number; type: 'thinking-delta'; text: string}
  | {seq: number; at: number; type: 'tool-start'; toolCallId: string; toolName: string; input?: unknown}
  | {seq: number; at: number; type: 'tool-end'; toolCallId: string; toolName: string; output?: unknown; isError?: boolean}
  | {seq: number; at: number; type: 'status' | 'warning'; [key: string]: unknown};

export type TimelinePart =
  | {kind: 'text'; key: string; text: string}
  | {kind: 'thinking'; key: string; text: string; done: boolean}
  | {kind: 'tool'; key: string; part: Record<string, unknown>};

export function timelineFromEvents(events: readonly ActivityEvent[], running: boolean): TimelinePart[] {
  const out: TimelinePart[] = [];
  const toolAt = new Map<string, number>();
  // Rows announced without input that have neither input nor a result yet
  const bare = new Set<number>();
  for (const event of events) {
    const last = out[out.length - 1];
    switch (event.type) {
      case 'text-delta':
        if (last?.kind === 'text') out[out.length - 1] = {...last, text: last.text + event.text};
        else out.push({kind: 'text', key: `t${event.seq}`, text: event.text});
        break;
      case 'thinking-delta':
        if (last?.kind === 'thinking') out[out.length - 1] = {...last, text: last.text + event.text};
        else out.push({kind: 'thinking', key: `k${event.seq}`, text: event.text, done: false});
        break;
      case 'tool-start': {
        let index = toolAt.get(event.toolCallId);
        // Records made before the call id was carried through gave each announcement its own id: a start without input directly followed by a
        // start of the same tool with input is the same call. First in, first out: parallel calls of one tool pair their announcements in order.
        if (index === undefined && event.input !== undefined) {
          const bareRow = [...bare].find(i => {const row = out[i]; return row?.kind === 'tool' && row.part.type === `tool-${event.toolName}`;});
          if (bareRow !== undefined) {index = bareRow; toolAt.set(event.toolCallId, index);}
        }
        const existing = index === undefined ? undefined : out[index];
        if (existing?.kind === 'tool') {
          if (event.input !== undefined) {out[index!] = {...existing, part: {...existing.part, input: event.input}}; bare.delete(index!);}
          break;
        }
        toolAt.set(event.toolCallId, out.length);
        if (event.input === undefined) bare.add(out.length);
        out.push({kind: 'tool', key: `c${event.toolCallId}`, part: {type: `tool-${event.toolName}`, toolCallId: event.toolCallId, state: 'input-available', input: event.input ?? {}, startedAt: event.at}});
        break;
      }
      case 'tool-end': {
        const index = toolAt.get(event.toolCallId);
        const finish = {
          state: event.isError ? 'output-error' : 'output-available',
          output: event.output,
          ...(event.isError ? {errorText: typeof event.output === 'string' ? event.output : 'error'} : {}),
        };
        const existing = index === undefined ? undefined : out[index];
        if (existing?.kind === 'tool') {
          bare.delete(index!);
          out[index!] = {...existing, part: {...existing.part, ...finish, durationMs: event.at - Number(existing.part.startedAt ?? event.at)}};
        } else {
          out.push({kind: 'tool', key: `c${event.toolCallId}`, part: {type: `tool-${event.toolName}`, toolCallId: event.toolCallId, input: {}, ...finish}});
        }
        break;
      }
      default:
        break;
    }
  }
  // A thinking block is finished once anything follows it, or the run ended
  return out.map((part, index) => (part.kind === 'thinking' ? {...part, done: index < out.length - 1 || !running} : part));
}

/** The count the header shows: tool steps only. */
export const toolStepCount = (parts: readonly TimelinePart[]): number => parts.reduce((n, part) => n + (part.kind === 'tool' ? 1 : 0), 0);
