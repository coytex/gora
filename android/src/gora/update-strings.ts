/**
 * Texts of the in-app updater, Russian (shown today) and English side by side: the app has no i18n layer yet, so the future English pass
 * is a lookup swap — `updateText(key, vars, 'en')`. Placeholders: {v} version, {size}, {pct}, {time}.
 */
export type UpdateLang = 'ru' | 'en';

const RU = {
  title: 'Обновления',
  available: 'Доступно обновление',
  versionSize: 'Версия {v} · {size}',
  whatsNew: 'Что нового',
  download: 'Скачать',
  downloading: 'Скачивание… {pct}%',
  cancel: 'Отменить скачивание',
  install: 'Установить',
  installing: 'Устанавливаем…',
  check: 'Проверить обновления',
  checking: 'Проверяем…',
  checkedAt: 'Проверено {time}',
  neverChecked: 'Ещё не проверялось',
  upToDate: 'Вы используете последнюю версию',
  autoDownload: 'Скачивать автоматически',
  wifiOnly: 'Только по Wi-Fi',
  channel: 'Канал обновлений',
  channelStable: 'Стабильный',
  channelBeta: 'Бета',
  later: 'Позже',
  skip: 'Пропустить эту версию',
  skipped: 'Версия {v} пропущена',
  ready: 'Готово к установке',
  permissionTitle: 'Разрешите установку из Горы',
  permissionText: 'Android спросит подтверждение один раз для каждого обновления. Установка без вашего подтверждения невозможна.',
  openSettings: 'Открыть настройки',
  updatedTo: 'Обновлено до {v}',
  version: 'Версия',
  autoFooter: 'Обновления приходят с вашего сервера Gora и проверяются на телефоне: подпись, контрольная сумма и ключ приложения. Android спросит подтверждение при установке.',
  unsupported: 'Для этого телефона обновления не публикуются',
  bannerAction: 'Подробнее',
} as const;

const EN: Record<keyof typeof RU, string> = {
  title: 'Updates',
  available: 'Update available',
  versionSize: 'Version {v} · {size}',
  whatsNew: "What's new",
  download: 'Download',
  downloading: 'Downloading… {pct}%',
  cancel: 'Cancel download',
  install: 'Install',
  installing: 'Installing…',
  check: 'Check for updates',
  checking: 'Checking…',
  checkedAt: 'Checked {time}',
  neverChecked: 'Not checked yet',
  upToDate: 'You are on the latest version',
  autoDownload: 'Download automatically',
  wifiOnly: 'Wi-Fi only',
  channel: 'Update channel',
  channelStable: 'Stable',
  channelBeta: 'Beta',
  later: 'Later',
  skip: 'Skip this version',
  skipped: 'Version {v} skipped',
  ready: 'Ready to install',
  permissionTitle: 'Allow installs from Gora',
  permissionText: 'Android asks you to confirm once for each update. Installing without your confirmation is not possible.',
  openSettings: 'Open settings',
  updatedTo: 'Updated to {v}',
  version: 'Version',
  autoFooter: 'Updates come from your Gora server and are checked on the phone: signature, checksum and the app key. Android asks you to confirm the install.',
  unsupported: 'No updates are published for this phone',
  bannerAction: 'Details',
};

export type UpdateKey = keyof typeof RU;
export const UPDATE_TEXTS: Record<UpdateLang, Record<UpdateKey, string>> = {ru: RU, en: EN};

export function updateText(key: UpdateKey, vars: Record<string, string | number> = {}, lang: UpdateLang = 'ru'): string {
  return UPDATE_TEXTS[lang][key].replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}

export const UPDATE_ERRORS_RU: Record<string, string> = {
  UPDATE_UNAVAILABLE: 'Сервер ещё не раздаёт обновления — обновите Gora на сервере',
  UPDATE_SIGNATURE_BAD: 'Подпись обновления не прошла проверку',
  UPDATE_CORRUPT: 'Файл обновления повреждён, скачайте заново',
  UPDATE_CERT_MISMATCH: 'Обновление подписано другим ключом — установка отменена',
  UPDATE_DOWNGRADE: 'Версия старее установленной',
  UPDATE_INSTALL_BLOCKED: 'Установка заблокирована системой',
  UPDATE_INSTALL_FAILED: 'Android не смог установить обновление',
  UPDATE_NO_SPACE: 'Не хватает места',
  UPDATE_MANIFEST_INVALID: 'Сервер прислал некорректное описание обновления',
  UPDATE_KEY_MISSING: 'В этой сборке нет ключа проверки обновлений',
  UPDATE_NEEDS_PERMISSION: 'Разрешите установку из Горы в настройках Android',
  UPDATE_NOTHING_TO_DOWNLOAD: 'Нет обновления для скачивания',
  UPDATE_NOTHING_TO_INSTALL: 'Обновление ещё не скачано',
  UPDATE_RANGE: 'Скачивание придётся начать заново',
  UPDATE_FAILED: 'Не удалось проверить обновления',
};

export const UPDATE_ERRORS_EN: Record<string, string> = {
  UPDATE_UNAVAILABLE: 'The server does not serve updates yet — update Gora on the server',
  UPDATE_SIGNATURE_BAD: 'The update signature did not verify',
  UPDATE_CORRUPT: 'The update file is damaged, download it again',
  UPDATE_CERT_MISMATCH: 'The update is signed by another key — install cancelled',
  UPDATE_DOWNGRADE: 'That version is older than the installed one',
  UPDATE_INSTALL_BLOCKED: 'The system blocked the install',
  UPDATE_INSTALL_FAILED: 'Android could not install the update',
  UPDATE_NO_SPACE: 'Not enough storage',
  UPDATE_MANIFEST_INVALID: 'The server sent an invalid update description',
  UPDATE_KEY_MISSING: 'This build has no update verification key',
  UPDATE_NEEDS_PERMISSION: 'Allow installs from Gora in Android settings',
  UPDATE_NOTHING_TO_DOWNLOAD: 'No update to download',
  UPDATE_NOTHING_TO_INSTALL: 'The update is not downloaded yet',
  UPDATE_RANGE: 'The download has to start over',
  UPDATE_FAILED: 'Could not check for updates',
};

export function updateErrorText(code: string, lang: UpdateLang = 'ru'): string | undefined {
  return (lang === 'en' ? UPDATE_ERRORS_EN : UPDATE_ERRORS_RU)[code];
}
