import React, {useEffect, useState} from 'react';
import {useResource} from '../../api';
import {LOCALE_NOTE, WIDGETS_NOTE, widgetsLine} from '../../gora/settings/notify-page';
import {LOCALE_LABELS, UNREADABLE} from '../../gora/settings/summary';
import {read} from '../../gora/settings/access';
import {rpc} from '../../gora/settings/rpc';
import {roleForbidden} from '../../gora/device-access';
import {widgets, type WidgetsStatus} from '../../gora/widgets';
import {Native, errorText, rpcPath} from '../../native';
import {useScreenActive} from '../../nav';
import {themePreference, type ThemePreference} from '../../theme';
import {useToast} from '../../ui';
import {InfoRow, Note, Section, SettingsPage, SwitchRow, useLink, useSettingsAccess, NEEDS_LINK} from './kit';
import {Choice} from './voice/parts';

const THEMES: Array<{value: ThemePreference; label: string; icon: 'smartphone' | 'sun' | 'moon'}> = [
  {value: 'system', label: 'Как в системе', icon: 'smartphone'}, {value: 'light', label: 'Светлая', icon: 'sun'}, {value: 'dark', label: 'Тёмная', icon: 'moon'},
];

/** C46 «Внешний вид»: the theme (at once), the language the server writes to the owner in, the widgets' privacy. */
export function AppearanceScreen() {
  const active = useScreenActive(), toast = useToast(), link = useLink(), {access, can} = useSettingsAccess(), readSettings = can(read('settings'));
  const [theme, setTheme] = useState<ThemePreference>(themePreference);
  const locale = useResource<{locale: 'ru' | 'en'}>(readSettings ? rpcPath('i18n.getLocale', {}) : null, {active, cache: false});
  const [status, setStatus] = useState<WidgetsStatus | null>(null), [widgetsFailed, setWidgetsFailed] = useState(false);
  useEffect(() => {if (active && widgets.available()) void widgets.status().then(value => {setStatus(value); setWidgetsFailed(false);}).catch(() => setWidgetsFailed(true));}, [active]);
  const count = status ? Object.values(status.installed).reduce((sum, n) => sum + n, 0) : null;

  const pickTheme = (value: ThemePreference) => {
    if (value === theme) return;
    const before = theme;
    setTheme(value);
    void Native.setThemePreference(value).catch(failure => {setTheme(before); toast.show(errorText(failure), 'error');});
  };
  const pickLocale = async (next: 'ru' | 'en') => {
    const before = locale.data?.locale;
    locale.setData(() => ({locale: next}));
    try {await rpc('i18n.setLocale', {locale: next});}
    catch (failure) {locale.setData(() => before ? {locale: before} : null); toast.show(roleForbidden(failure) ? 'Недостаточно прав: нужно «Настройки» — полный доступ' : errorText(failure), 'error');}
  };
  const toggleWidgets = async (on: boolean) => {
    const before = status;
    setStatus(current => current ? {...current, showContent: on} : current);
    try {setStatus(await widgets.setShowContent(on));} catch {setStatus(before); toast.show('Не удалось изменить. Попробуйте ещё раз', 'error');}
  };
  const canLocale = access.canWrite('settings') && !link.offline;

  return <SettingsPage title="Внешний вид">
    <Section title="Тема">
      <Choice label="Тема" options={THEMES} value={theme} onChange={pickTheme}/>
    </Section>
    <Section title="Язык сообщений сервера" note={LOCALE_NOTE}>
      {locale.data && canLocale
        ? <Choice label="Язык сообщений сервера" value={locale.data.locale} onChange={value => void pickLocale(value)} options={[{value: 'ru', label: LOCALE_LABELS.ru}, {value: 'en', label: LOCALE_LABELS.en}]}/>
        : <InfoRow first title="Язык" value={locale.data ? LOCALE_LABELS[locale.data.locale] : readSettings && locale.loading ? '…' : '–'}
          line={link.offline ? NEEDS_LINK : !readSettings || (!access.canWrite('settings') && locale.data) ? 'Менять может роль с правом «Настройки»' : locale.error && !locale.data ? UNREADABLE : undefined}/>}
    </Section>
    {widgets.available() ? <Section title="Виджеты" note={WIDGETS_NOTE}>
      <SwitchRow first icon="eye" title="Показывать содержимое на виджетах" line={widgetsFailed ? UNREADABLE : widgetsLine(count)} value={!!status?.showContent} disabled={!status} onChange={on => void toggleWidgets(on)}/>
    </Section> : null}
    {link.offline ? <Note text="Нет связи: тема и виджеты работают как обычно."/> : null}
  </SettingsPage>;
}
