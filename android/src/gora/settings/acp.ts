import type {AcpAgent, AcpAgentInput, AcpProbeResult, AcpTemplate, AcpToolVerdict} from '../contracts';

/** C18/C19 «Внешние агенты (ACP)»: the list line, the form and what a check says. Environment values are never on the phone. */
export const TOOL_WORD: Record<AcpToolVerdict, string | null> = {tools: 'вызывает инструменты', 'chat-only': 'не вызывает инструменты', unknown: null};
export function agentState(agent: AcpAgent): 'ready' | 'needs-login' | 'not-installed' | 'off' {
  if (!agent.enabled) return 'off';
  if (!agent.installed) return 'not-installed';
  return agent.available ? 'ready' : 'needs-login';
}
export const STATE_WORD = {ready: 'готов', 'needs-login': 'нужен вход', 'not-installed': 'не установлен', off: 'выключен'} as const;
export function agentLine(agent: AcpAgent, verdict?: AcpToolVerdict): string {
  const parts: string[] = [STATE_WORD[agentState(agent)]];
  if (agent.template === 'kimi' || agent.providerId === 'acp:kimi') parts.push('через провайдера Kimi');
  const tools = verdict ? TOOL_WORD[verdict] : null;
  if (tools && agentState(agent) === 'ready') parts.push(tools);
  return parts.join(' · ');
}
export type AcpDraft = {label: string; command: string; argsText: string; model: string; template: string | null; enabled: boolean;
  /** names that are stored (value «задана»), names typed now with a value; a value is typed once and never shown */
  stored: string[]; env: Array<{name: string; value: string}>; envChanged: boolean};
export const emptyAcp = (): AcpDraft => ({label: '', command: '', argsText: '', model: '', template: null, enabled: true, stored: [], env: [], envChanged: false});
export const fromTemplate = (template: AcpTemplate): AcpDraft => ({...emptyAcp(), label: template.label, command: template.command, argsText: template.args.join('\n'), template: template.id, env: template.envKeys.map(name => ({name, value: ''})), envChanged: template.envKeys.length > 0});
export const fromAgent = (agent: AcpAgent): AcpDraft => ({label: agent.label, command: agent.command, argsText: agent.args.join('\n'), model: agent.model ?? '', template: agent.template, enabled: agent.enabled, stored: agent.envKeys, env: [], envChanged: false});
export const argsOf = (text: string) => text.split('\n').map(line => line.trim()).filter(Boolean);
export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
export type AcpErrors = {label?: string; command?: string; env?: string};
export function acpErrors(draft: AcpDraft): AcpErrors {
  const errors: AcpErrors = {};
  if (!draft.label.trim()) errors.label = 'Введите название';
  if (!draft.command.trim()) errors.command = 'Введите команду';
  const names = draft.env.map(row => row.name.trim()).filter(Boolean);
  if (names.some(name => !ENV_NAME.test(name))) errors.env = 'Имя переменной: латиница, цифры и подчёркивание';
  else if (new Set(names).size !== names.length) errors.env = 'Имена переменных не должны повторяться';
  else if (draft.env.some(row => row.name.trim() && !row.value)) errors.env = 'У каждой переменной нужно значение';
  return errors;
}
export const acpChanged = (draft: AcpDraft, base: AcpDraft) => JSON.stringify({...draft, env: draft.env.length}) !== JSON.stringify({...base, env: base.env.length}) || draft.envChanged;
/** `env` goes only when the owner touched it: new rows replace the stored values (the server replaces all), an untouched list is omitted. */
export function toAcpInput(draft: AcpDraft): AcpAgentInput {
  const env = Object.fromEntries(draft.env.filter(row => row.name.trim() && row.value).map(row => [row.name.trim(), row.value]));
  return {label: draft.label.trim(), command: draft.command.trim(), args: argsOf(draft.argsText), model: draft.model.trim() || null, template: draft.template, enabled: draft.enabled, ...(draft.envChanged ? {env: Object.keys(env).length ? env : null} : {})};
}
/** The draft kept on the phone has no values: the names stay, the values are gone. */
export const withoutValues = (draft: AcpDraft): AcpDraft => ({...draft, env: draft.env.map(row => ({name: row.name, value: ''}))});
export function probeText(result: AcpProbeResult): string {
  if (!result.ok) return result.error ? `Не отвечает: ${result.error.split('\n')[0].slice(0, 100)}` : 'Не отвечает';
  const parts: string[] = [];
  if (result.authenticated === false) parts.push('Нужен вход');
  else parts.push('Входит');
  if (result.authMethods.length && result.authenticated !== true) parts.push(result.authMethods.map(method => method.name).join(', '));
  if (result.models.length) parts.push(`моделей ${result.models.length}`);
  return parts.length > 1 ? `${parts[0]}: ${parts.slice(1).join('; ')}` : parts[0];
}
/** An authentication method the phone can run: a plain one is for `authenticateAgent`, a terminal one for `startAgentTerminalLogin`. */
export const loginMethod = (result: AcpProbeResult | null) => result?.authMethods[0] ?? null;
