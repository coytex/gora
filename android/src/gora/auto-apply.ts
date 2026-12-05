import {call} from '../native';
import {callOptional} from './capabilities';

/**
 * The project's switch «Добавлять готовую работу в сайт сразу» (`results.autoApply` / `results.setAutoApply`). A server without the
 * procedure gives `null` / `{ok:false, missing:true}` and the screen shows no switch (an older server only knows the manual way).
 */
export const autoApplyApi = {
  get: async (projectId: string): Promise<boolean | null> => {
    const result = await callOptional(call, 'results.autoApply', {projectId}, false);
    if (!result.ok) return null;
    const on = (result.value as {on?: unknown} | null)?.on;
    return typeof on === 'boolean' ? on : null;
  },
  set: async (projectId: string, on: boolean): Promise<{ok: true; on: boolean} | {ok: false; missing: boolean}> => {
    const result = await callOptional(call, 'results.setAutoApply', {projectId, on});
    if (!result.ok) return {ok: false, missing: result.missing};
    const value = (result.value as {on?: unknown} | null)?.on;
    return {ok: true, on: typeof value === 'boolean' ? value : on};
  },
};
