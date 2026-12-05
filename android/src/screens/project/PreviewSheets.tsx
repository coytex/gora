import React, {useCallback, useEffect, useState} from 'react';
import {ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View} from 'react-native';
import {Native, failureText} from '../../native';
import {Button, HairRow, Icon, IconButton, LockedNote, Sheet, ui, useToast} from '../../ui';
import {writeFailureText} from '../../gora/write-error';
import {REWORK_MAX} from '../../gora/waiting';
import {
  checkPort, currentStepText, failureLine, isBusy, isOffline, nothingLine, portErrorText, portCaption, portList, previewApi, runnerWord, stepText, stoppedLine, TRUST_LINE, visibleSteps,
  type PortRow, type Scope,
} from '../../gora/preview';
import type {Site} from '../../gora/preview-hooks';
import type {PreviewPortEntry} from '../../gora/contracts';
import {palette} from '../../theme';

export const READ_ONLY = 'Этот телефон только читает';
export const NO_LINK = 'Нет связи';
export const NO_PORTS = 'Сайт нигде не слушает порт';
export const LOG_EMPTY = 'Журнал пока пуст';

/** B06 «Запуск сайта»: what the start of the site does, the port (the only place to choose, add or take one off), the log and the buttons. */
export function RunSheet({visible, onClose, site, ports, chatId = null, scope, canWrite, onPick, onAskAi, onChanged}: {
  visible: boolean; onClose: () => void; site: Site; ports: ReadonlyArray<PreviewPortEntry>; chatId?: string | null; scope: Scope; canWrite: boolean; onPick: (port: number) => void; onAskAi: () => void; onChanged: () => void;
}) {
  const toast = useToast(), status = site.status;
  const [portsOpen, setPortsOpen] = useState(false), [field, setField] = useState(''), [fieldError, setFieldError] = useState(''), [busy, setBusy] = useState<string | null>(null);
  const [logOpen, setLogOpen] = useState(false), [lines, setLines] = useState<string[] | null>(null);
  useEffect(() => {if (!visible) {setPortsOpen(false); setLogOpen(false); setFieldError('');}}, [visible]);
  // The log: the tail the status carries at once, then a read every two seconds while it is open.
  const offline = isOffline(site.statusCode) && !!site.statusError;
  useEffect(() => {
    if (!visible || !logOpen || offline) return;
    let alive = true;
    const read = async () => {try {const next = await previewApi.logs(scope, 20); if (alive) setLines(next);} catch {/* frozen: the last tail stays */}};
    void read();
    const timer = setInterval(() => void read(), 2000);
    return () => {alive = false; clearInterval(timer);};
  }, [visible, logOpen, offline, scope.projectId, scope.chatId]); // eslint-disable-line react-hooks/exhaustive-deps
  const tail = (lines ?? status?.logTail ?? []).slice(-20);

  const run = useCallback(async (key: string, action: () => Promise<unknown>, after?: () => void) => {
    if (busy) return;
    setBusy(key);
    try {await action(); after?.(); await site.reload(); onChanged();}
    catch (failure) {toast.show(isOffline((failure as {code?: string})?.code) ? NO_LINK : writeFailureText(failure) || failureText(failure), 'error');}
    finally {setBusy(null);}
  }, [busy, site, onChanged, toast]);
  const locked = () => toast.show('Для этого телефона действие отключено владельцем', 'error');

  const add = () => {
    if (!canWrite) return locked();
    const checked = checkPort(field, ports.map(entry => entry.port));
    if (!checked.ok) {setFieldError(checked.text); return;}
    setFieldError('');
    void (async () => {
      setBusy('add');
      try {await previewApi.addPort(scope.projectId, checked.port); setField(''); await site.reload();}
      catch (failure) {setFieldError(portErrorText(failure));}
      finally {setBusy(null);}
    })();
  };
  const remove = (port: number) => {
    if (!canWrite) return locked();
    void run(`remove:${port}`, () => previewApi.removePort(scope.projectId, port), () => toast.show('Порт убран', 'info', {label: 'Отменить', duration: 6000, onPress: () => void previewApi.addPort(scope.projectId, port).then(() => site.reload()).catch(failure => toast.show(portErrorText(failure), 'error'))}));
  };

  const phase = status?.phase ?? 'stopped', working = isBusy(status), failed = phase === 'failed', running = site.kind === 'ready' && !working && !failed && phase !== 'stopped';
  const untrusted = !!status && !status.trusted && !working && !running;
  const list = portList(ports, chatId), [servicesOpen, setServicesOpen] = useState(false), steps = visibleSteps(status), shownCaption = portCaption(ports, site.port);
  const buttons = () => {
    if (!canWrite) return <LockedNote text={READ_ONLY}/>;
    if (working) return <Button title="Остановить" variant="secondary" loading={busy === 'stop'} onPress={() => void run('stop', () => previewApi.stop(scope))}/>;
    if (failed) return <>
      <Button title="Попросить ИИ" disabled={status?.aiAvailable === false} loading={busy === 'ai'} onPress={() => void run('ai', () => previewApi.askAi(scope), onAskAi)}/>
      <Button title={untrusted ? 'Доверять и запустить' : 'Запустить снова'} variant="secondary" loading={busy === 'start'} onPress={() => void run('start', () => previewApi.restart(scope, untrusted))}/>
    </>;
    if (running) return <>
      <Button title="Перезапустить" loading={busy === 'restart'} onPress={() => void run('restart', () => previewApi.restart(scope))}/>
      <Button title="Остановить" variant="secondary" loading={busy === 'stop'} onPress={() => void run('stop', () => previewApi.stop(scope))}/>
    </>;
    return <Button title={untrusted ? 'Доверять и запустить' : 'Запустить'} loading={busy === 'start'} onPress={() => void run('start', () => previewApi.start(scope, untrusted))}/>;
  };

  return <Sheet visible={visible} onClose={onClose} title="Запуск сайта" subtitle={site.status || site.port ? runnerWord(status, site.port) : undefined} footer={<View style={s.buttons}>{buttons()}</View>}>
    {site.kind === 'loading' && !status ? <View accessibilityLabel="Загрузка" style={s.skeleton}>{[0, 1, 2].map(index => <View key={index} style={[s.bar, {width: `${90 - index * 20}%`}]}/>)}</View> : null}
    {site.statusError && !status && !site.denied ? <View accessibilityLiveRegion="polite" style={s.retry}>
      <Text style={s.error}>{isOffline(site.statusCode) ? NO_LINK : 'Не удалось получить состояние запуска'}</Text>
      <Button title="Повторить" icon="refresh" size="sm" variant="secondary" onPress={() => void site.reload()}/>
    </View> : null}
    <View style={s.group}>
      <HairRow first icon="plug" title="Порт" value={site.port ? `${shownCaption ? shownCaption + ' ' : ''}:${site.port}` : 'не выбран'} chevron={!portsOpen} trailing={portsOpen ? <Icon name="chevron-down" size={18} color={palette.subtle}/> : undefined} onPress={() => setPortsOpen(value => !value)} label={`Порт, ${site.port ? `:${site.port}` : 'не выбран'}`}/>
      {portsOpen ? <View>
        {list.pages.length || list.services.length ? list.pages.map(row => <PortHairRow key={row.port} row={row} current={site.port} canWrite={canWrite} onPick={port => {onPick(port); setPortsOpen(false);}} onRemove={remove}/>) : <Text style={s.hint}>{NO_PORTS}</Text>}
        {!list.pages.length && list.services.length ? <Text style={s.hint}>Страниц нет, только служебные порты</Text> : null}
        {list.services.length ? <HairRow title={`Служебные: ${list.services.length}`} line="Серверы без страницы: API и подобное" chevron={!servicesOpen} trailing={servicesOpen ? <Icon name="chevron-down" size={18} color={palette.subtle}/> : undefined} onPress={() => setServicesOpen(value => !value)} label={`Служебные порты, ${list.services.length}`}/> : null}
        {servicesOpen ? list.services.map(row => <PortHairRow key={row.port} row={row} current={site.port} canWrite={canWrite} onPick={port => {onPick(port); setPortsOpen(false);}} onRemove={remove}/>) : null}
        <View style={s.addRow}>
          <TextInput accessibilityLabel="Порт" value={field} onChangeText={value => {setField(value.replace(/\D/g, '').slice(0, 5)); setFieldError('');}} keyboardType="number-pad" maxLength={5} placeholder="Номер порта" placeholderTextColor={palette.subtle}
            selectionColor={palette.accent} returnKeyType="done" onSubmitEditing={add} editable={canWrite} style={[ui.input, s.input]}/>
          <Button title="Добавить" size="sm" variant="secondary" disabled={!canWrite || !field} loading={busy === 'add'} onPress={add}/>
        </View>
        {fieldError ? <Text accessibilityLiveRegion="polite" style={s.error}>{fieldError}</Text> : null}
      </View> : null}
    </View>
    {steps.length ? <View style={s.group}>{steps.map(step => <View key={step.code} accessibilityLabel={`${stepText(step)}, ${step.state === 'done' ? 'готово' : step.state === 'failed' ? 'не получилось' : 'идёт'}`} style={s.step}>
      {step.state === 'done' ? <Icon name="check" size={18} color={palette.success}/> : step.state === 'failed' ? <Icon name="alert" size={18} color={palette.danger}/> : phase === 'failed' ? <View style={s.circle}/> : <ActivityIndicator size="small" color={palette.accent}/>}
      <Text style={[s.stepText, step.state === 'failed' && {color: palette.danger}]}>{stepText(step)}</Text>
    </View>)}</View> : null}
    {failed ? <View accessibilityLiveRegion="polite"><Text style={s.errorTitle}>Не удалось запустить сайт</Text><Text style={s.detail}>{failureLine(status)}</Text></View> : null}
    {phase === 'nothing' && !site.port ? <Text style={s.detail}>{nothingLine(status)}</Text> : null}
    {!working && !failed && !running && !site.port && phase !== 'nothing' && status ? <Text style={s.detail}>{stoppedLine(status)}</Text> : null}
    {untrusted && canWrite && phase !== 'nothing' ? <Text style={s.detail}>{TRUST_LINE}</Text> : null}
    <View style={s.group}>
      <HairRow first icon="terminal" title={logOpen ? 'Скрыть журнал' : 'Показать журнал'} chevron onPress={() => {if (offline && !logOpen) {toast.show(NO_LINK, 'error'); return;} setLogOpen(value => !value);}} trailing={logOpen && tail.length ? <Pressable accessibilityRole="button" accessibilityLabel="Копировать журнал" hitSlop={8} onPress={() => {void Native.copyText(tail.join('\n')); toast.show('Журнал скопирован', 'info');}}><Text style={s.link}>Копировать</Text></Pressable> : undefined}/>
      {logOpen ? <View style={s.log}>{tail.length ? tail.map((line, index) => <Text key={index} selectable style={s.logLine}>{line}</Text>) : <Text style={s.hint}>{LOG_EMPTY}</Text>}</View> : null}
    </View>
    {working ? <Text accessibilityLiveRegion="polite" style={s.detail}>{currentStepText(status)}</Text> : null}
  </Sheet>;
}

