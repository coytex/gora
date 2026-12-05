import React, {useMemo, useState} from 'react';
import {ActivityIndicator, Linking, Pressable, StyleSheet, Text, View} from 'react-native';
import {host, type Answer} from '../crm/ai-answer';
import {AiMarkdown} from './AiMarkdown';
import {displayText} from '../gora/speech';
import {label, t} from '../ai-text';
import {time} from '../format';
import {Native} from '../native';
import {palette} from '../theme';
import {Avatar, Button, Icon} from '../ui';
import {ToolLog, TodoList, ReasoningBlock, type LoadFull} from './ToolStep';
import {QuestionCard} from './QuestionCard';
import {PlanCard} from './PlanCard';
import {failureNote, isRow, type ToolStep} from '../gora/tool-steps';
import {collapseMessage, toolSummary} from './message-text';
import {isApprovalStep} from '../gora/conversation';

type Author = {id: string; name: string} | null;

/** A question: mine on the right; in chats with several people, others on the left with their name. A long press opens the message menu. */
export function UserBubble({text, author, mine, note, onMenu, at}: {text: string; author?: Author; mine: boolean; note?: string; onMenu?: () => void; at?: string}) {
  // A long prompt (a task brief, a pasted log) shows its first lines; «Показать полностью» opens the rest in place.
  const [full, setFull] = useState(false);
  const folded = useMemo(() => collapseMessage(text), [text]);
  const shown = folded.cut && !full ? folded.text + '…' : text;
  const toggle = folded.cut ? <Pressable accessibilityRole="button" accessibilityState={{expanded: full}} hitSlop={6} onPress={() => setFull(value => !value)} style={s.fold}><Text style={s.foldText}>{full ? t('tool.collapse') : t('tool.showAll')}</Text></Pressable> : null;
  if (mine) return <View style={s.userRow}>
    {note ? <View style={s.mention}><Text style={s.note} numberOfLines={1}>{note}</Text></View> : null}
    <Pressable accessibilityRole="button" accessibilityLabel={shown} disabled={!onMenu} delayLongPress={350} onLongPress={onMenu} style={s.userPress}><Text style={s.user} selectable={!onMenu}>{shown}</Text></Pressable>
    {toggle}
    {at && time(at) ? <Text style={s.stamp}>{time(at)}</Text> : null}
  </View>;
  return <View style={s.otherRow}>
    <Avatar name={author?.name ?? '?'} size={28}/>
    <View style={{flexShrink: 1, gap: 4}}>
      <Text style={s.author}>{author?.name ?? ''}</Text>
      {note ? <View style={s.mention}><Text style={s.note} numberOfLines={1}>{note}</Text></View> : null}
      <Pressable disabled={!onMenu} delayLongPress={350} onLongPress={onMenu}><Text style={s.other} selectable={!onMenu}>{shown}</Text></Pressable>
      {toggle}
    </View>
  </View>;
}

