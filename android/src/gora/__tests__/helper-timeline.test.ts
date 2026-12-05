import {timelineFromEvents, toolStepCount, type ActivityEvent} from '../helper-timeline';

const at = 1_000;
const ev = (seq: number, e: Record<string, unknown>) => ({seq, at: at + seq * 100, ...e}) as ActivityEvent;

describe('timelineFromEvents', () => {
  it('merges deltas and pairs a tool start with its end', () => {
    const parts = timelineFromEvents([
      ev(1, {type: 'thinking-delta', text: 'Ду'}),
      ev(2, {type: 'thinking-delta', text: 'маю'}),
      ev(3, {type: 'tool-start', toolCallId: 'a', toolName: 'Bash', input: {command: 'ls'}}),
      ev(4, {type: 'tool-end', toolCallId: 'a', toolName: 'Bash', output: 'ok'}),
      ev(5, {type: 'text-delta', text: 'Готово'}),
    ], false);
    expect(parts.map(p => p.kind)).toEqual(['thinking', 'tool', 'text']);
    expect(parts[0]).toMatchObject({text: 'Думаю', done: true});
    expect(parts[1]).toMatchObject({part: {type: 'tool-Bash', state: 'output-available', output: 'ok', durationMs: 100}});
    expect(toolStepCount(parts)).toBe(1);
  });

  it('keeps a running tool open and the last thinking block live', () => {
    const parts = timelineFromEvents([ev(1, {type: 'thinking-delta', text: 'x'}), ev(2, {type: 'tool-start', toolCallId: 'b', toolName: 'Read'})], true);
    expect(parts[0]).toMatchObject({kind: 'thinking', done: true});
    expect(parts[1]).toMatchObject({part: {state: 'input-available'}});
    const live = timelineFromEvents([ev(1, {type: 'thinking-delta', text: 'x'})], true);
    expect(live[0]).toMatchObject({done: false});
  });

  it('draws one row for a call announced twice under the same id', () => {
    const parts = timelineFromEvents([
      ev(1, {type: 'tool-start', toolCallId: 'a', toolName: 'Bash'}),
      ev(2, {type: 'tool-start', toolCallId: 'a', toolName: 'Bash', input: {command: 'ls'}}),
      ev(3, {type: 'tool-end', toolCallId: 'a', toolName: 'Bash', output: 'ok'}),
      ev(4, {type: 'tool-start', toolCallId: 'b', toolName: 'Bash'}),
    ], true);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toMatchObject({key: 'ca', part: {state: 'output-available', input: {command: 'ls'}, output: 'ok', durationMs: 200}});
    expect(parts[1]).toMatchObject({key: 'cb', part: {state: 'input-available', input: {}}});
    expect(new Set(parts.map(p => p.key)).size).toBe(2);
  });

  it('pairs the two announcements of older records that got separate ids', () => {
    const parts = timelineFromEvents([
      ev(1, {type: 'tool-start', toolCallId: 'r1', toolName: 'Bash'}),
      ev(2, {type: 'tool-start', toolCallId: 'r2', toolName: 'Bash', input: {command: 'python3 -I -'}}),
      ev(3, {type: 'tool-end', toolCallId: 'r2', toolName: 'Bash', output: 'done'}),
      ev(4, {type: 'tool-start', toolCallId: 'r3', toolName: 'Bash'}),
      ev(5, {type: 'tool-start', toolCallId: 'r4', toolName: 'Bash', input: {command: 'ls'}}),
      ev(6, {type: 'tool-end', toolCallId: 'r4', toolName: 'Bash', output: 'x'}),
    ], false);
    expect(toolStepCount(parts)).toBe(2);
    expect(parts[0]).toMatchObject({part: {state: 'output-available', input: {command: 'python3 -I -'}, output: 'done'}});
    expect(parts[1]).toMatchObject({part: {state: 'output-available', input: {command: 'ls'}}});
  });

  it('keeps two different tools apart, and two calls that both carry input', () => {
    const parts = timelineFromEvents([
      ev(1, {type: 'tool-start', toolCallId: 'a', toolName: 'Read'}),
      ev(2, {type: 'tool-start', toolCallId: 'b', toolName: 'Bash', input: {command: 'ls'}}),
      ev(3, {type: 'tool-start', toolCallId: 'c', toolName: 'Bash', input: {command: 'pwd'}}),
    ], true);
    expect(toolStepCount(parts)).toBe(3);
  });

  it('marks a failed tool', () => {
    const [part] = timelineFromEvents([
      ev(1, {type: 'tool-start', toolCallId: 'c', toolName: 'Bash'}),
      ev(2, {type: 'tool-end', toolCallId: 'c', toolName: 'Bash', output: 'boom', isError: true}),
    ], false);
    expect(part).toMatchObject({part: {state: 'output-error', errorText: 'boom'}});
  });
});
