import {connectionPill} from '../connection';
import {crumbsText, rootTitle} from '../files';
import {rootBackTarget} from '../../tabs';

describe('files picker names', () => {
  it('server folder names get Russian titles, crumbs never show workspaces/library', () => {
    expect(rootTitle({id: 'workspaces', label: 'workspaces'})).toBe('Проекты');
    expect(rootTitle({id: 'library', label: 'library'})).toBe('Библиотека');
    expect(rootTitle({id: 'library', label: 'Моя библиотека'})).toBe('Моя библиотека');
    expect(crumbsText('workspaces/gora/Входящие', [{id: 'workspaces', label: 'workspaces'}])).toBe('Проекты › gora › Входящие');
    expect(crumbsText('', [])).toBe('');
  });
});

describe('system Back on a tab', () => {
  it('goes to Главная from other tabs, not on Главная and not over a pushed screen', () => {
    expect(rootBackTarget('chats', false)).toBe('home');
    expect(rootBackTarget('more', false)).toBe('home');
    expect(rootBackTarget('home', false)).toBeNull();
    expect(rootBackTarget('more', true)).toBeNull();
  });
});

describe('breadcrumbs never show a raw id', () => {
  it('unknown roots: the label when it is a name, otherwise the id made readable', () => {
    expect(rootTitle({id: 'shared'})).toBe('Shared');
    expect(rootTitle({id: 'shared', label: 'shared'})).toBe('Shared');
    expect(rootTitle({id: 'my-files', label: ''})).toBe('My files');
    expect(rootTitle({id: 'x1', label: 'Общая'})).toBe('Общая');
    expect(rootTitle({id: 'workspaces', label: 'Workspaces'})).toBe('Проекты');
    expect(rootTitle({id: 'a', label: 'WORKSPACES'})).toBe('Проекты');
  });
  it('inherited object keys are not names', () => {
    expect(rootTitle({id: 'constructor'})).toBe('Constructor');
    expect(rootTitle({id: 'r', label: 'toString'})).toBe('toString');
  });
  it('crumbsText with an empty roots list and with an unknown first folder', () => {
    expect(crumbsText('workspaces/gora/Входящие', [])).toBe('Проекты › gora › Входящие');
    expect(crumbsText('shared/Фото', [])).toBe('Shared › Фото');
    expect(crumbsText('shared/Фото', [{id: 'shared', label: 'Общее'}])).toBe('Общее › Фото');
    expect(crumbsText('', [])).toBe('');
  });
});

describe('connection pill', () => {
  it('says whether the server answers', () => {
    expect(connectionPill(false)).toEqual({label: 'Подключено', tone: 'success'});
    expect(connectionPill(true)).toEqual({label: 'Нет связи', tone: 'warning'});
  });
});