function PortHairRow({row, current, canWrite, onPick, onRemove}: {row: PortRow; current: number | null; canWrite: boolean; onPick: (port: number) => void; onRemove: (port: number) => void}) {
  return <HairRow title={row.title} line={row.detail} onPress={() => onPick(row.port)} label={row.title.startsWith(':') ? `Порт ${row.title}, ${row.detail}` : `${row.title}, порт ${row.port}${row.service ? ', служебный' : ''}`}
    trailing={<View style={s.end}>{row.port === current ? <Icon name="check" size={18} color={palette.accent}/> : null}{row.manual && canWrite ? <IconButton name="close" label={`Убрать порт ${row.port}`} onPress={() => onRemove(row.port)}/> : null}</View>}/>;
}

/** «Доработать…» (B09): the field «Что поправить» and «Отправить»; the text goes to the task that made the version. */
export function ReworkSheet({visible, onClose, onSend}: {visible: boolean; onClose: () => void; onSend: (text: string) => Promise<boolean>}) {
  const [text, setText] = useState(''), [busy, setBusy] = useState(false);
  useEffect(() => {if (!visible) {setText(''); setBusy(false);}}, [visible]);
  const send = async () => {if (!text.trim() || busy) return; setBusy(true); const ok = await onSend(text.trim()); setBusy(false); if (ok) onClose();};
  return <Sheet visible={visible} onClose={onClose} title="Доработать" footer={<Button title="Отправить" disabled={!text.trim()} loading={busy} onPress={() => void send()}/>}>
    <TextInput accessibilityLabel="Что поправить" value={text} onChangeText={value => setText(value.slice(0, REWORK_MAX))} placeholder="Что поправить?" placeholderTextColor={palette.subtle} selectionColor={palette.accent} multiline autoFocus textAlignVertical="top" style={[ui.input, s.rework]}/>
  </Sheet>;
}

