/** The pill on the «Настройки» card of Сервисы: the link to the server as it is now (the app's version lives in Настройки only). */
export function connectionPill(offline: boolean): {label: string; tone: 'success' | 'warning'} {
  return offline ? {label: 'Нет связи', tone: 'warning'} : {label: 'Подключено', tone: 'success'};
}
