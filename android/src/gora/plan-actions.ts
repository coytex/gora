import {bridge, call} from '../native';
import {t} from '../ai-text';

/**
 * «Собрать по плану» and «Изменить» of B19 take the same road as the plan card in the chat: an approved plan switches the sub-chat to the
 * agent mode, then one message goes into that chat ('Одобряю план. Приступай.'); a change is a message that stays in the plan mode.
 * The chat is opened first (the native layer sends into the chat it has open), then the text is the draft and goes out.
 */
export async function approvePlan(chatId: string, subChatId: string): Promise<void> {
  await call('chats.updateSubChatMode', {id: subChatId, mode: 'agent'}, true);
  await sendIntoChat(chatId, subChatId, t('tool.plan.approveText'));
}
export async function changePlan(chatId: string, subChatId: string, note: string): Promise<void> {
  await sendIntoChat(chatId, subChatId, t('tool.plan.changeText', {note: note.trim()}));
}
async function sendIntoChat(chatId: string, subChatId: string, text: string): Promise<void> {
  await bridge.openChat(chatId, subChatId);
  await bridge.editDraft(text);
  await bridge.send();
}
