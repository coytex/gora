/**
 * D39 «Шаблоны»: six short starting points shown as chips under the title of an empty new note (the desktop keeps its own list in
 * document-templates.ts, the server has none, so the phone carries these). A tap fills title and body and the chips go away; after the
 * first typed letter they are not offered. No template is about one business or one person: they are plain note shapes.
 */
export type NoteTemplate = {id: string; label: string; title: string; body: string};
export const NOTE_TEMPLATES: readonly NoteTemplate[] = [
  {id: 'meeting', label: 'Встреча', title: 'Встреча', body: '## Кто был\n- \n\n## Что решили\n- \n\n## Что делаем дальше\n- [ ] '},
  {id: 'diary', label: 'Дневник', title: 'Дневник', body: '## Как прошёл день\n\n## Что получилось\n- \n\n## Что запомнить\n- '},
  {id: 'week', label: 'План недели', title: 'План недели', body: '## Главное\n- [ ] \n\n## По дням\n- Пн: \n- Вт: \n- Ср: \n- Чт: \n- Пт: \n\n## На выходных\n- '},
  {id: 'todo', label: 'Список дел', title: 'Список дел', body: '- [ ] \n- [ ] \n- [ ] '},
  {id: 'idea', label: 'Идея', title: 'Идея', body: '## В чём идея\n\n## Зачем\n\n## Первый шаг\n- [ ] '},
  {id: 'shopping', label: 'Покупки', title: 'Покупки', body: '- [ ] \n- [ ] \n- [ ] '},
];
/** The whole document (first line = title) a template makes. */
export const templateDoc = (template: NoteTemplate): string => `${template.title}\n${template.body}`;
/** Chips are for a note that has not been written in: no title and no body. */
export const showTemplates = (doc: string, hasId: boolean): boolean => !hasId && doc.trim().length === 0;
