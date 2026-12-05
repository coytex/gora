import React from 'react';
import {useResource} from '../../../api';
import {rpcPath} from '../../../native';
import {useScreenActive} from '../../../nav';
import {procedureMissing} from '../../../gora/capabilities';
import {read} from '../../../gora/settings/access';
import {updatedText} from '../../../gora/settings/limits';
import {isStatus, MEMORY_WARNING_TEXT, memoryWarning, STATUS_POLL_MS, statusRows} from '../../../gora/settings/status';
import type {SystemStatus} from '../../../gora/contracts';
import {NoAccess, ErrorState, LoadingState} from '../../../ui';
import {InfoRow, Note, Section, SettingsPage, useGuard} from '../kit';

/**
 * «Состояние Gora»: runs and helpers, terminals, memory, MCP, servers and how long the server has been up, read from `system.status`
 * every ten seconds while the page is open. A calm warning appears only when the memory passes the threshold; nothing else is coloured.
 * A server that has no `system.status` gets one quiet sentence, never an error.
 */
export function StatusScreen() {
  const active = useScreenActive(), guard = useGuard(read('settings'), 'Состояние Gora', 'settings');
  const res = useResource<SystemStatus>(guard ? null : rpcPath('system.status', {}), {active, poll: STATUS_POLL_MS, cache: false});
  if (guard) return guard;
  if (res.forbidden && !res.data) return <SettingsPage title="Состояние Gora"><NoAccess info={res.forbidden} section="Настройки"/></SettingsPage>;
  const old = !res.data && !!res.code && procedureMissing({code: res.code}), status = isStatus(res.data) ? res.data : null;
  const rows = status ? statusRows(status) : [];
  return <SettingsPage title="Состояние Gora" subtitle={status ? updatedText(status.at) ?? undefined : undefined} onRefresh={() => void res.reload()} refreshing={res.refreshing}>
    {res.loading && !res.data ? <LoadingState rows={5} rowHeight={56}/> : null}
    {old ? <Note text="Этот сервер ещё не отдаёт своё состояние. Обновите Gora на сервере."/> : null}
    {res.error && !res.data && !old ? <ErrorState what="состояние сервера" detail={res.error} onRetry={() => void res.reload()}/> : null}
    {status && memoryWarning(status.memory) ? <Note text={MEMORY_WARNING_TEXT}/> : null}
    {rows.length ? <Section>{rows.map((row, index) => <InfoRow key={row.id} first={index === 0} icon={row.icon} title={row.title} value={row.value} line={row.line} tone={row.tone}/>)}</Section> : null}
    {res.data && !status ? <Note text="Состояние сервера прочитать не удалось."/> : null}
  </SettingsPage>;
}
