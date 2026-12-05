import {McpOAuthRun, NOT_A_RETURN, OAUTH_TIMEOUT_MS, deniedText, parseReturnUrl, safeAuthUrl, type OAuthDeps, type OAuthSnapshot} from '../oauth';

describe('C28 reading the address the browser came back to', () => {
  it('reads code and state from the loopback address', () => {
    expect(parseReturnUrl('http://127.0.0.1:21321/callback?code=abc%2F1&state=s-1')).toEqual({kind: 'ok', code: 'abc/1', state: 's-1'});
    expect(parseReturnUrl(' http://localhost:21321/callback?state=s&code=c ')).toEqual({kind: 'ok', code: 'c', state: 's'});
    expect(parseReturnUrl('127.0.0.1:21321/callback?code=c&state=s')).toEqual({kind: 'ok', code: 'c', state: 's'});
  });
  it('reads a refusal of the browser', () => {expect(parseReturnUrl('http://127.0.0.1:21321/callback?error=access_denied&state=s')).toEqual({kind: 'denied', error: 'access_denied', state: 's'});});
  it('rejects every other address', () => {
    for (const text of ['', 'https://evil.invalid/callback?code=c&state=s', 'http://127.0.0.1:8080/callback?code=c&state=s', 'http://127.0.0.1:21321/other?code=c&state=s', 'http://127.0.0.1:21321/callback', 'http://127.0.0.1:21321/callback?code=c', 'hello'])
      expect(parseReturnUrl(text)).toEqual({kind: 'bad'});
  });
  it('opens only an https link and says the host', () => {
    expect(safeAuthUrl('https://mcp.linear.app/authorize?x=1')).toEqual({url: 'https://mcp.linear.app/authorize?x=1', host: 'mcp.linear.app'});
    expect(safeAuthUrl('http://mcp.linear.app/authorize')).toBeNull();
    expect(safeAuthUrl('intent://x')).toBeNull();
  });
  it('words a refusal', () => {expect(deniedText('access_denied')).toBe('Вход отклонён в браузере'); expect(deniedText('server_error')).toMatch(/server_error/);});
});

function fixture(over: Partial<OAuthDeps> = {}) {
  let clock = 0;
  const calls = {open: [] as string[], complete: [] as Array<[string, string]>, stopped: 0};
  let release: (value: {code: string | null; state: string | null; error: string | null} | null) => void = () => {};
  const deps: OAuthDeps = {
    begin: async () => ({success: true, authUrl: 'https://mcp.linear.app/authorize?s=1', state: 'S1'}),
    complete: async (code, state) => {calls.complete.push([code, state]); return {accepted: true};},
    flow: async () => ({status: 'pending'}),
    listen: {start: async () => true, wait: () => new Promise(resolve => {release = resolve;}), stop: () => {calls.stopped++;}},
    open: async url => {calls.open.push(url);},
    sleep: async ms => {clock += ms; await Promise.resolve();},
    now: () => clock,
    ...over,
  };
  const snapshots: OAuthSnapshot[] = [];
  const run = new McpOAuthRun(deps, {serverName: 'linear', projectPath: '__global__'}, snap => snapshots.push(snap));
  return {run, calls, snapshots, release: (value: Parameters<typeof release>[0]) => release(value), last: () => snapshots[snapshots.length - 1]};
}
const settle = async () => {for (let i = 0; i < 30; i++) await Promise.resolve();};

