import {bridge} from '../native';

/**
 * «Режим новых агентов» (C21): Агент или План for the conversations this phone creates. It lives on the phone only (the desktop keeps its own
 * in the browser store; the server has no such setting), in the vault's draft store, so it survives a restart. The chat stream reads it.
 */
export type AgentMode = 'agent' | 'plan';
const KEY = 'gora:new-agent-mode';
let memory: AgentMode | null = null;
const listeners = new Set<(mode: AgentMode) => void>();
export async function getAgentMode(): Promise<AgentMode> {
  if (memory) return memory;
  try {
    const draft = await Promise.race([bridge.readFormDraft(KEY), new Promise<null>(resolve => setTimeout(() => resolve(null), 1200))]);
    memory = draft?.body === 'plan' ? 'plan' : 'agent';
  } catch {memory = 'agent';}
  return memory;
}
export async function setAgentMode(mode: AgentMode): Promise<void> {
  memory = mode; listeners.forEach(listener => listener(mode));
  try {await bridge.writeFormDraft(KEY, {title: '', body: mode, fields: {}, intent: null});} catch {/* locked: the memory copy still works until the app closes */}
}
export const onAgentMode = (listener: (mode: AgentMode) => void) => {listeners.add(listener); return () => {listeners.delete(listener);};};
export const resetAgentMode = () => {memory = null;};
