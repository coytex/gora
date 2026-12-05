import React, {useMemo, useState} from 'react';
import {RefreshControl, ScrollView, StyleSheet, Text, View} from 'react-native';
import {invalidate, useResource} from '../../../api';
import {useUndo} from '../../../components/Manage';
import {ListSkeleton} from '../../../components/Skeleton';
import {delayAfterSheet} from '../../../components/Sheet';
import {ServiceGate, useCanWrite} from '../../../components/ServiceGate';
import {ROLE_WRITE_DENIED} from '../../../components/NoAccess';
import {OFFLINE_CODES} from '../../../gora/contracts';
import {call, errorCode, errorText, rpcPath} from '../../../native';
import {useNav, useScreenActive} from '../../../nav';
import {palette} from '../../../theme';
import {ActionSheet, Chip, ChipRow, HairRow, IconButton, ResourceView, Roll, ScreenHeader, StateView, ui, useConfirm, useToast} from '../../../ui';
import {TX_PAGE, deleteAccountText, kindOf, monthSums, monthText, type Account, type Tx} from '../../../gora/finance-ui';
import {transactionLabel} from '../../../gora/finance';
import {formatMoney, paths as liabilityPaths, type Liability} from '../../../gora/liabilities';
import {AccountSheet, TxSheet} from './FinanceSheets';
import {TxRows} from './TxRows';

type View_ = 'all' | 'expense' | 'income';

/**
 * D19 «Счёт»: the name in the header (the balance is below, one number only), «+» for a new operation on this account and «⋯» with «Изменить»,
 * «В архив» / «Вернуть из архива» and «Удалить счёт». The balance is large and tabular, under it the month; chips «Все · Расходы · Доходы», then
 * the operations by day. An account with operations asks once with the number («…вместе с 48 операциями?»); an empty one just goes, with «Отменить».
 */
