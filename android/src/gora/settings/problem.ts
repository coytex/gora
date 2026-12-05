import type {SessionView} from '../contracts';
import {connectionBanner} from '../shell-state';

/**
 * The «connection problem» row of C00 (only when there is one): a dot, the title by what is wrong, what to do, and the action a tap
 * runs. The strip of the shell lives under the roots; on pushed pages of Настройки this row is the one place that says it.
 */
export type ProblemAction = 'reconnect' | 'updates' | 'pairing' | 'none';
export type ProblemRow = {key: 'offline' | 'server' | 'connecting' | 'revoked' | 'newer'; title: string; line: string; tone: 'warning' | 'danger'; action: ProblemAction};
const REVOKED = 'DEVICE_REVOKED_REMOVE_SSH_PUBLIC_KEY_WITH_OWNER';

export function problemRow(session: Pick<SessionView, 'phase' | 'problem' | 'busy' | 'restoring'> & {offline?: boolean}): ProblemRow | null {
  const problem = session.problem ?? null;
  if (problem === REVOKED) return {key: 'revoked', title: 'Телефон отключён', line: 'Подключите его заново', tone: 'danger', action: 'pairing'};
  if (problem === 'PROTOCOL_VERSION') return {key: 'newer', title: 'Сервер новее приложения', line: 'Обновите приложение', tone: 'warning', action: 'updates'};
  const banner = connectionBanner(session);
  if (!banner) return null;
  if (banner.kind === 'connecting') return {key: 'connecting', title: 'Подключаемся…', line: 'Это займёт несколько секунд', tone: 'warning', action: 'none'};
  return {key: banner.kind, title: 'Нет связи с сервером', line: banner.kind === 'offline' ? 'Проверьте интернет' : 'Сервер не отвечает, попробуйте ещё раз', tone: 'warning', action: 'reconnect'};
}