/** An answer: the assistant's mark on the left; the work it did in one line, the text, sources and a quiet toolbar. */
export function AnswerCard({answer, live = false, onDecide, canDecide = true, header, helpers, onStop, at, loadFull, interactive = false, hideAsks = false, onReply, onMenu, onRetry, after}: {answer: Answer; live?: boolean; onDecide: (id: string, approve: boolean) => void; canDecide?: boolean; header?: React.ReactNode; helpers?: React.ReactNode; onStop?: () => void; at?: string;
  /** Gora agent log: fetch one tool part in full (`chats.getSubChatToolPart`). */
  loadFull?: LoadFull;
  /** The newest answer of a chat that accepts a reply: its question and plan cards answer through `onReply`. */
  interactive?: boolean; onReply?: (text: string) => void;
  /** The question/plan card is shown above the composer instead (the newest answer of a chat). */
  hideAsks?: boolean;
  /** Long press on the answer / the «⋯» button: the message menu. */
  onMenu?: () => void;
  /** «Ещё раз» in the toolbar: only the newest answer gets it. */
  onRetry?: () => void;
  /** Rendered under the answer text (the failure block of a failed run). */
  after?: React.ReactNode}) {
  const [steps, setSteps] = useState(false), [allSources, setAllSources] = useState(false), [copied, setCopied] = useState(false);
  const running = live && (answer.status === 'running' || answer.status === 'waiting');
  // 2.0.0-beta.13 voice answers: the bubble shows the `<display>` block when there is one (the spoken part is for TTS).
  const body = displayText(answer.report || answer.text);
  // The agent log (typed steps from stepsOf): every step incl. subagent ones; the CRM assistant's plain steps keep the old trail.
  const tools = useMemo(() => answer.steps.filter(step => !!step.kind) as unknown as ToolStep[], [answer.steps]);
  const rows = useMemo(() => tools.filter(isRow), [tools]);
  const mainSteps = tools.length ? rows : answer.steps.filter(step => !step.scope || step.scope === 'main');
  const todo = useMemo(() => [...tools].reverse().find(step => step.todos?.length)?.todos, [tools]);
  const asks = tools.filter(step => step.questions?.length || step.plan);
  const lastAsk = asks[asks.length - 1]?.id;
  // A tool that waits for the owner's approval is not a failure (the card over the composer says what it needs).
  const failing = useMemo(() => rows.filter(step => !isApprovalStep(step)), [rows]);
  const badCount = failing.filter(step => step.status === 'error' || step.status === 'interrupted').length, bad = badCount > 0;
  const failed = useMemo(() => bad ? failureNote(failing) : '', [bad, failing]);
  const current = [...answer.steps].reverse().find(step => step.ok === undefined);
  const cited = new Set([...`${answer.report}\n${answer.text}`.matchAll(/\[(\d{1,3})\]/gu)].map(match => Number(match[1])));
  const sources = answer.sources.filter(source => cited.has(source.n) || source.read);
  // One quiet grey row per run of steps: «Выполнено 3 команды ›»; live it says «Работает…», on a pending approval «Ждёт решения».
  const lastStep = [...mainSteps].reverse()[0] as {label?: string; brief?: string} | undefined;
  const lastLabel = current ? label(current.label) : lastStep?.label ? label(lastStep.label) : '';
  const summary = tools.length ? toolSummary(rows) : mainSteps.length ? `Шаги · ${mainSteps.length}` : '';
  const trail = running && answer.status === 'waiting' ? 'Ждёт решения' : running && mainSteps.length ? 'Работает…' : mainSteps.length ? summary : running ? t('ai.thinking') : '';
  return <View style={s.answerRow}>
    <View style={s.answer}>
      {header ? <View style={s.answerHeader}>{header}</View> : null}
      {answer.handoff ? <View style={s.handoff}><Icon name="vortex" size={13} color={palette.accent}/><Text style={s.handoffText} numberOfLines={1}>{t('ai.project.fromProject', {project: answer.handoff.projectName})}</Text></View> : null}
      {answer.research && (running || !answer.report) ? <View style={s.research}>
        <View style={s.researchHead}>{running ? <ActivityIndicator size="small" color={palette.accent}/> : <Icon name="vortex" size={16} color={palette.accent}/>}<Text style={s.researchStage}>{['plan', 'search', 'reflect', 'write', 'done', 'nosources'].includes(answer.research.stage) ? t(`ai.research.stage.${answer.research.stage as 'plan'}`) : t('ai.research.working')}</Text></View>
        {answer.research.goal ? <Text style={s.researchGoal}>{answer.research.goal}</Text> : null}
        {answer.research.steps.map(step => <View key={step.id} style={s.researchStep}><Text style={[s.stepMark, step.status === 'done' && {color: palette.success}]}>{step.status === 'done' ? '✓' : step.status === 'failed' ? '!' : step.status === 'in_progress' ? '◌' : '○'}</Text><Text style={[s.stepText, step.status === 'in_progress' && {fontWeight: '600', color: palette.ink}]}>{step.title}</Text></View>)}
        <Text style={s.meta}>{t('ai.research.stats', {sources: answer.sources.length, read: answer.steps.filter(step => step.name === 'read_page' && step.ok).length})}</Text>
      </View> : answer.research ? <View style={s.trail}><Icon name="vortex" size={14} color={palette.accent}/><Text style={s.trailText}>{t('ai.research.summary', {count: answer.sources.length})}</Text></View> : null}
      {answer.reasoning ? <ReasoningBlock text={answer.reasoning} running={running && !body}/> : null}
      {!answer.research && (mainSteps.length || (running && !body)) ? <Pressable accessibilityRole="button" accessibilityState={{expanded: steps}} accessibilityLabel={running && lastLabel && mainSteps.length ? `${trail} ${lastLabel}` : undefined} disabled={!mainSteps.length} onPress={() => setSteps(value => !value)} style={({pressed}) => [s.trail, pressed && {opacity: .6}]}>
        {running ? <View style={s.trailDot}><ActivityIndicator size={14} color={palette.accent}/></View> : null}
        <Text style={s.trailText} numberOfLines={steps ? undefined : 1}>{trail}</Text>
        {bad && !running ? <Text style={s.trailBad}>{t('tool.trail.bad', {count: badCount})}</Text> : null}
        {mainSteps.length ? <Icon name={steps ? 'chevron-down' : 'chevron-right'} size={16} color={palette.subtle}/> : null}
      </Pressable> : null}
      {bad && !running && failed ? <Text style={s.trailWhy} numberOfLines={steps ? undefined : 2}>{failed}</Text> : null}
      {steps && tools.length ? <ToolLog steps={tools} loadFull={loadFull}/> : null}
      {todo && !running ? <TodoList todos={todo}/> : null}
      {hideAsks ? null : asks.map(step => step.questions?.length ? <QuestionCard key={step.id} questions={step.questions} interactive={interactive && step.id === lastAsk} onReply={onReply}/>
        : step.plan ? <PlanCard key={step.id} plan={step.plan} interactive={interactive && step.id === lastAsk} onReply={onReply}/> : null)}
      {steps && !tools.length ? <View style={s.timeline}>{mainSteps.map(step => <View key={step.id} style={s.timelineRow}>
        <View style={[s.node, step.ok === true && {backgroundColor: palette.success + '2E'}, step.ok === false && {backgroundColor: palette.danger + '2E'}]}><Text style={[s.nodeText, {color: step.ok === false ? palette.danger : step.ok ? palette.success : palette.muted}]}>{step.ok === undefined ? '…' : step.ok ? '✓' : '!'}</Text></View>
        <Text style={s.timelineText}>{label(step.label)}{step.brief ? `\n${label(step.brief)}` : ''}</Text>
      </View>)}</View> : null}
      {helpers}
      {answer.actions.map(action => <View key={action.actionId} style={[s.action, action.status !== 'pending' && {opacity: .75, borderColor: palette.line}]}>
        <Text style={s.actionTitle}>{action.summary}</Text>
        <Text style={s.meta}>{['pending', 'approved', 'rejected', 'done', 'failed', 'expired'].includes(action.status) ? t(`ai.action.${action.status as 'pending'}`) : action.status}</Text>
        {action.status === 'pending' && canDecide ? <View style={s.actionButtons}><Button title={t('ai.action.approve')} size="sm" onPress={() => onDecide(action.actionId, true)}/><Button title={t('ai.action.reject')} size="sm" variant="secondary" onPress={() => onDecide(action.actionId, false)}/></View> : null}
      </View>)}
      {body ? <Pressable disabled={!onMenu || running} delayLongPress={350} onLongPress={onMenu}><AiMarkdown text={body} sources={answer.sources} selectable={!onMenu || running}/></Pressable> : null}
      {after}
      {answer.report && answer.text ? <AiMarkdown text={displayText(answer.text)} sources={answer.sources}/> : null}
      {answer.status === 'stopped' || answer.error ? <Text style={s.error}>{answer.status === 'stopped' ? t('ai.stopped') : t('ai.errorPrefix', {error: label(answer.error)})}</Text> : null}
      {sources.length ? <View style={s.sources}>
        {(allSources ? sources : sources.slice(0, 4)).map(source => <Pressable key={source.n} accessibilityRole="link" onPress={() => void Linking.openURL(source.url)} style={({pressed}) => [s.source, pressed && {opacity: .7}]}>
          <Text style={s.sourceN}>{source.n}</Text><View style={{flex: 1}}><Text numberOfLines={1} style={s.sourceTitle}>{source.title}</Text><Text numberOfLines={1} style={s.sourceHost}>{host(source.url)}</Text></View>
        </Pressable>)}
        {!allSources && sources.length > 4 ? <Pressable accessibilityRole="button" onPress={() => setAllSources(true)}><Text style={s.more}>{t('ai.sources.more', {count: sources.length - 4})}</Text></Pressable> : null}
      </View> : null}
      {running && onStop ? <Pressable accessibilityRole="button" onPress={onStop} style={s.stop}><View style={s.stopMini}/><Text style={s.toolText}>{t('ai.stop')}</Text></Pressable> : null}
      {!running && body && interactive ? <View style={s.toolbar}>
        <Pressable accessibilityRole="button" accessibilityLabel={copied ? t('ai.copied') : t('ai.copy')} onPress={() => void Native.copyText(body).then(() => {setCopied(true); setTimeout(() => setCopied(false), 1500);}).catch(() => {})} style={({pressed}) => [s.tool, pressed && s.toolPressed]}><Icon name={copied ? 'check' : 'copy'} size={18} color={copied ? palette.success : palette.subtle}/></Pressable>
        {onRetry ? <Pressable accessibilityRole="button" accessibilityLabel="Повторить ответ" onPress={onRetry} style={({pressed}) => [s.tool, pressed && s.toolPressed]}><Icon name="refresh" size={18} color={palette.subtle}/></Pressable> : null}
        {onMenu ? <Pressable accessibilityRole="button" accessibilityLabel={t('msg.menu')} onPress={onMenu} style={({pressed}) => [s.tool, pressed && s.toolPressed]}><Icon name="more" size={18} color={palette.subtle}/></Pressable> : null}
        {at && time(at) ? <Text style={s.stampRight}>{time(at)}</Text> : null}
      </View> : null}
    </View>
  </View>;
}

