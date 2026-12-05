/** «Сменить модель» on an error card: the chat's composer opens its model menu. */
export const OPEN_MODEL_MENU_EVENT = "gora:open-model-menu"
export interface OpenModelMenuDetail {
  subChatId: string
}
