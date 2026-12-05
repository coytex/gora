import {ApiError} from '../contracts/errors';
import {
  AREA_NAMES, DEVICE_AREAS, PRESET_AREAS, accessState, canRead, canWrite, levelOf, noteForbidden, parseForbiddenDetail, refreshAccess, resetAccess, roleForbidden, roleFromWhoami, setRole,
} from '../device-access';
import {NO_ACCESS_TITLE, noAccessReason} from '../../components/NoAccess';
import {ERRORS_RU} from '../errors-ru';
import {DENIED as NATIVE_DENIED_NOT_USED} from '../../native';
import {DENIED_CODES} from '../contracts/errors';

jest.mock('../../native', () => ({DENIED: ['UNAUTHORIZED', 'FORBIDDEN'], call: jest.fn(), errorCode: (e: {code?: string}) => e?.code ?? '', errorText: String}));
beforeEach(() => resetAccess());

describe('device role (useDeviceAccess): the source is runtime.whoami, the fallback the role map', () => {
  it('knows nothing until the server or a refusal says so: everything is allowed', () => {
    expect(accessState().known).toBe(false);
    for (const area of DEVICE_AREAS) {expect(canRead(area)).toBe(true); expect(canWrite(area)).toBe(true);}
  });
  it('reads the role from whoami (SD1)', () => {
    const role = roleFromWhoami({identity: {kind: 'device'}, role: {preset: 'viewer', areas: {chats: 'read', projects: 'read', hub: 'read', files: 'read'}}});
    expect(role?.preset).toBe('viewer');
    setRole(role);
    expect(accessState()).toMatchObject({known: true, source: 'server'});
    expect(canRead('chats')).toBe(true); expect(canWrite('chats')).toBe(false);
    expect(canRead('settings')).toBe(false);
    expect(levelOf('terminal')).toBe('none');
  });
  it('a preset without areas is read from the role map; a malformed or missing role is ignored (an older server)', () => {
    expect(roleFromWhoami({role: {preset: 'projects'}})?.areas).toEqual(PRESET_AREAS.projects);
    expect(roleFromWhoami({})).toBeNull();
    expect(roleFromWhoami(null)).toBeNull();
    expect(roleFromWhoami({role: {preset: 5}})).toBeNull();
    expect(roleFromWhoami({role: {preset: 'custom'}})).toBeNull();
    setRole(roleFromWhoami({}));
    expect(accessState().known).toBe(false);
  });
  it('custom roles keep their own levels; unknown level words become none', () => {
    const role = roleFromWhoami({role: {preset: 'custom', areas: {chats: 'full', files: 'read', hub: 'banana'}}})!;
    expect(role.areas).toMatchObject({chats: 'full', files: 'read', hub: 'none', mac: 'none'});
  });
  it('the role map mirrors the server presets: owner everything, projects four areas, viewer read-only', () => {
    expect(Object.values(PRESET_AREAS.owner).every(level => level === 'full')).toBe(true);
    expect(PRESET_AREAS.projects).toMatchObject({chats: 'full', projects: 'full', terminal: 'full', files: 'full', hub: 'none', settings: 'none'});
    expect(PRESET_AREAS.viewer).toMatchObject({chats: 'read', projects: 'read', files: 'read', hub: 'read', terminal: 'none', settings: 'none'});
    expect(Object.keys(AREA_NAMES).sort()).toEqual([...DEVICE_AREAS].sort());
  });
});