const s = StyleSheet.create({
  hero: {alignItems: 'center', gap: 8, paddingVertical: 16},
  heroTitle: {fontSize: 22, fontWeight: '700', color: palette.ink},
  heroText: {fontSize: 14, lineHeight: 20, color: palette.muted, textAlign: 'center', paddingHorizontal: 12},
  suggestions: {alignSelf: 'stretch', gap: 8, marginTop: 8},
  suggestion: {padding: 12, borderRadius: 14, backgroundColor: palette.surface, gap: 2},
  suggestionKind: {fontSize: 11, color: palette.muted, textTransform: 'uppercase', letterSpacing: .4},
  suggestionText: {fontSize: 15, color: palette.ink},
  unread: {width: 9, height: 9, borderRadius: 5, backgroundColor: palette.accent},
  feed: {padding: 16, gap: 22, paddingBottom: 24},
  empty: {textAlign: 'center', color: palette.muted, marginTop: 40, fontSize: 14, lineHeight: 20},
  sharedNote: {alignSelf: 'center', fontSize: 12.5, color: palette.muted, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, backgroundColor: palette.surface, overflow: 'hidden'},
  userRow: {alignItems: 'flex-end', alignSelf: 'stretch', gap: 6},
  userPress: {maxWidth: '80%', alignSelf: 'flex-end'},
  stamp: {fontSize: 12, lineHeight: 16, color: palette.subtle, alignSelf: 'flex-end', paddingRight: 4, marginTop: -2},
  user: {textAlign: 'left', backgroundColor: palette.surfaceAlt, color: palette.ink, paddingHorizontal: 16, paddingVertical: 12, borderRadius: 22, fontSize: 17, lineHeight: 24, overflow: 'hidden'},
  otherRow: {flexDirection: 'row', alignItems: 'flex-start', gap: 8, maxWidth: '88%'},
  author: {fontSize: 13, lineHeight: 18, fontWeight: '600', color: palette.muted},
  other: {backgroundColor: palette.surfaceAlt, color: palette.ink, paddingHorizontal: 16, paddingVertical: 12, borderRadius: 22, fontSize: 17, lineHeight: 24, overflow: 'hidden'},
  note: {fontSize: 13, lineHeight: 18, color: palette.muted},
  mention: {height: 28, maxWidth: '100%', paddingHorizontal: 10, borderRadius: 14, backgroundColor: palette.surfaceAlt, justifyContent: 'center', alignSelf: 'flex-end'},
  answerRow: {flexDirection: 'row', alignItems: 'flex-start'},
  answer: {flex: 1, gap: 12, minWidth: 0},
  answerHeader: {flexDirection: 'row', alignItems: 'center', gap: 8},
  handoff: {flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', paddingVertical: 4},
  handoffText: {fontSize: 12.5, color: palette.muted, fontWeight: '500'},
  trail: {flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', maxWidth: '100%', minHeight: 40, paddingVertical: 4},
  trailDot: {width: 14, height: 14, alignItems: 'center', justifyContent: 'center'},
  trailText: {flexShrink: 1, fontSize: 15, lineHeight: 22, fontWeight: '400', color: palette.muted},
  trailBad: {flexShrink: 0, fontSize: 13, lineHeight: 18, fontWeight: '600', color: palette.danger},
  trailWhy: {fontSize: 13, lineHeight: 18, color: palette.muted, marginTop: -8},
  fold: {minHeight: 44, justifyContent: 'center', alignSelf: 'flex-end'},
  foldText: {fontSize: 14, lineHeight: 20, fontWeight: '600', color: palette.accent},
  timeline: {gap: 8, paddingLeft: 2},
  timelineRow: {flexDirection: 'row', gap: 10, alignItems: 'flex-start'},
  node: {width: 18, height: 18, borderRadius: 9, alignItems: 'center', justifyContent: 'center', backgroundColor: palette.surface, marginTop: 1},
  nodeText: {fontSize: 10, fontWeight: '700'},
  timelineText: {flex: 1, fontSize: 13, color: palette.ink, lineHeight: 18},
  research: {padding: 16, borderRadius: 18, backgroundColor: palette.surfaceAlt, gap: 8, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  researchHead: {flexDirection: 'row', alignItems: 'center', gap: 8},
  researchStage: {fontSize: 14.5, fontWeight: '600', color: palette.ink},
  researchGoal: {fontSize: 13.5, color: palette.ink, lineHeight: 19},
  researchStep: {flexDirection: 'row', gap: 8},
  stepMark: {width: 14, color: palette.muted, fontSize: 13},
  stepText: {flex: 1, fontSize: 13, color: palette.muted, lineHeight: 18},
  meta: {fontSize: 12, color: palette.muted},
  action: {padding: 12, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.accent, gap: 6, backgroundColor: palette.surface},
  actionTitle: {fontSize: 14.5, fontWeight: '600', color: palette.ink},
  actionButtons: {flexDirection: 'row', gap: 8, marginTop: 4},
  error: {color: palette.muted, fontSize: 13.5, lineHeight: 19},
  sources: {gap: 6},
  source: {flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, paddingHorizontal: 12, borderRadius: 12, backgroundColor: palette.surfaceAlt},
  sourceN: {width: 22, height: 22, borderRadius: 11, textAlign: 'center', lineHeight: 22, fontSize: 11, fontWeight: '700', color: palette.muted, backgroundColor: palette.tinted, overflow: 'hidden'},
  sourceTitle: {fontSize: 14, lineHeight: 20, color: palette.ink},
  sourceHost: {fontSize: 12, lineHeight: 16, color: palette.muted},
  more: {fontSize: 13, color: palette.accent, paddingVertical: 4},
  toolbar: {flexDirection: 'row', alignItems: 'center', marginLeft: -8, marginTop: 4},
  tool: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', width: 40, height: 40, borderRadius: 20},
  toolPressed: {backgroundColor: palette.sunken},
  stampRight: {marginLeft: 'auto', fontSize: 12, lineHeight: 16, color: palette.subtle, paddingRight: 8},
  toolText: {fontSize: 14, lineHeight: 20, color: palette.muted},
  stop: {flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start', minHeight: 44, paddingRight: 8},
  stopMini: {width: 10, height: 10, borderRadius: 2, backgroundColor: palette.muted},
  readOnly: {margin: 12, padding: 14, borderRadius: 16, borderWidth: 1, borderStyle: 'dashed', borderColor: palette.line, textAlign: 'center', color: palette.muted, fontSize: 14},
  composer: {marginHorizontal: 10, marginBottom: 8, marginTop: 4, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 8, gap: 6, borderRadius: 22, backgroundColor: palette.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  input: {color: palette.ink, fontSize: 15.5, lineHeight: 21, minHeight: 24, maxHeight: 140, paddingVertical: 2, paddingHorizontal: 2, textAlignVertical: 'top'},
  composerBar: {flexDirection: 'row', alignItems: 'center', gap: 6},
  chip: {flexDirection: 'row', alignItems: 'center', gap: 6, height: 32, paddingHorizontal: 11, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  chipOn: {backgroundColor: palette.accentSoft, borderColor: palette.accentSoft},
  chipText: {fontSize: 13, fontWeight: '600', color: palette.muted},
  send: {width: 36, height: 36, backgroundColor: palette.accent, borderRadius: 18, alignItems: 'center', justifyContent: 'center'},
  stopSquare: {width: 12, height: 12, borderRadius: 3},
  modeBar: {flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 18, paddingHorizontal: 12, paddingVertical: 8, borderTopLeftRadius: 14, borderTopRightRadius: 14, backgroundColor: palette.accentSoft},
  modeText: {flex: 1, fontSize: 12.5, color: palette.accent, fontWeight: '500'},
});
