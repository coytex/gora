import React, {useEffect, useMemo, useRef, useState} from 'react';
import {ActivityIndicator, Linking, Pressable, ScrollView, StyleSheet, Text, View} from 'react-native';
import {t} from '../ai-text';
import {Native} from '../native';
import {palette} from '../theme';
import {Button, Icon, Sheet} from '../ui';
import {count as countWords} from '../format';
import {engineLabel} from '../gora/engine-label';
import {useServerHas} from '../gora/capabilities';
import {RUN_ACTIVITY, helperView, useHelperActivity, useTaskRun, type ActivityState, type TaskRun} from '../gora/helper-steps';
import type {IconName} from '../icons';
import {toolSummary} from './message-text';
import {buildLog, clipLines, diffOf, groupBrief, inputFields, isTruncation, linksOf, outputText, summaryParts, truncatedField, type DiffLine, type LogNode, type TodoItem, type ToolKind, type ToolStep} from '../gora/tool-steps';

/** The agent action log of one answer (rows, groups, nested subagent steps) and the sheet a row opens. */
export type LoadFull = (step: ToolStep) => Promise<{step: ToolStep; cut: boolean}>;

const KIND_ICON: Record<ToolKind, IconName> = {shell: 'keyboard', read: 'file', edit: 'pen', search: 'search', web: 'globe', agent: 'users', todo: 'list', question: 'chat', plan: 'list', image: 'image', other: 'settings'};
const FIRST = 20, MORE = 50;
const kb = (bytes: number) => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} МБ` : `${Math.max(1, Math.round(bytes / 1024))} КБ`;
const statusColor = (step: ToolStep) => step.status === 'error' || step.status === 'interrupted' ? palette.danger : palette.muted;

export {toolSummary};

/** One step: icon by kind, title, short target, status. Failed and interrupted steps are red. */
export function ToolRow({step, onOpen, expanded, onToggle, childCount = 0, nested = false}: {step: ToolStep; onOpen: (step: ToolStep) => void; expanded?: boolean; onToggle?: () => void; childCount?: number; nested?: boolean}) {
  const bad = step.status === 'error' || step.status === 'interrupted';
  const run = useTaskRun(step), engine = run ? engineLabel(run) : '';
  return <View style={[s.rowWrap, nested && s.nested]}>
    <Pressable accessibilityRole="button" accessibilityLabel={`${step.label}${step.brief ? `. ${step.brief}` : ''}${engine ? `. ${engine}` : ''}. ${t(`tool.status.${step.status}`)}`} onPress={() => onOpen(step)} style={({pressed}) => [s.row, pressed && {opacity: .6}]}>
      <View style={s.lead}>{step.status === 'running' ? <ActivityIndicator size="small" color={palette.accent}/> : <Icon name={bad && step.status === 'error' ? 'alert' : KIND_ICON[step.kind]} size={16} color={bad ? palette.danger : palette.muted}/>}</View>
      <View style={s.rowText}>
        <Text numberOfLines={1} style={[s.rowTitle, bad && {color: palette.danger}]}>{step.label}</Text>
        {step.brief ? <Text numberOfLines={1} style={[s.rowBrief, (step.kind === 'shell' || step.kind === 'read' || step.kind === 'edit') && s.mono]}>{step.brief}</Text> : null}
        {engine ? <Text numberOfLines={1} style={s.rowEngine}>{engine}</Text> : null}
      </View>
      {bad ? <Text style={s.rowState}>{t(`tool.status.${step.status}`)}</Text> : null}
    </Pressable>
    {childCount ? <Pressable accessibilityRole="button" accessibilityState={{expanded: !!expanded}} accessibilityLabel={t('tool.nested', {count: childCount})} hitSlop={6} onPress={onToggle} style={s.chev}>
      <Text style={s.chevText}>{childCount}</Text><Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={14} color={palette.muted}/>
    </Pressable> : null}
  </View>;
}

/** The expanded work list: groups of read-only steps, subagent steps nested, first 20 then «ещё N». */
export function ToolLog({steps, loadFull}: {steps: ToolStep[]; loadFull?: LoadFull}) {
  const nodes = useMemo(() => buildLog(steps), [steps]);
  const [limit, setLimit] = useState(FIRST), [open, setOpenStep] = useState<ToolStep | null>(null), [sheet, setSheet] = useState(false), [folded, setFolded] = useState<Record<string, boolean>>({});
  const [helper, setHelper] = useState<HelperRef | null>(null);
  const setOpen = (step: ToolStep) => {setOpenStep(step); setSheet(true);};
  const flip = (key: string) => setFolded(previous => ({...previous, [key]: !previous[key]}));
  const shown = nodes.slice(0, limit);
  return <View style={s.log}>
    {shown.map(node => node.kind === 'group'
      ? <ToolGroup key={node.key} node={node} open={!!folded[node.key]} onToggle={() => flip(node.key)} onOpen={setOpen}/>
      : <View key={node.step.id}>
        <ToolRow step={node.step} onOpen={setOpen} childCount={node.children.length} expanded={!!folded[node.step.id]} onToggle={() => flip(node.step.id)}/>
        {folded[node.step.id] ? node.children.map(child => <ToolRow key={child.id} step={child} nested onOpen={setOpen}/>) : null}
      </View>)}
    {nodes.length > limit ? <Pressable accessibilityRole="button" onPress={() => setLimit(value => value + MORE)} style={s.more}><Text style={s.moreText}>{t('tool.more', {count: nodes.length - limit})}</Text></Pressable> : null}
    <ToolSheet step={open} visible={sheet} onClose={() => setSheet(false)} loadFull={loadFull}
      onOpenSteps={(run, step) => {setSheet(false); setTimeout(() => setHelper({runId: run.runId, title: step.brief || step.label, provider: run.provider, model: run.model, effort: run.effort}), 280);}}/>
    <HelperStepsSheet helper={helper} onClose={() => setHelper(null)}/>
  </View>;
}

// ---------- the steps of a helper ----------
export const STEPS_LOADING = 'Загружаем шаги…';
export const STEPS_MISSING = 'Этот сервер не показывает шаги помощников';
export const STEPS_GONE = 'Шаги этого запуска больше недоступны';
export const STEPS_FAILED = 'Не удалось загрузить шаги';
export const STEPS_EMPTY = 'Пока без шагов';
export type HelperRef = {runId: string; title: string; provider?: string | null; model?: string | null; effort?: string | null};
const stepsText = (n: number) => countWords(n, 'шаг', 'шага', 'шагов');

/** The rows of a helper: one per tool call, the thinking as one quiet line, what it wrote at the end. A row opens the same step sheet as in the chat. */
export function HelperStepsView({state}: {state: ActivityState}) {
  const view = useMemo(() => helperView(state.activity), [state.activity]);
  const [open, setOpen] = useState<ToolStep | null>(null), [sheet, setSheet] = useState(false);
  if (state.missing) return <Text style={s.stepsNote}>{STEPS_MISSING}</Text>;
  if (state.loading) return <Text accessibilityLiveRegion="polite" style={s.stepsNote}>{STEPS_LOADING}</Text>;
  if (state.failed) return <Text accessibilityLiveRegion="polite" style={s.stepsNote}>{STEPS_FAILED}</Text>;
  if (!state.activity) return <Text style={s.stepsNote}>{STEPS_GONE}</Text>;
  const empty = !view.steps.length && !view.thinking && !view.answer;
  return <View style={s.stepsBody}>
    {view.steps.length ? <Text accessibilityRole="header" style={s.stepsCount}>{view.live ? `Идёт · ${stepsText(view.steps.length)}` : stepsText(view.steps.length)}</Text> : null}
    {empty ? <Text style={s.stepsNote}>{view.live ? STEPS_EMPTY : 'Шагов не было'}</Text> : null}
    {view.thinking ? <ReasoningBlock text={view.thinking} running={view.live && !view.steps.length}/> : null}
    {view.steps.map(step => <ToolRow key={step.id} step={step} onOpen={item => {setOpen(item); setSheet(true);}}/>)}
    {view.answer ? <Text selectable style={s.stepsAnswer}>{view.answer}</Text> : null}
    <ToolSheet step={open} visible={sheet} onClose={() => setSheet(false)}/>
  </View>;
}

/** The steps of one run, loaded while `active` (a live run refreshes every 5 s, a finished one is read once). */
export function HelperSteps({runId, active = true}: {runId: string; active?: boolean}) {
  const state = useHelperActivity(runId, active);
  // A server without the step view shows nothing here (the parent also learns it and drops this block).
  return state.missing ? null : <HelperStepsView state={state}/>;
}

/** A helper tapped in a list: its engine and its steps in a bottom sheet (never a separate chat). */
export function HelperStepsSheet({helper, onClose}: {helper: HelperRef | null; onClose: () => void}) {
  const last = useRef<HelperRef | null>(null);
  if (helper) last.current = helper;
  const shown = helper ?? last.current;
  const state = useHelperActivity(helper?.runId ?? null, !!helper);
  // An older server has no steps: the sheet closes quietly and the entry is gone.
  useEffect(() => {if (helper && state.missing) onClose();}, [helper, state.missing, onClose]);
  const engine = shown ? engineLabel({provider: state.activity?.provider ?? shown.provider, model: state.activity?.model ?? shown.model, effort: state.activity?.effort ?? shown.effort}) : '';
  return <Sheet visible={!!helper} onClose={onClose} title={shown?.title ?? ''} subtitle={engine || undefined}>
    <HelperStepsView state={state}/>
  </Sheet>;
}

function ToolGroup({node, open, onToggle, onOpen}: {node: Extract<LogNode, {kind: 'group'}>; open: boolean; onToggle: () => void; onOpen: (step: ToolStep) => void}) {
  const [limit, setLimit] = useState(FIRST);
  return <View>
    <Pressable accessibilityRole="button" accessibilityState={{expanded: open}} onPress={onToggle} style={({pressed}) => [s.row, pressed && {opacity: .6}]}>
      <View style={s.lead}><Icon name="eye" size={16} color={palette.muted}/></View>
      <View style={s.rowText}>
        <Text numberOfLines={1} style={s.rowTitle}>{summaryParts(node.steps).join(' · ')}</Text>
        {!open && groupBrief(node.steps) ? <Text numberOfLines={1} style={s.rowBrief}>{groupBrief(node.steps)}</Text> : null}
      </View>
      <Icon name={open ? 'chevron-down' : 'chevron-right'} size={14} color={palette.muted}/>
    </Pressable>
    {open ? <View style={s.groupBody}>
      {node.steps.slice(0, limit).map(step => <ToolRow key={step.id} step={step} nested onOpen={onOpen}/>)}
      {node.steps.length > limit ? <Pressable accessibilityRole="button" onPress={() => setLimit(value => value + MORE)} style={s.more}><Text style={s.moreText}>{t('tool.more', {count: node.steps.length - limit})}</Text></Pressable> : null}
    </View> : null}
  </View>;
}

/** The latest TodoWrite of the answer as a plain checklist. */
export function TodoList({todos}: {todos: TodoItem[]}) {
  const done = todos.filter(item => item.status === 'completed').length;
  return <View style={s.todo} accessibilityLabel={t('tool.todo.title', {done, total: todos.length})}>
    <Text style={s.todoHead}>{t('tool.todo.title', {done, total: todos.length})}</Text>
    {todos.map((item, index) => <View key={index} style={s.todoRow}>
      <Icon name={item.status === 'completed' ? 'check-circle' : 'circle'} size={16} color={item.status === 'completed' ? palette.success : item.status === 'in_progress' ? palette.accent : palette.subtle}/>
      <Text style={[s.todoText, item.status === 'completed' && {color: palette.muted, textDecorationLine: 'line-through'}, item.status === 'in_progress' && {fontWeight: '600'}]}>{item.text}</Text>
    </View>)}
  </View>;
}

/** «Размышления»: one quiet line; a tap opens the text in place (muted, like a quote). */
export function ReasoningBlock({text, running}: {text: string; running: boolean}) {
  const [open, setOpen] = useState(false);
  const first = text.split('\n').find(line => line.trim())?.trim() ?? '';
  return <>
    <Pressable accessibilityRole="button" accessibilityState={{expanded: open}} accessibilityLabel={t('tool.reasoning')} onPress={() => setOpen(value => !value)} style={({pressed}) => [s.reasoning, pressed && {opacity: .6}]}>
      {running ? <View style={s.reasoningDot}><ActivityIndicator size={14} color={palette.accent}/></View> : null}
      <Text style={s.reasoningTitle}>{t('tool.reasoning')}</Text>
      {open ? null : <Text numberOfLines={1} style={s.reasoningHint}>{first}</Text>}
      <Icon name={open ? 'chevron-down' : 'chevron-right'} size={16} color={palette.subtle}/>
    </Pressable>
    {open ? <View style={s.reasoningBody}><Chunks text={text} style={s.reasoningFull}/></View> : null}
  </>;
}

// ---------- the sheet ----------
function CopyButton({text, label}: {text: string; label: string}) {
  const [done, setDone] = useState(false);
  return <Pressable accessibilityRole="button" accessibilityLabel={label} hitSlop={10} onPress={() => void Native.copyText(text).then(() => {setDone(true); setTimeout(() => setDone(false), 1500);}).catch(() => {})} style={s.copy}>
    <Icon name={done ? 'check' : 'copy'} size={15} color={done ? palette.success : palette.subtle}/>
  </Pressable>;
}
function Section({title, copy, children}: {title: string; copy?: string; children: React.ReactNode}) {
  return <View style={s.section}>
    <View style={s.sectionHead}><Text style={s.sectionTitle}>{title}</Text>{copy ? <CopyButton text={copy} label={`${t('ai.copy')}: ${title}`}/> : null}</View>
    {children}
  </View>;
}
/** Long text as several selectable Text blocks (one 250 KB Text node is slow on Android). */
function Chunks({text, style}: {text: string; style: object}) {
  const blocks = useMemo(() => {
    const lines = text.split('\n'), out: string[] = [];
    for (let i = 0; i < lines.length; i += 200) out.push(lines.slice(i, i + 200).join('\n'));
    return out.length ? out : [''];
  }, [text]);
  return <>{blocks.map((block, index) => <Text key={index} selectable style={style}>{block}</Text>)}</>;
}
const CODE_LINES = 60, DIFF_LINES = 150;
/**
 * Monospace and selectable. Long lines wrap (no horizontal scroller) and there is no inner vertical scroller either: nested
 * ScrollViews inside the sheet's own ScrollView swallowed the swipes, so the sheet scrolls and a long text is cut with «Показать полностью».
 */
function Code({text, tone}: {text: string; tone?: 'error'}) {
  const [all, setAll] = useState(false);
  const cut = useMemo(() => clipLines(text, CODE_LINES), [text]);
  const shown = all ? text : cut.text;
  return <View style={[s.code, tone === 'error' && {backgroundColor: palette.dangerSoft}]}>
    <Chunks text={shown} style={[s.codeText, tone === 'error' && {color: palette.danger}]}/>
    {cut.hidden && !all ? <Pressable accessibilityRole="button" onPress={() => setAll(true)} style={s.showAll}><Text style={s.moreText}>{t('tool.showAll')} · {t('tool.more', {count: cut.hidden})}</Text></Pressable> : null}
  </View>;
}
function Diff({lines}: {lines: DiffLine[]}) {
  const [all, setAll] = useState(false), shown = all ? lines : lines.slice(0, DIFF_LINES);
  return <View style={s.code}>
    {shown.map((line, index) => line.type === 'file' ? <Text key={index} selectable style={[s.diffLine, s.diffFile]}>{line.text}</Text>
      : line.type === 'hunk' ? <Text key={index} style={[s.diffLine, s.diffHunk]}>{line.text}</Text>
      : <Text key={index} selectable style={[s.diffLine, line.type === 'add' && s.diffAdd, line.type === 'del' && s.diffDel]}>{line.type === 'add' ? '+ ' : line.type === 'del' ? '− ' : '  '}{line.text}</Text>)}
    {lines.length > DIFF_LINES && !all ? <Pressable accessibilityRole="button" onPress={() => setAll(true)} style={s.showAll}><Text style={s.moreText}>{t('tool.showAll')} · {t('tool.more', {count: lines.length - DIFF_LINES})}</Text></Pressable> : null}
  </View>;
}
const rawOf = (value: unknown): string => isTruncation(value) ? value.head : typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value, null, 2) ?? '';
const META: Record<string, string> = {file_path: 'Файл', filePath: 'Файл', path: 'Папка', notebook_path: 'Файл', pattern: 'Шаблон', query: 'Запрос', glob: 'Маска', url: 'Адрес', type: 'Тип', offset: 'С строки', limit: 'Строк', command: 'Команда', description: 'Описание', prompt: 'Задание', timeout: 'Таймаут, с', cwd: 'Папка запуска', name: 'Имя', skill: 'Навык'};
function Meta({input}: {input: unknown}) {
  const entries = useMemo(() => inputFields(input).filter(field => !field.long).slice(0, 8), [input]);
  if (!entries.length) return null;
  return <View style={s.meta}>{entries.map(field => <View key={field.key} style={s.metaRow}><Text style={s.metaKey}>{META[field.key] ?? field.key}</Text><Text selectable style={s.metaValue}>{field.value}</Text></View>)}</View>;
}

/** The input of a tool without its own view: short fields as rows, long ones as text blocks. Never the raw JSON envelope or service ids. */
function InputView({input, text}: {input: unknown; text: string}) {
  const fields = useMemo(() => inputFields(input), [input]);
  const short = fields.filter(field => !field.long), long = fields.filter(field => field.long);
  if (!fields.length) return text && (typeof input === 'string' || isTruncation(input)) ? <Section title={t('tool.sheet.input')} copy={text}><Code text={text}/></Section> : null;
  return <>
    {short.length ? <View style={s.meta}>{short.map(field => <View key={field.key} style={s.metaRow}><Text style={s.metaKey}>{META[field.key] ?? field.key}</Text><Text selectable style={s.metaValue}>{field.value}</Text></View>)}</View> : null}
    {long.map(field => <Section key={field.key} title={META[field.key] ?? field.key} copy={field.value}><Code text={field.value}/></Section>)}
  </>;
}

/** A step opened: full input, result, error; specialised for commands, edits, reads/searches and web calls. */
export function ToolSheet({step, visible, onClose, loadFull, onOpenSteps}: {step: ToolStep | null; visible: boolean; onClose: () => void; loadFull?: LoadFull; onOpenSteps?: (run: TaskRun, step: ToolStep) => void}) {
  const [fetched, setFetched] = useState<{from: string; step: ToolStep; cut: boolean} | null>(null), [loading, setLoading] = useState(false), [failed, setFailed] = useState(false);
  const run = useTaskRun(step), hasSteps = useServerHas(RUN_ACTIVITY);
  const shown = step && fetched?.from === step.id ? fetched.step : step;
  const body = useMemo(() => shown ? <Body step={shown}/> : null, [shown]);
  if (!step || !shown) return null;
  const cutField = truncatedField(shown), canLoad = !!loadFull && step.part >= 0 && (!!cutField || !!shown.capped) && fetched?.from !== step.id;
  const load = async () => {
    if (!loadFull) return;
    setLoading(true); setFailed(false);
    try {setFetched({from: step.id, ...(await loadFull(step))});} catch {setFailed(true);} finally {setLoading(false);}
  };
  return <Sheet visible={visible} onClose={onClose} title={shown.label} subtitle={shown.brief}>
    {run ? <View style={s.engineBox}>
      <Text style={s.engineText}>{engineLabel(run)}</Text>
      {onOpenSteps && hasSteps ? <Button title="Открыть шаги" variant="secondary" size="sm" onPress={() => onOpenSteps(run, shown)}/> : null}
    </View> : null}
    {shown.status === 'running' ? <Text style={s.statusLine}>{t('tool.status.running')}</Text> : null}
    {shown.status === 'interrupted' ? <Text style={[s.statusLine, {color: palette.danger}]}>{t('tool.interruptedNote')}</Text> : null}
    {cutField || shown.capped ? <View style={s.cutBox}>
      <Text style={s.cutText}>{cutField ? t('tool.cut', {size: kb(cutField.bytes)}) : t('tool.capped')}</Text>
      {canLoad ? <Button title={loading ? t('tool.loading') : t('tool.load')} variant="secondary" size="sm" loading={loading} onPress={() => void load()}/> : null}
      {failed ? <Text style={[s.cutText, {color: palette.danger}]}>{t('tool.loadFailed')}</Text> : null}
    </View> : null}
    {body}
    {fetched?.from === step.id && fetched.cut ? <Text style={s.cutText}>{t('tool.serverCut')}</Text> : null}
  </Sheet>;
}

function Body({step}: {step: ToolStep}) {
  const out = useMemo(() => isTruncation(step.output) ? {text: step.output.head, failed: false, exit: undefined} : outputText(step.output), [step.output]);
  const inputText = rawOf(step.input);
  const inputObject = step.input && typeof step.input === 'object' && !Array.isArray(step.input) ? step.input as Record<string, unknown> : {};
  const diff = useMemo(() => step.kind === 'edit' ? diffOf(step.name, step.input) : null, [step.kind, step.name, step.input]);
  const links = useMemo(() => step.kind === 'web' ? linksOf(step.input, step.output) : [], [step.kind, step.input, step.output]);
  const noOutput = step.output === undefined || step.output === null || out.text === '';
  const exitNote = out.exit !== undefined ? <Text style={[s.statusLine, out.exit !== 0 && {color: palette.danger}]}>{t('tool.exit', {code: out.exit})}</Text> : null;
  const resultSection = (title: string) => noOutput
    ? (step.status === 'done' ? <Text style={s.muted}>{t('tool.noOutput')}</Text> : null)
    : <Section title={title} copy={out.text}><Code text={out.text}/></Section>;
  const error = step.error ? <Section title={t('tool.sheet.error')} copy={step.error}><Code text={step.error} tone="error"/></Section> : null;
  switch (step.kind) {
    case 'shell': {
      const rawCommand = inputObject.command ?? inputObject.cmd;
      const command = isTruncation(rawCommand) ? rawCommand.head : Array.isArray(rawCommand) ? rawCommand.map(String).join(' ') : typeof rawCommand === 'string' ? rawCommand : typeof step.input === 'string' ? step.input : '';
      return <>
        {inputObject.description && String(inputObject.description) !== step.brief ? <Text style={s.desc}>{String(inputObject.description)}</Text> : null}
        {command ? <Section title={t('tool.sheet.command')} copy={command}><Code text={command}/></Section> : <InputView input={step.input} text={inputText}/>}
        {exitNote}{resultSection(t('tool.sheet.output'))}{error}
      </>;
    }
    case 'edit': return <>
      {diff ? <Section title={t('tool.sheet.diff')} copy={diff.filter(line => line.type === 'add' || line.type === 'del' || line.type === 'ctx').map(line => (line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' ') + line.text).join('\n')}><Diff lines={diff}/></Section>
        : <InputView input={step.input} text={inputText}/>}
      {!noOutput && (step.status === 'error' || out.text.length < 400) ? <Section title={t('tool.sheet.result')}><Code text={out.text}/></Section> : null}{error}
    </>;
    case 'read': case 'search': return <>
      <Meta input={step.input}/>
      {resultSection(step.kind === 'read' ? t('tool.sheet.content') : t('tool.sheet.hits', {count: out.text ? out.text.split('\n').filter(Boolean).length : 0}))}{error}
    </>;
    case 'web': return <>
      <Meta input={step.input}/>
      {links.length ? <Section title={t('tool.sheet.links')}>{links.map(url => <Pressable key={url} accessibilityRole="link" onPress={() => void Linking.openURL(url)} style={({pressed}) => [s.link, pressed && {opacity: .6}]}><Icon name="external" size={14} color={palette.accent}/><Text numberOfLines={2} style={s.linkText}>{url}</Text></Pressable>)}</Section> : null}
      {resultSection(t('tool.sheet.result'))}{error}
    </>;
    case 'agent': return <>
      {inputObject.description && String(inputObject.description) !== step.brief ? <Text style={s.desc}>{String(inputObject.description)}</Text> : null}
      {inputObject.prompt ? <Section title={t('tool.sheet.prompt')} copy={String(inputObject.prompt)}><Code text={String(inputObject.prompt)}/></Section> : null}
      {resultSection(t('tool.sheet.result'))}{error}
    </>;
    default: return <>
      <InputView input={step.input} text={inputText}/>
      {resultSection(t('tool.sheet.result'))}{error}
    </>;
  }
}

const s = StyleSheet.create({
  log: {gap: 0, marginLeft: 12, paddingLeft: 12, borderLeftWidth: 1.5, borderLeftColor: palette.line},
  rowWrap: {flexDirection: 'row', alignItems: 'center'},
  nested: {marginLeft: 12, paddingLeft: 12, borderLeftWidth: 1.5, borderLeftColor: palette.line},
  row: {flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 40, paddingVertical: 2},
  lead: {width: 20, alignItems: 'center'},
  rowText: {flex: 1, minWidth: 0},
  rowTitle: {fontSize: 14, lineHeight: 20, fontWeight: '500', color: palette.ink},
  rowBrief: {fontSize: 13, lineHeight: 18, color: palette.muted},
  rowEngine: {fontSize: 12, lineHeight: 16, color: palette.subtle},
  engineBox: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 12},
  engineText: {flex: 1, fontSize: 13.5, lineHeight: 19, color: palette.muted},
  stepsBody: {gap: 2}, stepsCount: {fontSize: 13, lineHeight: 18, fontWeight: '600', color: palette.muted, marginBottom: 4},
  stepsNote: {fontSize: 15, lineHeight: 22, color: palette.muted, paddingVertical: 8},
  stepsAnswer: {fontSize: 15, lineHeight: 23, color: palette.ink, marginTop: 12},
  mono: {fontFamily: 'monospace', fontSize: 12.5},
  rowState: {fontSize: 13, lineHeight: 18, fontWeight: '600', color: palette.danger},
  chev: {flexDirection: 'row', alignItems: 'center', gap: 2, minHeight: 44, paddingHorizontal: 8},
  chevText: {fontSize: 12, color: palette.muted},
  groupBody: {marginLeft: 12, paddingLeft: 12, borderLeftWidth: 1.5, borderLeftColor: palette.line},
  showAll: {minHeight: 40, justifyContent: 'center'},
  more: {minHeight: 40, justifyContent: 'center', paddingLeft: 30},
  moreText: {fontSize: 13, fontWeight: '600', color: palette.accent},
  todo: {gap: 6, paddingVertical: 4},
  todoHead: {fontSize: 12.5, fontWeight: '600', color: palette.muted},
  todoRow: {flexDirection: 'row', alignItems: 'flex-start', gap: 8},
  todoText: {flex: 1, fontSize: 14, lineHeight: 20, color: palette.ink},
  reasoning: {flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 40, paddingVertical: 4, alignSelf: 'stretch'},
  reasoningDot: {width: 14, height: 14, alignItems: 'center', justifyContent: 'center'},
  reasoningBody: {marginLeft: 4, paddingLeft: 12, borderLeftWidth: 1.5, borderLeftColor: palette.line},
  reasoningTitle: {fontSize: 15, lineHeight: 22, fontWeight: '400', color: palette.muted},
  reasoningHint: {flex: 1, fontSize: 15, lineHeight: 22, color: palette.subtle},
  reasoningFull: {fontSize: 15, lineHeight: 22, color: palette.muted},
  section: {gap: 6, marginBottom: 14},
  sectionHead: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  sectionTitle: {fontSize: 12.5, fontWeight: '600', color: palette.muted},
  copy: {width: 32, height: 32, alignItems: 'center', justifyContent: 'center'},
  code: {backgroundColor: palette.tinted, borderRadius: 10, padding: 10},
  codeText: {fontFamily: 'monospace', fontSize: 12.5, lineHeight: 18, color: palette.ink},
  diffLine: {fontFamily: 'monospace', fontSize: 12.5, lineHeight: 18, color: palette.ink, paddingHorizontal: 4},
  diffAdd: {backgroundColor: palette.successSoft, color: palette.success},
  diffDel: {backgroundColor: palette.dangerSoft, color: palette.danger},
  diffHunk: {color: palette.subtle},
  diffFile: {fontWeight: '700', marginTop: 4},
  meta: {gap: 4, marginBottom: 14},
  metaRow: {flexDirection: 'row', gap: 10},
  metaKey: {width: 78, fontSize: 12.5, color: palette.muted},
  metaValue: {flex: 1, fontSize: 13, color: palette.ink},
  desc: {fontSize: 14, lineHeight: 20, color: palette.ink, marginBottom: 12},
  muted: {fontSize: 13.5, color: palette.muted, marginBottom: 12},
  statusLine: {fontSize: 13, fontWeight: '600', color: palette.muted, marginBottom: 10},
  cutBox: {gap: 8, alignItems: 'flex-start', marginBottom: 14},
  cutText: {fontSize: 12.5, lineHeight: 18, color: palette.muted},
  link: {flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40},
  linkText: {flex: 1, fontSize: 13, color: palette.accent},
});
