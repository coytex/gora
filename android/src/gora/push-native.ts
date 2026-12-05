import {NativeModules} from 'react-native';

/**
 * 2.0.0-beta.42: notifications while Gora is closed, over UnifiedPush (no Google services). A distributor app (ntfy and the like)
 * holds the connection; the server sends it a content-free wake-up and the phone raises the notifications itself (native/push/*).
 * JS only shows the state and lets the owner pick a distributor.
 */
export type PushState = {installed: number; distributor: string | null; endpoint: boolean; server: boolean; failure: string | null};
export const NO_PUSH: PushState = {installed: 0, distributor: null, endpoint: false, server: false, failure: null};

export type PushRow = {value: string; note: string; canChoose: boolean; canDisable: boolean; working: boolean};

const FAILURES: Record<string, string> = {
  'connector:NETWORK': 'Приложение-распределитель не вышло на связь. Проверьте интернет и откройте его.',
  'connector:ACTION_REQUIRED': 'Приложению-распределителю нужно ваше действие: откройте его и разрешите уведомления.',
  'connector:VAPID_REQUIRED': 'Это приложение-распределитель не подходит. Выберите другое.',
  'server:private': 'Сервер не принял этот адрес: он ведёт во внутреннюю сеть.',
  'server:scheme': 'Сервер не принял этот адрес: нужен защищённый (https) адрес.',
};
export const failureText = (code: string) => FAILURES[code] ?? (code.startsWith('server:') ? 'Сервер не принял адрес для уведомлений.' : 'Не получилось подключить уведомления. Откройте приложение-распределитель.');

/** The row «Уведомления, когда Gora закрыта»: what to say for each state. */
export function pushRow(state: PushState): PushRow {
  if (!state.distributor) {
    return state.installed === 0
      ? {value: 'Не настроено', note: 'Нужно приложение-распределитель, например ntfy (ntfy.sh или F-Droid). Установите его и выберите здесь.', canChoose: true, canDisable: false, working: false}
      : {value: 'Не выбрано', note: `Найдено приложений: ${state.installed}. Выберите одно, и уведомления будут приходить, даже когда Gora закрыта.`, canChoose: true, canDisable: false, working: false};
  }
  if (state.failure) return {value: 'Не работает', note: failureText(state.failure), canChoose: true, canDisable: true, working: false};
  if (!state.endpoint) return {value: `Подключаем: ${state.distributor}`, note: 'Ждём адрес от приложения-распределителя.', canChoose: true, canDisable: true, working: false};
  if (!state.server) return {value: `Работает через ${state.distributor}`, note: 'Адрес дойдёт до сервера при следующем подключении Gora.', canChoose: true, canDisable: true, working: true};
  return {value: `Работает через ${state.distributor}`, note: 'Когда Gora закрыта или заблокирована, придёт короткое уведомление «В Gora вас ждёт решение». Подробности и кнопки — после разблокировки.', canChoose: true, canDisable: true, working: true};
}

type Raw = {pushState(): Promise<string>; pushChoose(): Promise<boolean>; pushDisable(): Promise<string>};
const raw = () => NativeModules.GoraNative as (Partial<Raw> & object) | undefined;
const parse = (value: string | null | undefined): PushState => {
  try {
    const v = JSON.parse(value ?? '') as Partial<PushState>;
    return {installed: typeof v.installed === 'number' ? v.installed : 0, distributor: typeof v.distributor === 'string' ? v.distributor : null, endpoint: v.endpoint === true, server: v.server === true, failure: typeof v.failure === 'string' ? v.failure : null};
  } catch { return NO_PUSH; }
};

export const pushNative = {
  state: async (): Promise<PushState> => parse(await raw()?.pushState?.().catch(() => null)),
  /** Opens the chooser of installed distributors; resolves whether one was picked. */
  choose: async (): Promise<boolean> => (await raw()?.pushChoose?.().catch(() => false)) === true,
  disable: async (): Promise<PushState> => parse(await raw()?.pushDisable?.().catch(() => null)),
};