describe('a refusal (DEVICE_ROLE_FORBIDDEN, native N1)', () => {
  it('parses the machine fields and ignores anything odd', () => {
    expect(parseForbiddenDetail('area=files;reason=path;role=viewer')).toEqual({area: 'files', reason: 'path', role: 'viewer'});
    expect(parseForbiddenDetail('area=Файлы;reason=ar ea;role=Owner')).toEqual({area: null, reason: null, role: null});
    expect(parseForbiddenDetail('area=nothing;role=viewer')).toEqual({area: null, reason: null, role: 'viewer'});
    expect(parseForbiddenDetail(undefined)).toEqual({area: null, reason: null, role: null});
  });
  it('is found inside an ApiError with a detail and inside a raw native rejection; other errors are not refusals', () => {
    expect(roleForbidden(new ApiError('DEVICE_ROLE_FORBIDDEN', 'files.list', 'area=files;reason=path;role=viewer'))).toEqual({area: 'files', reason: 'path', role: 'viewer'});
    expect(roleForbidden({code: 'DEVICE_ROLE_FORBIDDEN', message: 'area=mac;reason=area;role=projects'})).toEqual({area: 'mac', reason: 'area', role: 'projects'});
    expect(roleForbidden(new ApiError('DEVICE_ROLE_FORBIDDEN'))).toEqual({area: null, reason: null, role: null});
    expect(roleForbidden(new ApiError('FORBIDDEN'))).toBeNull();
    expect(roleForbidden(new Error('boom'))).toBeNull();
    expect(roleForbidden(null)).toBeNull();
  });
  it('does not end the session: it is in no sign-out list and its text is not «владелец отозвал»', () => {
    expect(DENIED_CODES).not.toContain('DEVICE_ROLE_FORBIDDEN');
    expect(NATIVE_DENIED_NOT_USED).not.toContain('DEVICE_ROLE_FORBIDDEN');
    expect(ERRORS_RU.DEVICE_ROLE_FORBIDDEN).toBeTruthy();
    expect(ERRORS_RU.DEVICE_ROLE_FORBIDDEN).not.toMatch(/отозвал/u);
    // A plain 403 refuses one call (2026-12-02): it neither signs the phone out nor claims the owner revoked it.
    expect(DENIED_CODES).not.toContain('FORBIDDEN');
    expect(ERRORS_RU.FORBIDDEN).not.toMatch(/отозвал/u);
  });
  it('one refusal for a preset role teaches the whole role map', () => {
    noteForbidden({area: 'settings', reason: 'area', role: 'viewer'});
    expect(accessState()).toMatchObject({known: true, source: 'refusal'});
    expect(canWrite('projects')).toBe(false);
    expect(canRead('projects')).toBe(true);
    expect(canRead('settings')).toBe(false);
  });
  it('for a custom or unknown role only the refused area is closed (read-only keeps reading)', () => {
    noteForbidden({area: 'terminal', reason: 'area', role: 'custom'});
    expect(canRead('terminal')).toBe(false);
    expect(canRead('chats')).toBe(true);
    noteForbidden({area: 'files', reason: 'read-only', role: 'custom'});
    expect(canRead('files')).toBe(true);
    expect(canWrite('files')).toBe(false);
    noteForbidden({area: null, reason: 'area', role: null});
    expect(canWrite('chats')).toBe(true);
  });
  it('a role the server reported is not overwritten by a refusal map, only lowered for the refused area', () => {
    setRole({preset: 'custom', areas: {...PRESET_AREAS.owner}});
    noteForbidden({area: 'mac', reason: 'owner-only', role: 'viewer'});
    expect(accessState().source).toBe('server');
    expect(canRead('mac')).toBe(false);
    expect(canWrite('chats')).toBe(true);
  });
  it('«Проверить снова» re-reads the role; an offline or old server keeps what is known', async () => {
    noteForbidden({area: 'settings', reason: 'area', role: 'viewer'});
    await refreshAccess(async () => ({role: {preset: 'owner'}}));
    expect(accessState()).toMatchObject({source: 'server'});
    expect(canWrite('settings')).toBe(true);
    await refreshAccess(async () => {throw new Error('offline');});
    expect(canWrite('settings')).toBe(true);
    await refreshAccess(async () => ({}));
    expect(canWrite('settings')).toBe(true);
  });
});

describe('the words of NoAccess', () => {
  it('says «Нет доступа для этого телефона» once, and the reason from what was refused', () => {
    expect(NO_ACCESS_TITLE).toBe('Нет доступа для этого телефона');
    expect(noAccessReason({area: 'settings', reason: 'area', role: 'viewer'})).toBe('Роль «Только просмотр» не включает «Настройки».');
    expect(noAccessReason({area: 'files', reason: 'path', role: 'viewer'})).toMatch(/папка недоступна/u);
    expect(noAccessReason({area: 'projects', reason: 'read-only', role: 'viewer'})).toBe('Нужен полный доступ к «Проекты», сейчас только просмотр.');
    expect(noAccessReason({area: null, reason: 'owner-only', role: null})).toMatch(/владельца/u);
    expect(noAccessReason(null, 'Терминал')).toBe('Роль телефона не открывает раздел «Терминал».');
    expect(noAccessReason(null)).toBe('Роль телефона не открывает этот раздел.');
  });
});
