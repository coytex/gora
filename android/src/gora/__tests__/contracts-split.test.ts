import {MUTATIONS, CHAT_MUTATIONS, PROJECT_MUTATIONS, SETTINGS_MUTATIONS, LIFE_MUTATIONS, ApiError, GORA_NATIVE_METHODS, ERROR_CODES, type ProcedurePath} from '../contracts';
import * as api from '../contracts/api';
import {NativeGoraBridge} from '../GoraNative';
import {roleForbidden} from '../device-access';
import type {RawGoraNative} from '../types';

const prefix = (path: string) => path.split('.')[0];
describe('contracts/api.ts is split into api-chat, api-project, api-settings and api-life', () => {
  it('keeps every mutation of the old file (the union is the same set, no part lost or duplicated)', () => {
    const parts = [...CHAT_MUTATIONS, ...PROJECT_MUTATIONS, ...SETTINGS_MUTATIONS, ...LIFE_MUTATIONS];
    expect(new Set(parts).size).toBe(parts.length);
    expect(MUTATIONS.size).toBe(parts.length);
    for (const path of ['chats.create', 'chats.archive', 'projectOrchestrator.cancelTask', 'previewVersion.accept', 'waiting.hideResults', 'diary.entriesCreate', 'fileManager.trash', 'finance.liabilities.paymentCreate', 'runtime.revokeDevice', 'macExecutor.stopAll', 'subagents.saveDefaults', 'projects.createNew'] as ProcedurePath[]) expect(MUTATIONS.has(path)).toBe(true);
    expect(MUTATIONS.has('chats.list' as ProcedurePath)).toBe(false);
  });
  it('puts each procedure in the part of its area', () => {
    expect(CHAT_MUTATIONS.every(path => ['chats', 'documentChat', 'chatModes', 'waiting', 'claude', 'limits'].includes(prefix(path)))).toBe(true);
    expect(PROJECT_MUTATIONS.every(path => ['projects', 'projectOrchestrator', 'runs', 'passport', 'results', 'previewVersion', 'preview', 'goalBoard', 'subagents', 'chats', 'changes', 'files', 'terminal'].includes(prefix(path)))).toBe(true);
    expect(SETTINGS_MUTATIONS.every(path => ['runtime', 'updates', 'subagents', 'openaiCompatible', 'macExecutor', 'claude', 'codex', 'models', 'providers', 'providerConnect', 'projectOrchestrator', 'runs', 'claudeSettings', 'i18n', 'skills', 'superpowers', 'commands', 'agents', 'mcpPolicy', 'acpAgents', 'limits', 'voice', 'secrets', 'plugins', 'localModels'].includes(prefix(path)))).toBe(true);
    expect(LIFE_MUTATIONS.every(path => ['diary', 'spaceLibrary', 'assets', 'memory', 'people', 'goals', 'habits', 'calendar', 'boards', 'finance', 'fileManager'].includes(prefix(path)))).toBe(true);
  });
  it('api.ts re-exports every part, and the undo procedures of the new server are in the contract', () => {
    expect(api.MUTATIONS).toBe(MUTATIONS);
    expect(api.CHAT_MUTATIONS).toBe(CHAT_MUTATIONS);
    expect(MUTATIONS.has('previewVersion.reopen' as ProcedurePath)).toBe(true);
    expect(MUTATIONS.has('waiting.unhideResults' as ProcedurePath)).toBe(true);
    // S-A3 (the undo of «Скрыть») and the stop of a conversation's answer; helpers for the number on the pill are a read.
    expect(MUTATIONS.has('projectOrchestrator.undismissTask' as ProcedurePath)).toBe(true);
    expect(MUTATIONS.has('runs.cancel' as ProcedurePath)).toBe(true);
    expect(MUTATIONS.has('subagents.activeRuns' as ProcedurePath)).toBe(false);
  });
});

describe('native N1 and N4 are in the bridge contract', () => {
  it('names setSecureScreen among the native methods and DEVICE_ROLE_FORBIDDEN among the error codes', () => {
    expect(GORA_NATIVE_METHODS).toContain('setSecureScreen');
    expect(ERROR_CODES).toContain('DEVICE_ROLE_FORBIDDEN');
  });
  const bridgeFor = (reject: unknown) => new NativeGoraBridge({rpc: jest.fn().mockRejectedValue(reject), setSecureScreen: jest.fn().mockResolvedValue(undefined)} as unknown as RawGoraNative, {addListener: () => ({remove: () => {}})});
  it('a native role refusal reaches JS as an ApiError whose detail carries area, reason and role', async () => {
    const failure = await bridgeFor({code: 'DEVICE_ROLE_FORBIDDEN', message: 'area=terminal;reason=area;role=viewer'}).rpc('terminal.write', '{}', true).catch(error => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure.code).toBe('DEVICE_ROLE_FORBIDDEN');
    expect(roleForbidden(failure)).toEqual({area: 'terminal', reason: 'area', role: 'viewer'});
  });
  it('other failures keep only their code (the native message of a sign-out is never kept)', async () => {
    const failure = await bridgeFor({code: 'FORBIDDEN', message: 'Gora protocol: FORBIDDEN'}).rpc('chats.list', '{}', false).catch(error => error);
    expect(failure.code).toBe('FORBIDDEN');
    expect(failure.detail).toBeUndefined();
  });
  it('setSecureScreen goes to the native module', async () => {
    const native = {setSecureScreen: jest.fn().mockResolvedValue(undefined)};
    await new NativeGoraBridge(native as unknown as RawGoraNative, {addListener: () => ({remove: () => {}})}).setSecureScreen(true);
    expect(native.setSecureScreen).toHaveBeenCalledWith(true);
  });
});
