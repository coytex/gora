import {aiLabel, aiText, type AiKey, type AiLabel, type AiParams} from './crm/ai-i18n';

/** The app is Russian for now; switching the language later means changing only this constant. */
export const APP_LOCALE = 'ru' as const;
export const t = (key: AiKey, params?: AiParams) => aiText(APP_LOCALE, key, params);
export const label = (value: AiLabel | string | null | undefined) => aiLabel(APP_LOCALE, value);
