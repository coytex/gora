import {limitReason} from '../model-chooser';
import type {LimitsOverview} from '../contracts';

const NOW = new Date(2026, 10, 20, 12, 0).getTime();
const overview = (window: Record<string, unknown>, extra: Record<string, unknown> = {}): LimitsOverview => ({at: 1, providers: [{key: 'claude:1', family: 'claude', label: 'Claude', providerIds: ['claude-code'], windows: [{id: 'w5', minutes: 300, usedPercent: null, resetsAt: null, ...window}] as never, ...extra}]});

describe('limitReason: only a limit that still holds', () => {
  it('an exhausted window with a reset ahead says until when', () => expect(limitReason(overview({exhausted: true, resetsAt: NOW + 3_600_000}), 'claude-code', NOW)).toBe('лимит исчерпан до 13:00'));
  it('an exhausted window whose reset already passed says nothing (the provider is free again)', () => expect(limitReason(overview({exhausted: true, usedPercent: 100, resetsAt: NOW - 60_000}), 'claude-code', NOW)).toBeNull());
  it('a provider that refuses requests until a moment ahead says it, one whose moment passed does not', () => {
    expect(limitReason(overview({}, {blockedUntil: NOW + 3_600_000}), 'claude-code', NOW)).toBe('лимит исчерпан до 13:00');
    expect(limitReason(overview({}, {blockedUntil: NOW - 1}), 'claude-code', NOW)).toBeNull();
  });
});
