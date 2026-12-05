import {
  BUSY_PHASES, browserTarget, canRotate, checkPort, currentStepText, failureLine, isBusy, isProxyUrl, isSiteUrl, nothingLine, paneKind, parseAddress, pathOfUrl, pickPort, portList, portCaption, beforeProblem, beforeText, readAccept,
  runnerWord, sanitizeMemory, scopeInput, siteOrigin, siteUrl, statusChip, statusLineFor, stepText, versionSummary, viewportScript, visibleSteps, windowOf, awaitsDecision, hasCopyToShow, MAX_PATH,
} from '../preview';
import type {PreviewPortEntry, PreviewRunnerStatus} from '../contracts';

const BASE = 'http://p-abcdefghijklmnopqrstuvwxyz.localhost:41234';
const status = (over: Partial<PreviewRunnerStatus> = {}): PreviewRunnerStatus => ({phase: 'running', steps: [], port: 5173, previewPath: '/preview/5173/', failure: null, nothing: null, stoppedReason: null, logTail: [], trusted: true, aiAvailable: true, aiTried: false, aiRunning: false, ...over});
const port = (n: number, over: Partial<PreviewPortEntry> = {}): PreviewPortEntry => ({port: n, detected: true, manual: false, listening: true, label: null, ...over});

describe('addresses of the proxy', () => {
  it('puts the site port next to the secret in the host and keeps the proxy port', () => {
    expect(siteOrigin(BASE, 5173)).toBe('http://p5173-abcdefghijklmnopqrstuvwxyz.localhost:41234');
    expect(siteUrl(BASE, 3000, '/pricing?x=1')).toBe('http://p3000-abcdefghijklmnopqrstuvwxyz.localhost:41234/pricing?x=1');
    expect(siteUrl(BASE, 3000, 'about')).toBe('http://p3000-abcdefghijklmnopqrstuvwxyz.localhost:41234/about');
  });
  it('is empty for anything that is not a proxy origin or a port', () => {
    for (const bad of [null, undefined, '', 'http://example.com', 'http://p-short.localhost:1', 'https://p-abcdefghijklmnopqrstuvwxyz.localhost:41234', 'http://p-abcdefghijklmnopqrstuvwxyz.localhost:41234/x']) expect(siteOrigin(bad, 5173)).toBe('');
    expect(siteOrigin(BASE, 0)).toBe(''); expect(siteOrigin(BASE, 70000)).toBe(''); expect(siteOrigin(BASE, 1.5)).toBe('');
  });
  it('knows its own pages and nobody else\'s', () => {
    const mine = siteUrl(BASE, 5173, '/a');
    expect(isSiteUrl(mine, BASE, 5173)).toBe(true); expect(isSiteUrl(siteOrigin(BASE, 5173), BASE, 5173)).toBe(true);
    expect(isSiteUrl(siteUrl(BASE, 3000, '/a'), BASE, 5173)).toBe(false);
    expect(isSiteUrl(siteOrigin(BASE, 5173) + '.evil.example/x', BASE, 5173)).toBe(false);
    expect(isSiteUrl('http://p5173-abcdefghijklmnopqrstuvwxyz.localhost:41234@evil.example/', BASE, 5173)).toBe(false);
    expect(isProxyUrl(siteUrl(BASE, 3000, '/'), BASE)).toBe(true);
    expect(isProxyUrl('http://p5173-zzzzzzzzzzzzzzzzzzzzzzzzzz.localhost:41234/', BASE)).toBe(false);
    expect(isProxyUrl('http://p5173-abcdefghijklmnopqrstuvwxyz.localhost:41235/', BASE)).toBe(false);
    expect(isProxyUrl('https://example.com/', BASE)).toBe(false);
  });
  it('reads the path of a page without the host', () => {
    expect(pathOfUrl(siteUrl(BASE, 5173, '/dashboard?tab=2#top'), BASE, 5173)).toBe('/dashboard?tab=2#top');
    expect(pathOfUrl(siteOrigin(BASE, 5173), BASE, 5173)).toBe('/');
    expect(pathOfUrl('https://example.com/x', BASE, 5173)).toBeNull();
  });
});

describe('what the address field accepts', () => {
  it('takes a path, a bare word and a page of this site', () => {
    expect(parseAddress('/dashboard', BASE, 5173)).toEqual({ok: true, path: '/dashboard'});
    expect(parseAddress('pricing', BASE, 5173)).toEqual({ok: true, path: '/pricing'});
    expect(parseAddress('  ', BASE, 5173)).toEqual({ok: true, path: '/'});
    expect(parseAddress(siteUrl(BASE, 5173, '/a?b=1'), BASE, 5173)).toEqual({ok: true, path: '/a?b=1'});
  });
  it('refuses another host, another scheme, spaces, controls and long text with one calm line', () => {
    for (const text of ['https://example.com/', 'http://evil.example', '//evil.example/x', 'example.com/path', 'localhost:3000', 'javascript:alert(1)', 'a b', '/a\u0000b', '/a\\b', '/' + 'x'.repeat(MAX_PATH)]) expect(parseAddress(text, BASE, 5173)).toEqual({ok: false, text: 'Только страницы этого сайта'});
    expect(parseAddress(siteUrl(BASE, 3000, '/a'), BASE, 5173)).toEqual({ok: false, text: 'Только страницы этого сайта'});
  });
});

