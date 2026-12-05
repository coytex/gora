/**
 * The screens of «Голос и ассистент», «Уведомления и напоминания», «Календарь телефона» and «Внешний вид» (stream settings, part 3b):
 * id, label and the steps of the driver (`main.tsx` clicks them by the labels of the real rows). Data: `phone-native.ts` (the phone)
 * and `phone-fixtures.ts` (the server); the id picks the situation.
 */
type Alt = string | string[];
export type PhoneStep = {tab: string} | {press: Alt} | {hold: Alt} | {type: [string, string]};
const press = (label: Alt): PhoneStep => ({press: label}), type = (label: string, text: string): PhoneStep => ({type: [label, text]});
const L = (id: string, label: string, steps: PhoneStep[]) => ({id, label, steps});

const V = [press('Настройки'), press('Голос и ассистент')];
const SP = [...V, press('Озвучивание и распознавание')];
const SRV = [...SP, press('Голос на сервере')];
const CL = [...V, press('Свои голоса')];
const REC = [...CL, press('Записать голос')];
const VO = [...V, press('Словарь')];
const WK = [...V, press('«Окей, Гора»')];
const NT = [press('Настройки'), press('Уведомления и напоминания')];
const CA = [...NT, press('Календарь телефона')];
const AP = [press('Настройки'), press('Внешний вид')];
const CHECKED = [...REC, press('Выбрать файл вместо записи')];

export const PHONE_SCREENS = [
  L('voice-group', 'Голос и ассистент', V), L('voice-group-offline', 'Голос и ассистент: нет связи', V), L('voice-group-viewer', 'Голос и ассистент: роль viewer', V), L('voice-group-assistant-held', 'Голос и ассистент: Gora назначена ассистентом', V),
  L('voice-speech', 'Озвучивание и распознавание', SP), L('voice-speech-nomodel', 'Озвучивание: модели нет', SP), L('voice-speech-modelerror', 'Озвучивание: модель не скачалась', SP),
  L('voice-speech-downloading', 'Озвучивание: скачиваем модель', SP), L('voice-speech-noserver', 'Озвучивание: сервер без голосов', SP), L('voice-speech-viewer', 'Озвучивание: роль viewer', SP),
  L('voice-speech-barge', 'Озвучивание: перебивать голосом', [...SP, press('Перебивать голосом')]), L('voice-speech-offline', 'Озвучивание: нет связи', SP),
  L('voice-picker', 'Голос (выбор)', [...SP, press('Голос')]), L('voice-picker-preparing', 'Голос: готовим живой голос', [...SP, press('Голос'), press('Прослушать: Анна')]),
  L('voice-server', 'Голос на сервере', SRV), L('voice-server-nokeys', 'Голос на сервере: ключей нет', SRV), L('voice-server-key', 'Голос на сервере: ключ (поле)', [...SRV, press('Groq: Не задан')]),
  L('voice-server-key-set', 'Голос на сервере: заменить ключ', [...SRV, press('Deepgram: Задан')]), L('voice-server-more', 'Голос на сервере: дополнительно', [...SRV, press('Дополнительно')]),
  L('voice-server-engine', 'Голос на сервере: выбор движка', [...SRV, press('Распознавание речи')]), L('voice-server-readonly', 'Голос на сервере: только просмотр', SRV),
  L('voice-server-error', 'Голос на сервере: ошибка', SRV), L('voice-server-offline', 'Голос на сервере: нет связи', SRV),
  L('clones', 'Свои голоса', CL), L('clones-empty', 'Свои голоса: пусто', CL), L('clones-full', 'Свои голоса: 10 из 10', CL), L('clones-error', 'Свои голоса: ошибка', CL),
  L('clones-offline', 'Свои голоса: нет связи', CL), L('clones-readonly', 'Свои голоса: только просмотр', CL), L('clones-menu', 'Свои голоса: действия', [...CL, press('Мой голос')]),
  L('clones-menu-readonly', 'Свои голоса: действия, только просмотр', [...CL, press('Мой голос')]),
  L('clone-record', 'Записать голос', REC), L('clone-checked', 'Записать голос: запись подходит', CHECKED), L('clone-noisy', 'Записать голос: много шума', CHECKED),
  L('clone-ready', 'Записать голос: название и согласие', [...CHECKED, press('Это мой голос, или у меня есть разрешение его использовать')]),
  L('clone-created', 'Записать голос: голос готов', [...CHECKED, press('Это мой голос, или у меня есть разрешение его использовать'), press('Создать голос')]),
  L('vocab', 'Словарь', VO), L('vocab-empty', 'Словарь: пусто', VO), L('vocab-missing', 'Словарь: сервер без словаря', VO), L('vocab-error', 'Словарь: ошибка', VO), L('vocab-offline', 'Словарь: нет связи', VO),
  L('vocab-readonly', 'Словарь: только просмотр', VO), L('vocab-add', 'Словарь: новое слово', [...VO, press('Добавить слово')]), L('vocab-expanded', 'Словарь: слова из досье', [...VO, press('Досье, 2')]),
  L('vocab-search', 'Словарь: поиск «куб»', [...VO, type('Поиск по словарю', 'куб')]),
  L('wake', 'Окей, Гора', WK), L('wake-off', 'Окей, Гора: выключена', WK), L('wake-paused', 'Окей, Гора: ждёт зарядку', WK), L('wake-nomodel', 'Окей, Гора: нужна модель', WK),
  L('wake-nopermission', 'Окей, Гора: нет доступа к микрофону', WK), L('wake-test', 'Окей, Гора: проверка фразы', [...WK, press('Проверить фразу')]),
  L('notify', 'Уведомления и напоминания', NT), L('notify-blocked', 'Уведомления: выключены в Android', NT), L('notify-quiet-off', 'Уведомления: тихие часы выключены', NT),
  L('notify-time', 'Уведомления: выбор времени', [...NT, press('С')]), L('notify-offline', 'Уведомления: нет связи', NT),
  L('notify-push', 'Когда Gora закрыта: работает', [...NT, press('Когда Gora закрыта')]), L('notify-push-none', 'Когда Gora закрыта: приложения нет', [...NT, press('Когда Gora закрыта')]),
  L('notify-push-pick', 'Когда Gora закрыта: выбрать приложение', [...NT, press('Когда Gora закрыта')]), L('notify-push-failed', 'Когда Gora закрыта: не работает', [...NT, press('Когда Gora закрыта')]),
  L('notify-push-wait', 'Когда Gora закрыта: подключаем', [...NT, press('Когда Gora закрыта')]),
  L('calendar', 'Календарь телефона', CA), L('calendar-off', 'Календарь телефона: выключено', CA), L('calendar-noaccess', 'Календарь телефона: нет доступа', CA), L('calendar-error', 'Календарь телефона: ошибка', CA),
  L('calendar-offline', 'Календарь телефона: нет связи', CA), L('calendar-picker', 'Календарь телефона: выбор календаря', [...CA, press('Синхронизировать напоминания с календарём')]),
  L('calendar-nogora', 'Календарь телефона: нет календаря Gora', [...CA, press('Синхронизировать напоминания с календарём')]),
  L('calendar-disable', 'Календарь телефона: выключить', [...CA, press('Синхронизировать напоминания с календарём')]),
  L('appearance', 'Внешний вид', AP), L('appearance-widgets-none', 'Внешний вид: виджетов нет', AP), L('appearance-viewer', 'Внешний вид: роль viewer', AP), L('appearance-readonly', 'Внешний вид: только просмотр', AP),
  L('appearance-offline', 'Внешний вид: нет связи', AP),
];
