import React from 'react';
import {useResource} from '../../../api';
import {rpcPath} from '../../../native';
import {useNav, useScreenActive} from '../../../nav';
import type {ProviderOverview, ProviderStatus} from '../../../gora/contracts';
import {providerRows, type ProviderRow} from '../../../gora/settings/providers';
import {endpointKind, endpointRowLine} from '../../../gora/settings/endpoint';
import {plural} from '../../../gora/settings/mcp';
import type {AcpAgent, OpenAICompatibleEndpoint} from '../../../gora/contracts';
import {ErrorState, LoadingState} from '../../../ui';
import {StatusDot} from '../../../components/Rows';
import {ActionRow, NavRow, Section, SettingsPage, useGuard, useSettingsAccess, useLink, NEEDS_LINK} from '../kit';
import {read} from '../../../gora/settings/access';
import {EndpointScreen} from './EndpointScreen';
import {AcpListScreen} from './AcpScreens';
import {ProviderScreen} from './ProviderScreen';

const DOT = {connected: 'done', 'needs-login': 'waiting', off: 'idle'} as const;
const TONE = {connected: 'muted', 'needs-login': 'warning', off: 'muted'} as const;

/** C14 «Провайдеры и входы»: who works and how, one row each; a row opens that provider (C15). */
export function ProvidersScreen() {
  const nav = useNav(), active = useScreenActive(), guard = useGuard(read('settings'), 'Провайдеры и входы', 'settings');
  const overview = useResource<ProviderOverview>(rpcPath('providerConnect.overview', {}), {active, cache: false, topics: ['providers']});
  const status = useResource<ProviderStatus>(rpcPath('providers.status', {}), {active, cache: false, topics: ['providers']});
  const endpoints = useResource<OpenAICompatibleEndpoint[]>(rpcPath('openaiCompatible.list', {}), {active, cache: false, topics: ['providers']});
  const {access, can: allowedTo} = useSettingsAccess(), link = useLink();
  const acp = useResource<AcpAgent[]>(allowedTo(read('settings')) ? rpcPath('acpAgents.list', {}) : null, {active, cache: false, topics: ['providers']});
  // The full overview is for a role with the settings area; a role without it still gets the short list.
  const rows = providerRows(overview.forbidden ? null : overview.data, status.data);
  const loading = !rows.length && (overview.loading || status.loading);
  const failed = !rows.length && !loading && !!(overview.error || status.error);
  if (guard) return guard;
  const reload = () => {void overview.reload(); void status.reload(); void endpoints.reload();};
  const open = (row: ProviderRow) => nav.push(<ProviderScreen provider={row.key}/>);
  const compat = endpoints.data ?? [];
  return <SettingsPage title="Провайдеры и входы" onRefresh={reload} refreshing={overview.refreshing || status.refreshing}>
    {loading ? <LoadingState rows={6} rowHeight={56}/> : null}
    {failed ? <ErrorState what="провайдеров" detail={status.error || overview.error} onRetry={reload}/> : null}
    {rows.length ? <Section title="Основные">
      {rows.map((row, index) => <NavRow key={row.key} first={index === 0} leading={<StatusDot kind={DOT[row.state]} size={10}/>} title={row.name} line={row.line} tone={TONE[row.state]} onPress={() => open(row)}/>)}
    </Section> : null}
    {rows.length && !endpoints.forbidden ? <Section title="Совместимые с OpenAI">
      {compat.map((endpoint, index) => <NavRow key={endpoint.id} first={index === 0} icon={endpointKind(endpoint) === 'Локальный' ? 'server' : 'cloud'} title={endpoint.name} line={endpointRowLine(endpoint)} tone={endpoint.enabled ? 'muted' : 'warning'} onPress={() => nav.push(<EndpointScreen endpoint={endpoint}/>)}/>)}
      {access.canWrite('settings') ? <ActionRow first={!compat.length} title="Добавить эндпоинт" disabled={link.offline} line={link.offline ? NEEDS_LINK : undefined} onPress={() => nav.push(<EndpointScreen/>)}/> : null}
    </Section> : null}
    {rows.length && !acp.forbidden && allowedTo(read('settings')) ? <Section>
      <NavRow first icon="cpu" title="Внешние агенты (ACP)" line={acp.data ? acp.data.length ? `${acp.data.length} ${plural(acp.data.length, 'агент', 'агента', 'агентов')}` : 'Нет' : acp.error ? 'Не удалось прочитать' : '…'} onPress={() => nav.push(<AcpListScreen/>)}/>
    </Section> : null}
  </SettingsPage>;
}