describe('window sizes', () => {
  it('the phone is the real screen until it is turned', () => {
    expect(windowOf('phone', false)).toMatchObject({emulated: false, userAgent: null});
    expect(windowOf('phone', true)).toMatchObject({width: 844, height: 390, emulated: true});
    expect(windowOf('tablet', false)).toMatchObject({width: 820, height: 1180}); expect(windowOf('tablet', true)).toMatchObject({width: 1180, height: 820});
    expect(windowOf('laptop', true)).toMatchObject({width: 1280, height: 800}); expect(canRotate('laptop')).toBe(false); expect(canRotate('tablet')).toBe(true);
    expect(windowOf('tablet', false).userAgent).not.toContain('Mobile'); expect(windowOf('laptop', false).userAgent).toContain('X11');
  });
  it('the viewport script forces the emulated width, rewrites the page\'s own meta, and refuses a width that is not one', () => {
    const script = viewportScript(1280);
    expect(script).toContain("width=1280"); expect(script).toContain('MutationObserver'); expect(script).toContain('meta[name="viewport"]'); expect(script).toContain('disconnect');
    expect(script).not.toMatch(/token|Authorization/i);
    for (const bad of [0, -5, 100, 5000, 1.5, NaN]) expect(viewportScript(bad)).toBe('');
  });
  it('a damaged memory falls back to the phone, portrait, the root', () => {
    expect(sanitizeMemory(null)).toEqual({size: 'phone', landscape: false, port: null, path: '/', versionChatId: null});
    expect(sanitizeMemory({size: 'laptop', landscape: true, port: 5173, path: '/a', versionChatId: 'c'})).toEqual({size: 'laptop', landscape: false, port: 5173, path: '/a', versionChatId: 'c'});
    expect(sanitizeMemory({size: 'huge', port: 70000, path: 'x', versionChatId: 5})).toEqual({size: 'phone', landscape: false, port: null, path: '/', versionChatId: null});
  });
});

