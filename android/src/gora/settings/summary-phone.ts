import {themePreference} from '../../theme';
import {allowed, read} from './access';
import {rpc} from './rpc';
import {aboutLine, appearanceLine, notificationsLine, securityLine, voiceLine, type Line} from './summary';
import {LOADERS, part} from './summary-data';
import {pushNative} from '../push-native';
import {tts, wake} from '../voice';
import {waitingNative} from '../waiting-native';

const VOICE_NAMES: Record<string, string> = {irina: 'Ирина', dmitri: 'Дмитрий', denis: 'Денис', ruslan: 'Руслан'};
/** The voice by its Russian name (the catalog's labels are Latin): «Ирина», the clone's own name, or the system voice's. */
export const voiceNameOf = (voice: {id: string; name: string} | undefined) => voice ? VOICE_NAMES[/ru_RU-([a-z]+)-/.exec(voice.id)?.[1] ?? ''] ?? voice.name : null;

/** The lines of the groups that live on the phone (voice, notifications, appearance, security): a native read or one small call each. */
export const PHONE_LOADERS: Record<string, () => Promise<Line | null>> = {
  async voice() {
    const [settings, voices, status] = await Promise.all([tts.settings(), tts.voices(), wake.status().catch(() => null)]);
    const id = settings.engine === 'system' ? settings.voiceId : settings.serverVoiceId ?? settings.voiceId;
    return voiceLine({voice: voiceNameOf(voices.find(voice => voice.id === id)), wake: status ? status.enabled : null});
  },
  async notifications() {
    const [push, quiet] = await Promise.all([pushNative.state().catch(() => null), waitingNative.quietHours().catch(() => null)]);
    return notificationsLine({push: push ? push.endpoint && push.server : null, quiet});
  },
  async appearance() {
    const locale = await part(() => rpc('i18n.getLocale', {}));
    return appearanceLine({theme: themePreference, locale: locale?.locale ?? null});
  },
  async security() {
    const macVisible = allowed(read('mac'));
    const [mac, locked] = await Promise.all([macVisible ? part(() => rpc('macExecutor.status', {})) : null, part(() => rpc('runtime.lockedAssistant.status', {}))]);
    return securityLine({mac, macVisible, locked: locked ? !!(locked.enabled ?? locked.active ?? locked.issued) : null});
  },
};
export const ALL_LOADERS: Record<string, () => Promise<Line | null>> = {...LOADERS, ...PHONE_LOADERS};
export {aboutLine};