function AccountBody({accountId}: {accountId: string}) {
  const nav = useNav(), active = useScreenActive(), toast = useToast(), undo = useUndo(), canWrite = useCanWrite('hub'), confirm = useConfirm();
  const accounts = useResource<Account[]>(rpcPath('finance.accountsList', {includeArchived: true}), {active, topics: ['finance'], cache: false});
  const txs = useResource<Tx[]>(rpcPath('finance.transactionsList', {accountId}), {active, topics: ['finance'], cache: false});
  const cards = useResource<Liability[]>(liabilityPaths.list('credit_card', false), {active, topics: ['finance'], cache: false});
  const [view, setView] = useState<View_>('all'), [editing, setEditing] = useState<Tx | 'new' | null>(null), [sheet, setSheet] = useState<'' | 'menu' | 'edit'>(''), [hidden, setHidden] = useState<string[]>([]), [shown, setShown] = useState(TX_PAGE), [readOnly, setReadOnly] = useState(false);
  const writable = canWrite && !readOnly;
  const account = (accounts.data || []).find(item => item.id === accountId) ?? null;
  const all = useMemo(() => (txs.data || []).filter(tx => !hidden.includes(tx.id)), [txs.data, hidden]);
  const list = useMemo(() => all.filter(tx => view === 'all' || kindOf(tx.type) === view), [all, view]);
  const currency = account?.currency ?? 'RUB';
  const month = monthText(monthSums(all, () => currency)[0]);
  const categories = useMemo(() => [...new Set(all.map(tx => tx.category).filter((value): value is string => !!value))].slice(0, 8), [all]);
  const later = (action: () => void) => setTimeout(action, delayAfterSheet() + 20);
  const refused = (failure: unknown) => {
    if (/FORBIDDEN/.test(String((failure as {code?: string})?.code ?? ''))) {setReadOnly(true); toast.show(ROLE_WRITE_DENIED, 'error');}
    else if (OFFLINE_CODES.includes(errorCode(failure))) toast.show('Нет связи. Не сохранено', 'error'); else toast.show(errorText(failure), 'error');
  };
  async function deleteTx(tx: Tx) {
    setHidden(ids => [...ids, tx.id]);
    try {await call('finance.transactionsDelete', {id: tx.id}, true); undo.deleted(transactionLabel(tx), () => call('finance.transactionsRestore', {id: tx.id}, true), () => {setHidden(ids => ids.filter(id => id !== tx.id)); invalidate('finance');});}
    catch (failure) {setHidden(ids => ids.filter(id => id !== tx.id)); refused(failure);}
    finally {invalidate('finance');}
  }
  async function archive(to: boolean) {
    if (!account) return;
    try {await call('finance.accountsArchive', {id: account.id, archived: to}, true); invalidate('finance'); undo.changed(to ? `«${account.name}» в архиве` : `«${account.name}» снова в работе`, () => call('finance.accountsArchive', {id: account.id, archived: !to}, true).then(() => invalidate('finance')));}
    catch (failure) {refused(failure);}
  }
  async function removeAccount() {
    if (!account) return;
    const victim = account;
    try {await call('finance.accountsDelete', {id: victim.id}, true); invalidate('finance'); nav.pop(); undo.deleted(`счёт «${victim.name}»`, () => call('finance.accountsRestore', {id: victim.id}, true), () => invalidate('finance'));}
    catch (failure) {refused(failure);}
  }
  const askDelete = () => {
    if (!account) return;
    const text = deleteAccountText(account.name, (txs.data || []).length);
    if (text) confirm.ask({title: text, confirm: 'Удалить счёт', danger: true, onConfirm: () => void removeAccount()}); else void removeAccount();
  };
  const menu = account ? [
    {label: 'Изменить', icon: 'edit' as const, onPress: () => later(() => setSheet('edit'))},
    account.archivedAt ? {label: 'Вернуть из архива', icon: 'undo' as const, onPress: () => void archive(false)} : {label: 'В архив', icon: 'archive' as const, onPress: () => void archive(true)},
    {label: 'Удалить счёт', icon: 'trash' as const, danger: true, onPress: askDelete},
  ] : [];
  const cardsOpen = (cards.data || []).filter(card => !card.closed);
  return <View style={ui.screen}>
    <ScreenHeader title={account?.name ?? 'Счёт'} back={nav.pop} action={writable && account ? <View style={ui.headerActions}><IconButton name="plus" label="Новая операция" onPress={() => setEditing('new')}/><IconButton name="more" label="Действия" onPress={() => setSheet('menu')}/></View> : undefined}/>
    <ResourceView fill res={accounts} what="счёт" section="Финансы" onBack={nav.pop} skeleton={<View style={ui.content}><ListSkeleton count={5} rowHeight={60}/></View>}
      empty={{icon: 'wallet', title: 'Счёт недоступен', hint: 'Возможно, его удалили на другом устройстве.', actionLabel: 'Назад', onAction: nav.pop}} isEmpty={data => !data.some(item => item.id === accountId)}>
      {() => account ? <ScrollView contentContainerStyle={s.content} refreshControl={<RefreshControl refreshing={txs.refreshing} onRefresh={() => {void accounts.reload(); void txs.reload();}} colors={[palette.accent]} tintColor={palette.accent}/>}>
        <View style={s.head}>
          <Roll value={formatMoney(account.balance, currency)} style={s.balance}/>
          {account.archivedAt ? <Text style={s.meta}>в архиве</Text> : null}
          {month ? <Text style={s.meta}>{month}</Text> : null}
        </View>
        <View style={s.chips}><ChipRow><Chip label="Все" selected={view === 'all'} onPress={() => setView('all')}/><Chip label="Расходы" selected={view === 'expense'} onPress={() => setView('expense')}/><Chip label="Доходы" selected={view === 'income'} onPress={() => setView('income')}/></ChipRow></View>
        {txs.error && !txs.data ? <StateView icon="alert" title="Не удалось загрузить операции" detail={txs.error} action={<Text accessibilityRole="button" onPress={() => void txs.reload()} style={s.link}>Повторить</Text>}/>
          : txs.loading && !txs.data ? <ListSkeleton count={4} rowHeight={56}/>
          : list.length ? <>
            <TxRows list={list.slice(0, shown)} currencyOf={() => currency} whereOf={() => null} scope={`acc-${accountId}`} onOpen={tx => setEditing(tx)} onDelete={tx => void deleteTx(tx)} writable={writable}/>
            {list.length > shown ? <HairRow title="Показать ещё" titleStrong chevron onPress={() => setShown(value => value + TX_PAGE)}/> : null}
          </> : <StateView icon="wallet" title="По этому счёту операций нет" detail={writable ? 'Нажмите «+», чтобы записать первую.' : undefined}/>}
      </ScrollView> : null}
    </ResourceView>
    <TxSheet tx={editing === 'new' ? null : editing} visible={editing !== null} onClose={() => setEditing(null)} accounts={account && !account.archivedAt ? [account] : []} cards={cardsOpen} defaultAccountId={accountId} categories={categories} onDelete={tx => void deleteTx(tx)}/>
    <AccountSheet visible={sheet === 'edit'} account={account} onClose={() => setSheet('')}/>
    <ActionSheet visible={sheet === 'menu'} onClose={() => setSheet('')} title={account?.name} actions={menu}/>
    {confirm.sheet}
  </View>;
}
export function AccountScreen({accountId}: {accountId: string}) {return <ServiceGate area="hub" section="Финансы"><AccountBody accountId={accountId}/></ServiceGate>;}
const s = StyleSheet.create({
  content: {paddingBottom: 120}, head: {paddingHorizontal: 16, paddingTop: 8, paddingBottom: 8}, balance: {fontSize: 34, lineHeight: 42, fontWeight: '700', color: palette.ink, letterSpacing: -.5, fontVariant: ['tabular-nums']},
  meta: {fontSize: 13, color: palette.muted, marginTop: 2, fontVariant: ['tabular-nums']}, chips: {paddingBottom: 4}, link: {fontSize: 14, fontWeight: '600', color: palette.accent, padding: 8},
});
