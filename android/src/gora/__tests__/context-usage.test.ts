import {contextMeterOf, contextTokensOf, resolveContextWindow, tokenCount} from '../context-usage';

const answer = (metadata: Record<string, unknown> | undefined, role = 'assistant') => ({role, metadata: metadata as never});

describe('context meter', () => {
  it('reads the last call of the latest answer: contextTokens against the engine window', () => {
    const meter = contextMeterOf([answer({contextTokens: 50_000, modelContextWindow: 200_000}), answer({contextTokens: 84_000, modelContextWindow: 200_000, outputTokens: 900})], 'claude-code', 'sonnet')!;
    expect(meter).toEqual({tokens: 84_000, window: 200_000, percent: 42, assumed: false});
  });
  it('is hidden when no message carries usage or the window is unknown', () => {
    expect(contextMeterOf([], 'claude-code')).toBeNull();
    expect(contextMeterOf([answer(undefined), answer({gora: 'x'})], 'claude-code')).toBeNull();
    expect(contextMeterOf([answer({contextTokens: 1000})], 'openai:lan')).toBeNull();
    expect(contextMeterOf([answer({inputTokens: 0, outputTokens: 0})], 'claude-code')).toBeNull();
  });
  it('ignores a user message and the service-job note of Gora', () => {
    const note = {role: 'assistant', metadata: {gora: 'service-job', contextTokens: 190_000, modelContextWindow: 200_000} as never};
    const meter = contextMeterOf([answer({contextTokens: 10_000, modelContextWindow: 200_000}), answer({contextTokens: 190_000, modelContextWindow: 200_000}, 'user'), note], 'claude-code')!;
    expect(meter.tokens).toBe(10_000);
  });
  it('Claude without a report assumes 200k; [1m] assumes a million; a bigger context proves the 1M tier', () => {
    expect(contextMeterOf([answer({inputTokens: 100_000, cacheReadInputTokens: 20_000})], 'claude-code')).toMatchObject({tokens: 120_000, window: 200_000, percent: 60, assumed: true});
    expect(resolveContextWindow({contextTokens: 5000, model: 'opus[1m]'})).toEqual({tokens: 1_000_000, assumed: true});
    expect(resolveContextWindow({contextTokens: 250_000, provider: 'claude-code'})).toEqual({tokens: 1_000_000, assumed: true});
  });
  it('Codex: the prompt is total minus output', () => {
    expect(contextTokensOf({totalTokens: 9000, outputTokens: 1000}, 'codex')).toBe(8000);
    expect(contextMeterOf([answer({totalTokens: 9000, outputTokens: 1000, modelContextWindow: 100_000})], 'codex')!.percent).toBe(8);
  });
  it('a context over the window is read as the bigger tier, and an explicit zero after a compaction counts', () => {
    expect(contextMeterOf([answer({contextTokens: 300_000, modelContextWindow: 200_000})], 'claude-code')!.window).toBe(1_000_000);
    expect(contextMeterOf([answer({contextTokens: 0, modelContextWindow: 200_000})], 'claude-code')!.percent).toBe(0);
  });
  it('counts for people', () => {
    expect([tokenCount(950), tokenCount(84_400), tokenCount(200_000), tokenCount(1_000_000), tokenCount(1_250_000)]).toEqual(['950', '84 тыс.', '200 тыс.', '1 млн', '1,3 млн']);
  });
});