const s = StyleSheet.create({
  buttons: {gap: 8}, retry: {gap: 8, alignItems: 'flex-start'}, group: {marginHorizontal: -16}, skeleton: {gap: 10, paddingVertical: 8}, bar: {height: 14, borderRadius: 4, backgroundColor: palette.sunken},
  error: {fontSize: 14, lineHeight: 19, color: palette.danger}, errorTitle: {fontSize: 15, lineHeight: 20, fontWeight: '600', color: palette.danger}, detail: {fontSize: 14, lineHeight: 19, color: palette.muted}, hint: {fontSize: 14, lineHeight: 19, color: palette.muted, paddingHorizontal: 16, paddingVertical: 10},
  end: {flexDirection: 'row', alignItems: 'center', gap: 2}, addRow: {flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 8}, input: {flex: 1, minHeight: 44},
  step: {flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 36, paddingHorizontal: 16}, stepText: {flex: 1, fontSize: 15, color: palette.ink}, circle: {width: 16, height: 16, borderRadius: 8, borderWidth: 1.5, borderColor: palette.lineStrong},
  link: {fontSize: 14, fontWeight: '600', color: palette.accent}, log: {paddingHorizontal: 16, paddingBottom: 8}, logLine: {fontFamily: 'monospace', fontSize: 12, lineHeight: 17, color: palette.text},
  rework: {minHeight: 120, maxHeight: 220},
});