describe('the runner', () => {
  it('names the steps in Russian and the one being done', () => {
    expect(stepText({code: 'install', params: {manager: 'npm'}, state: 'active'})).toBe('Ставлю зависимости (npm)…');
    expect(stepText({code: 'wait', params: {port: 5173}, state: 'active'})).toBe('Жду порт 5173…');
    expect(stepText({code: 'start', params: {label: 'npm run dev'}, state: 'done'})).toBe('Запускаю npm run dev…');
    const s = status({phase: 'installing', port: null, steps: [{code: 'detect', state: 'done'}, {code: 'install', params: {manager: 'pnpm'}, state: 'active'}]});
    expect(currentStepText(s)).toBe('Ставлю зависимости (pnpm)…'); expect(currentStepText(null)).toBe('Запускаю сайт…');
  });
  it('shows steps only while a start runs or after it failed, at most four', () => {
    const steps = Array.from({length: 6}, (_v, n) => ({code: n % 2 ? 'start' : 'detect', state: 'done' as const}));
    expect(visibleSteps(status({phase: 'running', steps}))).toEqual([]);
    expect(visibleSteps(status({phase: 'installing', steps}))).toHaveLength(4);
    expect(visibleSteps(status({phase: 'failed', steps}))).toHaveLength(4);
    expect(BUSY_PHASES.every(phase => isBusy(status({phase})))).toBe(true); expect(isBusy(status({phase: 'running'}))).toBe(false);
  });
  it('turns failure codes and reasons into sentences, never the technical text', () => {
    expect(failureLine(status({phase: 'failed', failure: {code: 'crashed', message: 'exit 1 at /srv/x'}}))).toBe('Приложение закрылось сразу после запуска.');
    expect(failureLine(status({phase: 'failed', failure: {code: 'weird'}}))).toBe('Не получилось запустить сайт.');
    expect(nothingLine(status({phase: 'nothing', nothing: {reason: 'cli'}}))).toContain('командной строки');
    expect(nothingLine(null)).toBe('Не нашёл, как запустить этот проект.');
  });
  it('picks the port: the asked one, the chosen one, the runner\'s, the first that listens', () => {
    const ports = [port(3000), port(5173, {listening: false}), port(8080, {manual: true, detected: false})];
    expect(pickPort({status: status(), ports, chosen: null})).toBe(5173);
    expect(pickPort({status: status(), ports, chosen: 3000})).toBe(3000);
    expect(pickPort({status: status(), ports, chosen: 9999})).toBe(5173);
    expect(pickPort({status: status(), ports, chosen: 3000, ask: 8080})).toBe(8080);
    expect(pickPort({status: status({phase: 'stopped', port: null}), ports, chosen: null})).toBe(3000);
    expect(pickPort({status: status({phase: 'stopped', port: null}), ports: [], chosen: null})).toBeNull();
    expect(pickPort({status: null, ports: [port(3000, {listening: false})], chosen: null})).toBeNull();
  });
  it('decides the state of the pane', () => {
    const base = {statusError: false, statusLoading: false, denied: false, ports: [] as PreviewPortEntry[] | null, port: null as number | null};
    expect(paneKind({...base, status: null, statusLoading: true})).toBe('loading');
    expect(paneKind({...base, status: null, ports: null})).toBe('loading');
    expect(paneKind({...base, status: null, statusError: true})).toBe('error');
    expect(paneKind({...base, status: status({phase: 'stopped', port: null})})).toBe('stopped');
    expect(paneKind({...base, status: status({phase: 'idle', port: null})})).toBe('stopped');
    expect(paneKind({...base, status: status({phase: 'installing', port: null})})).toBe('starting');
    expect(paneKind({...base, status: status({phase: 'running', port: null})})).toBe('starting');
    expect(paneKind({...base, status: status({phase: 'failed', port: null})})).toBe('failed');
    expect(paneKind({...base, status: status({phase: 'nothing', port: null})})).toBe('nosite');
    expect(paneKind({...base, status: status(), port: 5173})).toBe('ready');
    // a phone that may not read the runner still opens a port the project listens on
    expect(paneKind({...base, status: null, denied: true, ports: [port(3000)]})).toBe('ready');
    expect(paneKind({...base, status: null, denied: true})).toBe('stopped');
  });
  it('says the status once: the chip and the sheet subtitle', () => {
    expect(statusChip(status(), 5173)).toEqual({tone: 'ok', text: ':5173', port: 5173});
    expect(statusChip(status({phase: 'installing', port: null}), null)).toMatchObject({tone: 'busy', text: 'Запуск'});
    expect(statusChip(status({phase: 'failed', port: null}), null)).toMatchObject({tone: 'error', text: 'Ошибка'});
    expect(statusChip(status({phase: 'stopped', port: null}), null)).toEqual({tone: 'off', text: 'Не запущен', port: null});
    expect(runnerWord(status(), 5173)).toBe(':5173 · работает'); expect(runnerWord(status({phase: 'waiting', port: null}), null)).toBe('запускается');
    expect(runnerWord(status({phase: 'failed', port: null}), null)).toBe('ошибка'); expect(runnerWord(status({phase: 'stopped', port: null}), null)).toBe('остановлен');
  });
  it('lists the ports with where they came from', () => {
    expect(portList([port(8080, {manual: true, detected: false}), port(3000)])).toEqual({pages: [
      {port: 3000, title: ':3000', detail: 'найден у проекта', manual: false, listening: true, service: false, mine: false},
      {port: 8080, title: ':8080', detail: 'добавлен вами', manual: true, listening: true, service: false, mine: false},
    ], services: []});
  });
  const main = (n: number, over: Partial<PreviewPortEntry> = {}) => port(n, {owner: {kind: 'main'}, role: 'web', ...over});
  const task = (n: number, chatId: string, title: string, createdAt: number, over: Partial<PreviewPortEntry> = {}) => port(n, {owner: {kind: 'chat', chatId, title, createdAt}, role: 'web', ...over});
  it('names every port by its owner: the main site, then the task of the window, then tasks newest first; backends apart', () => {
    const ports = [task(5385, 'a', 'Каталог ...', 100), task(20001, 'b', 'Админка', 300), main(5340), main(3000, {role: 'api'}), task(6385, 'b', 'Админка', 300, {role: 'api'}), task(20311, 'c', 'Админка', 200)];
    const list = portList(ports, 'a');
    expect(list.pages.map(row => [row.port, row.title])).toEqual([[5385, 'Каталог'], [5340, 'Основной сайт'], [20001, 'Админка'], [20311, 'Админка · 2']]);
    expect(list.pages[0].mine).toBe(true); expect(list.pages[1].detail).toBe(':5340');
    expect(list.services.map(row => [row.port, row.title, row.detail])).toEqual([[3000, 'Основной сайт', ':3000 · служебный'], [6385, 'Админка', ':6385 · служебный']]);
    expect(portCaption(ports, 20311)).toBe('Админка'); expect(portCaption(ports, 5340)).toBe('Основной сайт'); expect(portCaption([port(1)], 1)).toBe('');
  });
  it('the main site is a page of the project folder: never a backend, never a task\'s copy; a task\'s window takes its own page', () => {
    const stopped = status({phase: 'stopped', port: null});
    const ports = [main(3000, {role: 'api'}), task(5385, 'a', 'A', 1), task(20001, 'b', 'B', 2), main(5340)];
    expect(pickPort({status: stopped, ports, chosen: null})).toBe(5340);
    expect(pickPort({status: stopped, ports: ports.filter(entry => entry.port !== 5340), chosen: null})).toBeNull();
    expect(pickPort({status: stopped, ports, chosen: null, chatId: 'b'})).toBe(20001);
    expect(pickPort({status: stopped, ports, chosen: null, chatId: 'zzz'})).toBeNull();
    // «Было» ignores a port remembered from a task's copy, a plain window keeps it
    expect(pickPort({status: stopped, ports, chosen: 5385, mainOnly: true})).toBe(5340);
    expect(pickPort({status: stopped, ports, chosen: 5385})).toBe(5385);
  });
  it('says why «Было» has no page and which pane states need it', () => {
    expect(beforeProblem('ready')).toBeNull(); expect(beforeProblem('starting')).toBeNull(); expect(beforeProblem('stopped')).toBe('stopped');
    expect(beforeText('stopped', {status: null, hasShot: true})).toEqual({title: 'Основной сайт не запущен', detail: 'Запустите его, чтобы увидеть, как было. Ниже снимок до правок.'});
    expect(beforeText('failed', {status: status({phase: 'failed', failure: {code: 'crashed'} as never}), hasShot: false}).detail).toBe('Приложение закрылось сразу после запуска.');
    expect(beforeText('error', {status: null, hasShot: false}).title).toBe('Не удалось открыть основной сайт');
  });
  it('checks a port the person typed', () => {
    expect(checkPort('5173')).toEqual({ok: true, port: 5173});
    for (const bad of ['', 'abc', '0', '65536', '123456', '-1', '1.5']) expect(checkPort(bad)).toEqual({ok: false, text: 'Нет такого порта'});
    expect(checkPort('3000', [3000])).toEqual({ok: false, text: 'Этот порт уже в списке'});
  });
  it('asks the runner of a copy by the task\'s chat and the main one by the project', () => {
    expect(scopeInput({projectId: 'p1'})).toEqual({projectId: 'p1'}); expect(scopeInput({projectId: 'p1', chatId: 'c9'})).toEqual({chatId: 'c9'});
  });
});