describe('C28 one sign-in', () => {
  it('opens the link and waits; the receiver hands the return to the server', async () => {
    const f = fixture();
    await f.run.start(); await settle();
    expect(f.calls.open).toEqual(['https://mcp.linear.app/authorize?s=1']);
    expect(f.last()).toMatchObject({phase: 'waiting', host: 'mcp.linear.app', listening: true});
    f.release({code: 'C', state: 'S1', error: null}); await settle();
    expect(f.calls.complete).toEqual([['C', 'S1']]);
  });
  it('ends with a check when the server says the flow succeeded, and closes the receiver', async () => {
    let polls = 0;
    const f = fixture({flow: async () => ++polls > 2 ? {status: 'success'} : {status: 'pending'}});
    await f.run.start(); await settle();
    expect(f.last().phase).toBe('success');
    expect(f.calls.stopped).toBeGreaterThan(0);
  });
  it('shows the reason of the server when the flow failed', async () => {
    const f = fixture({flow: async () => ({status: 'error', error: 'token endpoint refused'})});
    await f.run.start(); await settle();
    expect(f.last()).toMatchObject({phase: 'error', error: 'token endpoint refused'});
  });
  it('gives up after five minutes', async () => {
    const f = fixture();
    await f.run.start(); await settle();
    expect(f.last().phase).toBe('waiting');
    const run = fixture({sleep: async () => undefined, now: (() => {let n = 0; return () => (n += OAUTH_TIMEOUT_MS / 3);})()});
    await run.run.start(); await settle();
    expect(run.last()).toMatchObject({phase: 'error', error: expect.stringMatching(/5 минут/)});
  });
  it('stops at an unsafe link and at a refusal to begin', async () => {
    const unsafe = fixture({begin: async () => ({success: true, authUrl: 'http://evil.invalid/x', state: 'S'})});
    await unsafe.run.start(); expect(unsafe.last().phase).toBe('error'); expect(unsafe.calls.open).toEqual([]);
    const refused = fixture({begin: async () => ({success: false, error: 'URL not configured'})});
    await refused.run.start(); expect(refused.last()).toMatchObject({phase: 'error', error: 'URL not configured'});
    const thrown = fixture({begin: async () => {throw Object.assign(new Error('x'), {code: 'NETWORK_UNCERTAIN'});}});
    await thrown.run.start(); expect(thrown.last().phase).toBe('error');
  });
  it('goes on with the paste fallback when the port is taken', async () => {
    const busy = fixture({listen: {start: async () => {throw Object.assign(new Error('busy'), {code: 'PORT_BUSY'});}, wait: async () => null, stop: () => undefined}});
    await busy.run.start(); await settle();
    expect(busy.last()).toMatchObject({phase: 'waiting', listening: false, portBusy: true});
    expect(await busy.run.submitPasted('http://127.0.0.1:21321/callback?code=C&state=S1')).toBeNull();
    expect(busy.calls.complete).toEqual([['C', 'S1']]);
  });
  it('refuses a pasted address that is not this flow’s return', async () => {
    const f = fixture();
    await f.run.start(); await settle();
    expect(await f.run.submitPasted('https://example.invalid')).toBe(NOT_A_RETURN);
    expect(await f.run.submitPasted('http://127.0.0.1:21321/callback?code=C&state=OTHER')).toBe(NOT_A_RETURN);
    expect(f.calls.complete).toEqual([]);
  });
  it('reports a refusal in the browser and a server that does not wait for this flow', async () => {
    const denied = fixture();
    await denied.run.start(); await settle();
    expect(await denied.run.submitPasted('http://127.0.0.1:21321/callback?error=access_denied&state=S1')).toBeNull();
    expect(denied.last()).toMatchObject({phase: 'error', error: 'Вход отклонён в браузере'});
    const stale = fixture({complete: async () => ({accepted: false})});
    await stale.run.start(); await settle(); await stale.run.submitPasted('http://127.0.0.1:21321/callback?code=C&state=S1'); await settle();
    expect(stale.last().phase).toBe('error');
  });
  it('cancel closes the receiver and nothing is reported afterwards', async () => {
    const f = fixture();
    await f.run.start(); await settle();
    f.run.cancel(); await settle();
    expect(f.last().phase).toBe('cancelled');
    expect(f.calls.stopped).toBeGreaterThan(0);
  });
});
