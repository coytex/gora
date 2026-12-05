import React, {useEffect, useRef, useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {useResource} from '../../../api';
import {bridge, rpcPath} from '../../../native';
import {palette} from '../../../theme';
import {DRAFT_PAUSE_MS, draftDiffers, draftToForm, formToDraft, projectNameOf, USER, whereLabel, type EditorDraft, type Where} from '../../../gora/settings/extensions';
import {ActionSheet, Chip, LinkButton} from '../../../ui';
import {NavRow} from '../kit';

export type ProjectRef = {id: string; name: string; path?: string};
/** The projects the owner can place a skill, a command or an agent in (those with a folder). */
export function useProjectRefs(active: boolean) {
  const res = useResource<ProjectRef[]>(rpcPath('projects.list', {}), {active, cache: false});
  return {...res, list: (res.data ?? []).filter(item => item.path)};
}
/** «Где»: a row with the current place; it opens a sheet of «Мои» and the projects. `locked` (editing) shows it as a fact. */
export function WhereRow({where, projects, onChange, locked, first}: {where: Where; projects: ProjectRef[]; onChange: (where: Where) => void; locked?: boolean; first?: boolean}) {
  const [open, setOpen] = useState(false);
  return <>
    <NavRow first={first} title="Где" line={whereLabel(where)} onPress={() => !locked && setOpen(true)} disabled={locked}/>
    <ActionSheet visible={open} onClose={() => setOpen(false)} title="Где" actions={[{label: 'Мои', selected: where.kind === 'user', onPress: () => onChange(USER)}, ...projects.map(project => ({label: `Проект ${project.name}`, selected: where.kind === 'project' && where.path === project.path, onPress: () => onChange({kind: 'project', path: project.path!, name: project.name})}))]}/>
  </>;
}
/** The chip «Проект Acme ×» of a list opened from a project; it removes the filter. */
export const ProjectChip = ({name, onClear}: {name: string; onClear: () => void}) => <View style={st.chip}><Chip label={`Проект ${name}  ×`} selected onPress={onClear}/></View>;
export const projectOf = (path: string | undefined, name: string | undefined): Where => path ? {kind: 'project', path, name: name ?? projectNameOf(path)} : USER;

/**
 * The draft of a text editor (C30, C33) in the app's own storage, not in the memory of the process: it is written 500 ms after the last
 * keystroke and survives the process being killed. Back never asks «Сохранить?». A restored draft says so once, with «Сбросить».
 */
export function useEditorDraft(key: string, base: EditorDraft, enabled: boolean) {
  const [draft, setDraft] = useState<EditorDraft>(base), [restored, setRestored] = useState(false), [ready, setReady] = useState(!enabled);
  const baseRef = useRef(base); baseRef.current = base;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null), alive = useRef(true);
  useEffect(() => {alive.current = true; return () => {alive.current = false; if (timer.current) clearTimeout(timer.current);};}, []);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void (async () => {
      try {
        const stored = formToDraft(await bridge.readFormDraft(key));
        if (!cancelled && stored && draftDiffers(stored, baseRef.current)) {setDraft(stored); setRestored(true);}
      } catch {/* an older app or no storage: the editor just starts clean */}
      if (!cancelled) setReady(true);
    })();
    return () => {cancelled = true;};
  }, [key, enabled]);
  const update = (patch: Partial<EditorDraft>) => {
    setDraft(previous => {
      const next = {...previous, ...patch};
      if (enabled) {
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          const write = draftDiffers(next, baseRef.current) ? bridge.writeFormDraft(key, draftToForm(next)) : bridge.eraseFormDraft(key);
          void Promise.resolve(write).catch(() => undefined);
        }, DRAFT_PAUSE_MS);
      }
      return next;
    });
  };
  const forget = () => {if (timer.current) clearTimeout(timer.current); void Promise.resolve(bridge.eraseFormDraft(key)).catch(() => undefined);};
  const reset = () => {forget(); setDraft(baseRef.current); setRestored(false);};
  return {draft, update, restored, ready, reset, forget};
}
export const DraftBanner = ({onReset}: {onReset: () => void}) => <View style={st.banner}><Text style={st.bannerText}>Черновик восстановлен</Text><LinkButton title="Сбросить" onPress={onReset}/></View>;
const st = StyleSheet.create({
  chip: {paddingHorizontal: 16, paddingVertical: 8, alignItems: 'flex-start'},
  banner: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, minHeight: 40, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.line}, bannerText: {fontSize: 13, color: palette.muted},
});