describe('versions', () => {
  it('reads the answers of accept', () => {
    expect(readAccept({ok: true, files: 3})).toEqual({kind: 'ok', files: 3}); expect(readAccept(null)).toEqual({kind: 'ok', files: 0});
    for (const code of ['made-up', 'conflict', 'main-dirty', 'nothing']) expect(readAccept({ok: false, code})).toEqual({kind: code});
    expect(readAccept({ok: false, code: 'failed', message: 'git: fatal /srv/x'})).toEqual({kind: 'failed', text: 'Не получилось принять версию. Попробуйте ещё раз'});
  });
  it('says what a copy changed and when there is something to decide', () => {
    expect(versionSummary({added: 42, removed: 7})).toBe('+42 −7');
    const info = {state: 'version' as const, hasCopy: true, added: 1, removed: 0, files: 1, behind: 0, mainBranch: 'main', fingerprint: 'f', working: false};
    expect(awaitsDecision(info)).toBe(true); expect(awaitsDecision({...info, state: 'rejected'})).toBe(false); expect(awaitsDecision(null)).toBe(false);
    expect(hasCopyToShow(info)).toBe(true); expect(hasCopyToShow({...info, hasCopy: false})).toBe(false); expect(hasCopyToShow({...info, state: 'main'})).toBe(false);
  });
  it('shows one line by priority: the error, the AI, the working agent, the newer main site', () => {
    expect(statusLineFor({error: 'Нет связи', aiWorking: true})).toBe('Нет связи');
    expect(statusLineFor({aiWorking: true, agentWorking: true})).toBe('ИИ разбирается…');
    expect(statusLineFor({agentWorking: true, behind: 2})).toBe('Агент работает, страница обновляется сама');
    expect(statusLineFor({behind: 3})).toBe('Основной сайт новее на 3'); expect(statusLineFor({behind: 0})).toBeNull();
  });
});

describe('the browser', () => {
  it('opens a stranger\'s address and never a loopback one (it holds the secret)', () => {
    expect(browserTarget('https://example.com/docs')).toBe('https://example.com/docs');
    for (const url of [siteUrl(BASE, 5173, '/'), 'http://localhost:3000/', 'http://127.0.0.1:8080/', 'http://[::1]/', 'http://0.0.0.0/', 'intent://x', 'tel:+700', 'file:///etc/passwd']) expect(browserTarget(url)).toBeNull();
  });
});
