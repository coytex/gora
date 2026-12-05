import {ApiError} from '../src/gora/contracts/errors';

/**
 * Fixture data of the third part of Настройки: devices and the log of access, agent tokens, the Mac, updates of the server, the
 * versions. The screen id picks the situation: `devices-empty`, `devices-legacy` (no `runtime.access.overview`: the bare list), `device-*`,
 * `access-log-*`, `tokens-*`, `mac-*`, `server-updates-*`, `*-viewer` (no devices, no Mac), `*-readonly` (a custom role that reads
 * devices, the Mac and settings but writes nothing). Everything is fictional; addresses are `.invalid`.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;
type Handler = (input: Row) => unknown;
const params = new URLSearchParams(globalThis.location?.search ?? '');
const screen = params.get('screen') || 'home';
const viewer = params.get('role') === 'viewer' || /viewer/.test(screen);
const closed = /closed/.test(screen);
const readonly = /readonly/.test(screen);
const forbid = (area: string, reason = 'area') => new ApiError('DEVICE_ROLE_FORBIDDEN', undefined, `area=${area};reason=${reason};role=${viewer ? 'viewer' : 'custom'}`);
const read = (area: 'devices' | 'mac' | 'settings') => {if (viewer || closed) throw forbid(area);};
const write = (area: 'devices' | 'mac' | 'settings') => {read(area); if (readonly) throw forbid(area, 'read-only');};
const minutes = (n: number) => Date.now() - n * 60_000;
const days = (n: number) => minutes(n * 1440);

// ---------- devices ----------
const PRESETS: Record<string, Row> = {
  owner: {areas: Object.fromEntries(['chats', 'projects', 'terminal', 'files', 'hub', 'settings', 'devices', 'mac', 'vault'].map(area => [area, 'full'])), fileScope: 'server'},
  projects: {areas: {chats: 'full', projects: 'full', terminal: 'full', files: 'full', hub: 'none', settings: 'none', devices: 'none', mac: 'none', vault: 'none'}, fileScope: 'files-and-projects'},
  viewer: {areas: {chats: 'read', projects: 'read', terminal: 'none', files: 'read', hub: 'read', settings: 'none', devices: 'none', mac: 'none', vault: 'none'}, fileScope: 'files-and-projects'},
};
const CUSTOM: Row = {areas: {chats: 'full', projects: 'read', terminal: 'none', files: 'read', hub: 'read', settings: 'read', devices: 'read', mac: 'none', vault: 'none'}, fileScope: 'projects'};
const device = (id: string, label: string, platform: string, preset: string, extra: Row = {}): Row => ({
  id, label, platform, createdAt: days(40), lastSeenAt: minutes(3), revokedAt: null, role: preset === 'custom' ? {preset, permissions: CUSTOM} : {preset}, permissions: preset === 'custom' ? CUSTOM : PRESETS[preset],
  current: false, sessions: [], ...extra,
});
const selfPreset = readonly ? 'custom' : /self-viewer|devices-viewer|device-self-viewer/.test(screen) ? 'viewer' : /self-custom/.test(screen) ? 'custom' : 'owner';
let DEVICES: Row[] = [
  device('dev-pixel-8', 'Pixel 8', 'android', selfPreset, {current: true, sessions: [{id: 's1', connectedAt: minutes(30)}]}),
  device('dev-macbook', 'MacBook Pro', 'darwin', 'owner', {lastSeenAt: minutes(40), createdAt: days(80)}),
  device('dev-tablet', 'Планшет Lenovo', 'android', 'viewer', {lastSeenAt: days(2), createdAt: days(20)}),
  device('dev-old', 'Старый Redmi', 'android', 'custom', {lastSeenAt: days(9), createdAt: days(60)}),
  device('dev-samsung', 'Samsung A52', 'android', 'projects', {lastSeenAt: days(12), revokedAt: days(11), createdAt: days(90)}),
  device('dev-work', 'Рабочий планшет', 'android', 'viewer', {lastSeenAt: days(31), revokedAt: days(30), createdAt: days(120)}),
];
if (/devices-empty|device-self-single|server-none/.test(screen)) DEVICES = DEVICES.filter(item => item.id === 'dev-pixel-8');
const ownerCount = () => DEVICES.filter(item => !item.revokedAt && item.role.preset === 'owner').length;

// ---------- the log of access ----------
const entry = (n: number, at: number, action: string, targetKind: string, targetId: string, detail: Row | null, actor: string | null = 'dev-pixel-8'): Row => ({id: 'a' + n, at, actorDeviceId: actor, action, targetKind, targetId, detail});
const AUDIT: Row[] = [
  entry(1, minutes(25), 'role-changed', 'device', 'dev-tablet', {role: {preset: 'viewer'}, label: 'Планшет Lenovo'}),
  entry(2, minutes(80), 'disconnected', 'device', 'dev-macbook', {label: 'MacBook Pro'}),
  entry(3, days(1) - 3_600_000, 'token-created', 'agent-token', 't1', {name: 'ci', scopes: ['runs:start', 'runs:read']}),
  entry(4, days(1) - 7_200_000, 'renamed', 'device', 'dev-old', {from: 'Redmi', to: 'Старый Redmi'}),
  entry(5, days(3), 'revoked', 'device', 'dev-samsung', {label: 'Samsung A52'}),
  entry(6, days(3) + 600_000, 'revoked', 'agent-token', 't2', {name: 'nightly-report'}),
  entry(7, days(9), 'paired', 'device', 'dev-tablet', {label: 'Планшет Lenovo', platform: 'android'}, null),
  entry(8, days(9) + 60_000, 'pairing-issued', 'device', 'dev-pixel-8', null),
  entry(9, days(12), 'token-created', 'locked-assistant-token', 'g1', {subChatId: 'x'}),
  entry(10, days(30), 'paired', 'device', 'dev-macbook', {label: 'MacBook Pro'}, null),
];
const forceMore = (limit: number) => Array.from({length: Math.min(limit, 500)}, (_, i) => i < AUDIT.length ? AUDIT[i] : entry(100 + i, days(30 + i), 'disconnected', 'device', 'dev-macbook', {label: 'MacBook Pro'}));
const auditList = (limit: number) => /access-log-empty/.test(screen) ? [] : /access-log-more/.test(screen) ? forceMore(limit) : AUDIT.slice(0, limit);

// ---------- agent tokens ----------
const TOKENS: Row[] = /tokens-empty/.test(screen) ? [] : [
  {id: 't1', name: 'ci', scopes: ['runs:start', 'runs:read'], createdBy: 'dev-pixel-8', createdAt: days(1), expiresAt: days(-60), lastSeenAt: minutes(300), revokedAt: null},
  {id: 't2', name: 'nightly-report', scopes: ['runs:read', 'tasks:read', 'chats:read'], createdBy: 'dev-macbook', createdAt: days(40), expiresAt: null, lastSeenAt: days(5), revokedAt: days(3)},
  {id: 't3', name: 'old-script', scopes: ['runs:start'], createdBy: 'server-cli', createdAt: days(200), expiresAt: days(10), lastSeenAt: days(30), revokedAt: null},
];

// ---------- the Mac ----------
const standing = {deviceId: 'mac-1', connected: true, mode: 'standing', scopes: ['terminal', 'files.rw', 'ui.app'], deadlineAt: Date.now() + 95 * 60_000, vaultPaused: false, activeGrants: 2, grants: []};
const onRequest = {...standing, mode: 'on-request', scopes: [], deadlineAt: null, activeGrants: 0};
const macStatus = () => {
  if (/mac-off/.test(screen)) return {available: true, connected: false, devices: []};
  if (/mac-disabled/.test(screen)) return {available: false, connected: false};
  if (/mac-request/.test(screen)) return {available: true, connected: true, devices: [onRequest]};
  return {available: true, connected: true, devices: [standing]};
};
const OPS = [['terminal.spawn', 'npm test (в ~/site)', 'success'], ['files.write', 'index.html', 'success'], ['ui.click', 'Кнопка «Сохранить» в Pages', 'success'], ['files.trash', 'old.log', 'rejected'], ['browser.navigate', 'docs.example.invalid', 'error'], ['ui.screenshot', 'Окно Finder', 'success']];
const activity = (limit: number) => Array.from({length: Math.min(limit, 45)}, (_, i) => {const [op, summary, result] = OPS[i % OPS.length]; return {id: 'm' + i, at: Date.now() - (i * 37 + 4) * 60_000, kind: 'command', deviceId: 'mac-1', op, summary, result};});

// ---------- updates of the server ----------
const release = (product: string, version: string, build: number, size: number, extra: Row = {}): Row => ({product, channel: 'stable', version, build, size, publishedAt: new Date(days(Math.max(1, 49 - build)) ).toISOString(), verified: true, isLatest: false, compatible: true, ...extra});
const UPDATES = () => /server-updates-empty/.test(screen) ? {channel: 'stable', serverVersion: '1.4.2', hasKey: true, releases: []} : {channel: serverChannel, serverVersion: '1.4.2', hasKey: true, releases: [
  release('android-arm64', '2.0.0-beta.46', 46, 58_000_000, {verified: false}), release('android-arm64', '2.0.0-beta.48', 48, 61_000_000, {isLatest: true}), release('android-arm64', '2.0.0-beta.47', 47, 60_000_000),
  release('desktop-mac-arm64', '0.9.4', 94, 148_000_000, {isLatest: true}), release('desktop-mac-arm64', '0.9.3', 93, 147_000_000, {compatible: false}),
]};
let serverChannel: 'stable' | 'beta' = 'stable';
const oldServer = /oldserver/.test(screen);

export const serverHandlers: Record<string, Handler> = {
  'runtime.access.overview': () => {
    read('devices');
    if (/devices-legacy/.test(screen)) throw new ApiError('PROCEDURE_MISSING');
    if (/devices-error/.test(screen)) throw new ApiError('RPC_ERROR');
    return {devices: DEVICES, agentTokens: TOKENS, lockedAssistant: [], audit: auditList(100), ownerCount: ownerCount(), sessionsAvailable: true};
  },
  'runtime.listDevices': () => {read('devices'); return DEVICES.map(item => ({id: item.id, label: item.label, platform: item.platform, createdAt: item.createdAt, lastSeenAt: item.lastSeenAt, revokedAt: item.revokedAt, sessions: item.sessions}));},
  'runtime.access.audit': i => {read('devices'); if (/access-log-error/.test(screen)) throw new ApiError('RPC_ERROR'); return auditList(i.limit ?? 100);},
  'runtime.access.rename': i => {write('devices'); const found = DEVICES.find(item => item.id === i.deviceId); if (found) found.label = i.label; return {...found};},
  'runtime.access.setRole': i => {
    write('devices');
    const found = DEVICES.find(item => item.id === i.deviceId); if (!found) throw new ApiError('RPC_ERROR');
    found.role = i.role.preset === 'custom' ? {preset: 'custom', permissions: i.role.permissions} : {preset: i.role.preset};
    found.permissions = i.role.preset === 'custom' ? i.role.permissions : PRESETS[i.role.preset];
    return {...found};
  },
  'runtime.access.disconnect': i => {write('devices'); return {deviceId: i.deviceId, closed: 1, self: i.deviceId === 'dev-pixel-8'};},
  'runtime.access.revokeDevice': i => {write('devices'); const found = DEVICES.find(item => item.id === i.deviceId); if (found) found.revokedAt = Date.now(); return {deviceId: i.deviceId, revoked: true, alreadyRevoked: false, self: false};},
  'runtime.agentTokens.list': () => {read('devices'); if (/tokens-error/.test(screen)) throw new ApiError('RPC_ERROR'); return TOKENS;},
  'runtime.agentTokens.create': i => {write('devices'); if (/tokens-fail/.test(screen)) throw new ApiError('RPC_ERROR'); const record = {id: 't' + (TOKENS.length + 1), name: i.name, scopes: i.scopes ?? [], createdBy: 'dev-pixel-8', createdAt: Date.now(), expiresAt: i.ttlDays ? Date.now() + i.ttlDays * 86_400_000 : null, lastSeenAt: null, revokedAt: null}; TOKENS.unshift(record); return {token: 'gat_9f3k2example0only0preview0value', ...record};},
  'runtime.agentTokens.revoke': i => {write('devices'); const found = TOKENS.find(item => item.id === i.tokenId); if (found) found.revokedAt = Date.now(); return {};},
  'runtime.agentTokens.scopes': () => ['runs:start', 'runs:cancel', 'runs:read', 'tasks:read', 'chats:read', 'models:read'],
  'runtime.lockedAssistant.status': () => ({active: true, tokenId: 'g1'}),
  'macExecutor.status': () => {read('mac'); if (/mac-error/.test(screen)) throw new ApiError('RPC_ERROR'); if (/mac-old/.test(screen)) throw new ApiError('HTTP_404'); return macStatus();},
  'macExecutor.activity': i => {read('mac'); if (/mac-old/.test(screen)) throw new ApiError('HTTP_404'); return {available: true, entries: /mac-empty/.test(screen) ? [] : activity(i.limit ?? 40)};},
  'macExecutor.stopAll': () => {write('mac'); return {available: true, devices: 1, revoked: 2, delivered: 1};},
  'debug.getSystemInfo': () => ({version: '1.4.2', platform: 'linux', arch: 'x64'}),
  'updates.list': () => {read('settings'); if (oldServer) throw new ApiError('PROCEDURE_MISSING'); if (/server-updates-error/.test(screen)) throw new ApiError('RPC_ERROR'); return UPDATES();},
  // «Состояние Gora»: `status-warn` (memory above the threshold), `status-quiet` (nothing runs, no MCP or servers read), `status-old` (a server without the procedure).
  'system.status': () => {
    read('settings');
    if (/status-old/.test(screen)) throw new ApiError('PROCEDURE_MISSING');
    const GB = 1024 ** 3, warn = /status-warn/.test(screen), quiet = /status-quiet/.test(screen);
    return {at: Date.now() - 4000, memory: {heapUsed: (warn ? 1.65 : 0.62) * GB, heapLimit: 2 * GB, rss: (warn ? 2.4 : 1.1) * GB}, uptimeSec: warn ? 3 * 3600 + 1260 : 2 * 86400 + 4 * 3600,
      runs: quiet ? {active: 0, subagents: 0} : {active: 4, subagents: 2}, terminals: quiet ? 0 : 2,
      mcp: quiet ? null : {connected: ['filesystem', 'github', 'linear', 'playwright'], total: 5, checkedAt: Date.now() - 600_000}, servers: quiet ? null : {total: 2, reachable: 2, names: ['gora-home', 'gora-edge']}};
  },
  'updates.channel': () => ({channel: serverChannel, channels: ['stable', 'beta']}),
  'updates.setChannel': i => {write('settings'); if (/server-updates-fail/.test(screen)) throw new ApiError('RPC_ERROR'); serverChannel = i.channel; return {channel: serverChannel};},
};
