import React, {useMemo, useState} from 'react';
import {RefreshControl, ScrollView, StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../api';
import {ArrowOrderSheet} from '../../components/ArrowOrder';
import {HubHeader, useHubCollapse} from '../../components/HubHeader';
import {useUndo} from '../../components/Manage';
import {SectionLabel} from '../../components/Rows';
import {ListSkeleton} from '../../components/Skeleton';
import {delayAfterSheet} from '../../components/Sheet';
import {ServiceGate, useCanWrite} from '../../components/ServiceGate';
import {ROLE_WRITE_DENIED} from '../../components/NoAccess';
import {OFFLINE_CODES} from '../../gora/contracts';
import {call, errorCode, errorText, rpcPath} from '../../native';
import {useNav, useScreenActive} from '../../nav';
import {palette} from '../../theme';
import {ActionSheet, HairRow, IconButton, ResourceView, Segmented, ui, useToast} from '../../ui';
import {TX_PAGE, summaryRows, type Account, type Tx} from '../../gora/finance-ui';
import {accountOrder, splitAccounts, transactionLabel} from '../../gora/finance';
import {formatMoney, mapOverview, paths as liabilityPaths, type Liability, type LiabilityKind, type Overview} from '../../gora/liabilities';
import {AccountScreen} from './finance/AccountScreen';
import {AccountSheet, TxSheet} from './finance/FinanceSheets';
import {openLiability} from './finance/LiabilityScreen';
import {openLiabilityEditor} from './finance/LiabilitySheets';
import {LiabilityList, UpcomingRows} from './finance/LiabilityViews';
import {TxRows} from './finance/TxRows';

/** Money, kept for older imports (the helpers live in gora/liabilities). */
export {formatMoney as formatCents, parseMoney as parseCents} from '../../gora/liabilities';
type Tab = 'overview' | LiabilityKind;

/**
 * D18 «Финансы»: one «+» that never changes its meaning (Операция, Счёт, Долг, Карта, Кредит), four tabs «Обзор · Долги · Кредитки · Кредиты». «Обзор» is
 * a hairline list: the summary (only non-zero rows, ink), «Счета» (a tap opens the account, «Порядок» has arrows), «Ближайшие платежи» and the
 * operations by day. No coloured tiles, no floating button, no account chips with a hidden menu.
 */
function FinanceBody() {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), undo = useUndo(), canWrite = useCanWrite('hub'), head = useHubCollapse();
  const [tab, setTab] = useState<Tab>('overview'), [create, setCreate] = useState(false), [editing, setEditing] = useState<Tx | 'new' | null>(null), [accountSheet, setAccountSheet] = useState(false), [ordering, setOrdering] = useState(false);
  const [hidden, setHidden] = useState<string[]>([]), [shown, setShown] = useState(TX_PAGE), [readOnly, setReadOnly] = useState(false);
  const accounts = useResource<Account[]>(rpcPath('finance.accountsList', {includeArchived: true}), {active, topics: ['finance'], cache: false});
  const txs = useResource<Tx[]>(rpcPath('finance.transactionsList', {}), {active, topics: ['finance'], cache: false});
  const cards = useResource<Liability[]>(liabilityPaths.list('credit_card', false), {active, topics: ['finance'], cache: false});
  const overview = useResource<Overview>(liabilityPaths.overview(30), {active, topics: ['finance'], cache: false});
  const writable = canWrite && !readOnly;
  const {active: live, archived} = useMemo(() => splitAccounts(accounts.data || []), [accounts.data]);
  const byId = useMemo(() => new Map((accounts.data || []).map(account => [account.id, account])), [accounts.data]);
  const openCards = useMemo(() => (cards.data || []).filter(card => !card.closed), [cards.data]);
  const cardById = useMemo(() => new Map(openCards.map(card => [card.id, card])), [openCards]);
  const view = useMemo(() => mapOverview(overview.data), [overview.data]);
  const rows = useMemo(() => summaryRows(view.totals), [view.totals]);
  const list = useMemo(() => (txs.data || []).filter(tx => !hidden.includes(tx.id)), [txs.data, hidden]);
  const fallback = live[0]?.currency || 'RUB';
  const currencyOf = (tx: Tx) => (tx.accountId && byId.get(tx.accountId)?.currency) || (tx.liabilityId && cardById.get(tx.liabilityId)?.currency) || fallback;
  const whereOf = (tx: Tx) => (tx.accountId && byId.get(tx.accountId)?.name) || (tx.liabilityId && cardById.get(tx.liabilityId) ? 'кредитная карта' : null);
  const categories = useMemo(() => [...new Set((txs.data || []).map(tx => tx.category).filter((value): value is string => !!value))].slice(0, 8), [txs.data]);
  const later = (action: () => void) => setTimeout(action, delayAfterSheet() + 20);
  const refused = (failure: unknown) => {
    if (/FORBIDDEN/.test(String((failure as {code?: string})?.code ?? ''))) {setReadOnly(true); toast.show(ROLE_WRITE_DENIED, 'error');}
    else if (OFFLINE_CODES.includes(errorCode(failure))) toast.show('Нет связи. Не сохранено', 'error'); else toast.show(errorText(failure), 'error');
  };
  const reload = () => {void accounts.reload(); void txs.reload(); void overview.reload(); void cards.reload();};

  /** An operation is deleted softly on the server: hide it, say «Отменить», `transactionsRestore` brings it back. */
  async function deleteTx(tx: Tx) {
    setHidden(ids => [...ids, tx.id]);
    try {await call('finance.transactionsDelete', {id: tx.id}, true); undo.deleted(transactionLabel(tx), () => call('finance.transactionsRestore', {id: tx.id}, true), () => {setHidden(ids => ids.filter(id => id !== tx.id)); invalidate('finance');});}
    catch (failure) {setHidden(ids => ids.filter(id => id !== tx.id)); refused(failure);}
    finally {invalidate('finance');}
  }
  const empty = !!accounts.data && !live.length && !archived.length && view.empty && !(txs.data || []).length;
  const body = (
    <ScrollView onScroll={head.onScroll} scrollEventThrottle={head.scrollEventThrottle} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled" refreshControl={<RefreshControl refreshing={accounts.refreshing || txs.refreshing} onRefresh={reload} colors={[palette.accent]} tintColor={palette.accent}/>}>
      {rows.length ? <View>{rows.map((row, index) => <HairRow key={row.key} first={index === 0} title={row.label} value={row.text}/>)}</View> : null}
      {live.length || archived.length ? <View>
        <SectionLabel title="Счета" count={live.length} right={writable && live.length > 1 ? <Text accessibilityRole="button" accessibilityLabel="Порядок счетов" onPress={() => setOrdering(true)} style={s.word}>Порядок</Text> : undefined}/>
        {[...live, ...archived].map((account, index) => <View key={account.id} style={account.archivedAt ? {opacity: .6} : undefined}><HairRow first={index === 0} icon="wallet" title={account.name} lines={2} line={account.archivedAt ? 'в архиве' : undefined} value={formatMoney(account.balance, account.currency)} chevron
          label={`${account.name}, ${formatMoney(account.balance, account.currency)}${account.archivedAt ? ', в архиве' : ''}`} onPress={() => nav.push(<AccountScreen accountId={account.id}/>)}/></View>)}
      </View> : null}
      {view.upcoming.length ? <View>
        <SectionLabel title="Ближайшие платежи" right={view.overdue ? <Text style={s.overdue}>просрочено {view.overdue}</Text> : undefined}/>
        <UpcomingRows items={view.upcoming.slice(0, 6)} onOpen={id => openLiability(nav, id)}/>
      </View> : null}
      <View>
        <SectionLabel title="Операции"/>
        {txs.error && !txs.data ? <HairRow first title="Не удалось загрузить операции" trailing={<Text style={s.link}>Повторить</Text>} onPress={() => void txs.reload()}/>
          : txs.loading && !txs.data ? <ListSkeleton count={4} rowHeight={56}/>
          : list.length ? <>
            <TxRows list={list.slice(0, shown)} currencyOf={currencyOf} whereOf={whereOf} scope="fin-tx" onOpen={tx => setEditing(tx)} onDelete={tx => void deleteTx(tx)} writable={writable}/>
            {list.length > shown ? <HairRow title="Показать ещё" titleStrong chevron onPress={() => setShown(value => value + TX_PAGE)}/> : null}
          </> : <Text style={s.none}>Операций пока нет.</Text>}
      </View>
    </ScrollView>
  );
  return <View style={ui.screen}>
    <HubHeader title="Финансы" subtitle={accounts.data ? `Счетов: ${live.length}` : undefined} back={nav.pop} collapsed={head.collapsed} actions={writable ? <IconButton name="plus" label="Добавить" onPress={() => setCreate(true)}/> : undefined}/>
    <View style={s.tabs}><Segmented value={tab} onChange={setTab} options={[{value: 'overview', label: 'Обзор'}, {value: 'debt', label: 'Долги'}, {value: 'credit_card', label: 'Кредитки'}, {value: 'loan', label: 'Кредиты'}]}/></View>
    {tab !== 'overview' ? <ScrollView contentContainerStyle={s.content} refreshControl={<RefreshControl refreshing={false} onRefresh={() => invalidate('finance')} colors={[palette.accent]} tintColor={palette.accent}/>}>
      <LiabilityList kind={tab} active={active} writable={writable} onOpen={item => openLiability(nav, item.id)} onAdd={() => openLiabilityEditor(nav, tab, null, detail => openLiability(nav, detail.id))}/>
    </ScrollView> : <ResourceView fill res={accounts} what="финансы" section="Финансы" onBack={nav.pop} skeleton={<View style={ui.content}><ListSkeleton count={6} rowHeight={60}/></View>}
      empty={{icon: 'wallet', title: 'Счетов пока нет', hint: 'Добавьте счёт и записывайте операции.', actionLabel: writable ? 'Новый счёт' : undefined, onAction: writable ? () => setAccountSheet(true) : undefined}} isEmpty={() => empty}>
      {() => body}
    </ResourceView>}
    <ActionSheet visible={create} onClose={() => setCreate(false)} title="Добавить" actions={[
      {label: 'Операция', icon: 'arrow-up-right', onPress: () => later(() => setEditing('new'))},
      {label: 'Счёт', icon: 'wallet', onPress: () => later(() => setAccountSheet(true))},
      {label: 'Долг', icon: 'arrow-down', onPress: () => later(() => openLiabilityEditor(nav, 'debt', null, detail => openLiability(nav, detail.id)))},
      {label: 'Карта', icon: 'dollar', onPress: () => later(() => openLiabilityEditor(nav, 'credit_card', null, detail => openLiability(nav, detail.id)))},
      {label: 'Кредит', icon: 'layers', onPress: () => later(() => openLiabilityEditor(nav, 'loan', null, detail => openLiability(nav, detail.id)))},
    ]}/>
    <TxSheet tx={editing === 'new' ? null : editing} visible={editing !== null} onClose={() => setEditing(null)} accounts={live} cards={openCards} defaultAccountId={null} categories={categories} onDelete={tx => void deleteTx(tx)}/>
    <AccountSheet visible={accountSheet} account={null} onClose={() => setAccountSheet(false)} onCreated={id => nav.push(<AccountScreen accountId={id}/>)}/>
    <ArrowOrderSheet visible={ordering} onClose={() => setOrdering(false)} title="Порядок счетов" items={live} keyOf={account => account.id} labelOf={account => account.name}
      onCommit={ids => call('finance.accountsReorder', {ids: accountOrder(ids, archived.map(account => account.id))}, true).then(() => invalidate('finance'))}/>
  </View>;
}

export function FinanceScreen() {return <ServiceGate area="hub" section="Финансы"><FinanceBody/></ServiceGate>;}
const s = StyleSheet.create({
  content: {paddingBottom: 120}, tabs: {paddingHorizontal: 16, paddingBottom: 8},
  word: {fontSize: 14, fontWeight: '600', color: palette.accent, paddingVertical: 12}, overdue: {fontSize: 13, fontWeight: '600', color: palette.ink}, link: {fontSize: 13, fontWeight: '600', color: palette.accent},
  none: {fontSize: 14, color: palette.muted, paddingHorizontal: 16, paddingVertical: 8},
});
