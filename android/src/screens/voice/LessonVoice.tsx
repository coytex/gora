import React, {useEffect, useState} from 'react';
import {Pressable, ScrollView, StyleSheet, Text, View} from 'react-native';
import {isRunning, useNativeChat} from '../../gora/chat';
import {lessonApi, type LessonLanguage, type LessonOpen} from '../../gora/lesson';
import {practice} from '../../gora/voice';
import {errorCode, errorText} from '../../native';
import {palette} from '../../theme';
import {Button, Icon, Skeleton, ui} from '../../ui';
import {VoiceMode} from './VoiceMode';

/**
 * 2.0.0-beta.27 lessons, 2.0.0-beta.30 any language (language-lessons v3): voice mode over the owner's lesson chat in that language
 * («English», «Deutsch», …; `languageLesson.open`), not the main hub. With no language yet the owner picks one — the languages that
 * already have a lesson chat come first. [subChatId]/[language] — what the assistant's `language_lesson` tool opened.
 */
export function LessonVoice({subChatId, language, onClose}: {subChatId?: string; language?: string; onClose: () => void}) {
  const [chosen, setChosen] = useState<string | null>(language ?? (subChatId ? 'en' : null));
  const [open, setOpen] = useState<LessonOpen | null>(null), [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!chosen) return;
    let live = true;
    setOpen(null); setError(null);
    practice.qaLesson()
      .then(qa => qa ? lessonApi.openLanguage({language: chosen, subChatId: qa, log: false}) : lessonApi.openLanguage({language: chosen, ...(subChatId ? {subChatId} : {})}))
      // An older server (no languageLesson): English lessons as before.
      .catch(failure => {if (errorCode(failure) === 'QA_LESSON_MISSING' || chosen !== 'en') throw failure; return lessonApi.open(subChatId ? {subChatId} : {});})
      .then(result => {if (live) setOpen(result);})
      .catch(failure => {if (live) setError(errorText(failure));});
    return () => {live = false;};
  }, [chosen, subChatId]);
  if (!chosen) return <LanguagePicker onPick={setChosen} onClose={onClose}/>;
  if (error) return <View style={[ui.screen, s.center]}>
    <Text style={s.title}>Урок не открылся</Text>
    <Text style={s.detail}>{error}</Text>
    <Button title="Закрыть" variant="secondary" onPress={onClose}/>
  </View>;
  if (!open) return <View style={[ui.screen, s.center]}><Text style={s.detail}>Открываю урок…</Text></View>;
  return <Lesson open={open} language={open.language ?? chosen} onClose={onClose}/>;
}

function Lesson({open, language, onClose}: {open: LessonOpen; language: string; onClose: () => void}) {
  const chat = useNativeChat({kind: 'chat', chatId: open.chatId, subChatId: open.subChatId});
  const send = async (text: string) => {
    if (isRunning(chat.view)) {await chat.interrupt(text); return true;}
    return chat.submit(text);
  };
  if (!chat.view) return <View style={[ui.screen, s.center]}><Text style={s.detail}>Открываю урок…</Text></View>;
  return <VoiceMode view={chat.view} send={send} onClose={onClose} lesson={{subChatId: open.subChatId, language, name: open.name}}/>;
}

const FLAG: Record<string, string> = {en: '🇬🇧', de: '🇩🇪', es: '🇪🇸', fr: '🇫🇷', it: '🇮🇹', pt: '🇵🇹', pl: '🇵🇱', tr: '🇹🇷', nl: '🇳🇱'};

/** «Какой язык учим?» — the server's list (Russian name + the language's own), lessons already started first. */
function LanguagePicker({onPick, onClose}: {onPick: (code: string) => void; onClose: () => void}) {
  const [list, setList] = useState<LessonLanguage[] | null>(null), [error, setError] = useState<string | null>(null);
  useEffect(() => {
    lessonApi.languages().then(items => setList([...items].sort((a, b) => Number(!!b.subChatId) - Number(!!a.subChatId))))
      // An older server has English only.
      .catch(failure => {setError(errorText(failure)); setList([{code: 'en', name: 'Английский', native: 'English', subChatId: null}]);});
  }, []);
  return <View style={ui.screen}>
    <View style={s.head}>
      <Text style={s.headTitle} accessibilityRole="header">Какой язык учим?</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Закрыть" hitSlop={8} onPress={onClose}><Icon name="close" size={22} color={palette.ink}/></Pressable>
    </View>
    <ScrollView contentContainerStyle={s.list}>
      {!list ? <Skeleton height={64} count={5}/> : list.map(item => <Pressable key={item.code} accessibilityRole="button" accessibilityLabel={`${item.name}${item.subChatId ? ', продолжить' : ''}`}
        onPress={() => onPick(item.code)} style={({pressed}) => [s.row, pressed && {opacity: .8}]}>
        <Text style={s.flag}>{FLAG[item.code] ?? '🌐'}</Text>
        <View style={{flex: 1}}>
          <Text style={s.rowTitle}>{item.name}</Text>
          <Text style={s.rowDetail}>{item.native}{item.subChatId ? ' · урок уже начат' : ''}</Text>
        </View>
        <Icon name="chevron-right" size={18} color={palette.muted}/>
      </Pressable>)}
      {error ? <Text style={s.detail}>Сервер пока знает только английский.</Text> : null}
      <Text style={s.foot}>Gora ведёт урок голосом: проверит уровень, составит план по звукам, даст фразы и оценит каждое слово. Вопросы можно задавать по-русски.</Text>
    </ScrollView>
  </View>;
}

const s = StyleSheet.create({
  center: {alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24},
  title: {fontSize: 18, fontWeight: '700', color: palette.ink},
  detail: {fontSize: 15, color: palette.muted, textAlign: 'center'},
  head: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, minHeight: 56, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.line},
  headTitle: {fontSize: 20, fontWeight: '700', color: palette.ink},
  list: {padding: 16, gap: 8},
  row: {flexDirection: 'row', alignItems: 'center', gap: 16, padding: 16, borderRadius: 16, backgroundColor: palette.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.line},
  flag: {fontSize: 28},
  rowTitle: {fontSize: 17, fontWeight: '600', color: palette.ink},
  rowDetail: {fontSize: 14, color: palette.muted, marginTop: 2},
  foot: {fontSize: 13, lineHeight: 18, color: palette.subtle, paddingTop: 8},
});
