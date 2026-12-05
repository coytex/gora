import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {Text} from 'react-native';
jest.mock('../../native', () => ({call: jest.fn(), bridge: {}, errorText: String, errorCode: () => '', rpcPath: (n: string) => n}));
jest.mock('react-native/src/private/animated/NativeAnimatedHelper', () => {
  const actual = jest.requireActual('react-native/src/private/animated/NativeAnimatedHelper');
  return {...actual, __esModule: true, default: {...actual.default, shouldUseNativeDriver: () => false}, shouldUseNativeDriver: () => false};
});
import {EditorToolbar, LiveMarkdown, plainSpecial} from '../LiveMarkdown';
import {toggleWrap, insertLink} from '../../screens/spaces/model';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: renderer.ReactTestRenderer[] = [];
afterEach(() => {act(() => {while (mounted.length) mounted.pop()!.unmount();});});
const mount = (element: React.ReactElement) => {let tree!: renderer.ReactTestRenderer; act(() => {tree = renderer.create(element); mounted.push(tree);}); return tree;};
const texts = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => (node.type as unknown) === 'Text').map(node => [node.props.children].flat().join(''));
const boxes = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => node.props.accessibilityRole === 'checkbox' && typeof node.props.onPress === 'function');
const labels = (tree: renderer.ReactTestRenderer) => tree.root.findAll(node => node.props.accessibilityRole === 'button' && typeof node.props.onPress === 'function').map(node => node.props.accessibilityLabel as string);

describe('the one live markdown editor (D35 + D36)', () => {
  it('draws lines as what they are and calls onChange only for an edit, never on mount', () => {
    const onChange = jest.fn();
    const tree = mount(<LiveMarkdown value={'Название\n- [ ] купить хлеб\n- [x] позвонить\n\nпросто текст'} onChange={onChange} editable/>);
    const shown = texts(tree).join('|');
    for (const word of ['Название', 'купить хлеб', 'позвонить', 'просто текст']) expect(shown).toContain(word);
    expect(shown).not.toContain('- [ ]');
    expect(boxes(tree)).toHaveLength(2);
    expect(onChange).not.toHaveBeenCalled();
  });
  it('a tap on a round checkbox ticks the line and touches no other byte (CRLF and `*` bullets stay)', () => {
    const onChange = jest.fn();
    const doc = 'Заметка\r\n- [ ] первое\r\n* пункт со звёздочкой\r\n- [x] готово';
    const tree = mount(<LiveMarkdown value={doc} onChange={onChange} editable/>);
    act(() => boxes(tree)[0].props.onPress());
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('Заметка\r\n- [x] первое\r\n* пункт со звёздочкой\r\n- [x] готово');
  });
  it('does not tick anything when the note is read-only', () => {
    const onChange = jest.fn();
    const tree = mount(<LiveMarkdown value={'T\n- [ ] a'} onChange={onChange} editable={false}/>);
    act(() => boxes(tree)[0].props.onPress());
    expect(onChange).not.toHaveBeenCalled();
  });
  it('replaces the lines when the page hands over another text (their version taken, a template, a draft)', () => {
    const onChange = jest.fn();
    const tree = mount(<LiveMarkdown value="Первый" onChange={onChange} editable/>);
    expect(texts(tree).join('|')).toContain('Первый');
    act(() => tree.update(<LiveMarkdown value={'Встреча\n## Кто был'} onChange={onChange} editable/>));
    const shown = texts(tree).join('|');
    expect(shown).toContain('Встреча'); expect(shown).toContain('Кто был'); expect(shown).not.toContain('Первый');
    expect(onChange).not.toHaveBeenCalled();
  });
  it('shows the title placeholder on an empty note and the rows around the lines (header, under the title, footer)', () => {
    const tree = mount(<LiveMarkdown value="" onChange={jest.fn()} editable header={<Text>ШАПКА</Text>} afterTitle={<Text>ШАБЛОНЫ</Text>} footer={<Text>ВЛОЖЕНИЯ</Text>}/>);
    const shown = texts(tree);
    expect(shown).toEqual(expect.arrayContaining(['Заголовок', 'ШАПКА', 'ШАБЛОНЫ', 'ВЛОЖЕНИЯ']));
  });
  it('without a title line (a .md file) the first line is a body line and shows its own placeholder', () => {
    const tree = mount(<LiveMarkdown value="" titleLine={false} placeholders={{body: 'Пишите…'}} onChange={jest.fn()} editable/>);
    expect(texts(tree)).toContain('Пишите…');
    expect(texts(tree)).not.toContain('Заголовок');
  });
  it('lets the page draw an image line (gora-asset for a note, a file path for a .md)', () => {
    const renderImage = jest.fn((line: string) => /^!\[/.test(line) ? <Text>КАРТИНКА</Text> : null);
    const tree = mount(<LiveMarkdown value={'T\n![фото](gora-asset://abc123)\nтекст'} onChange={jest.fn()} editable renderImage={renderImage}/>);
    expect(texts(tree)).toContain('КАРТИНКА');
    const md = mount(<LiveMarkdown value={'![](a%20b.png)\nтекст'} titleLine={false} onChange={jest.fn()} editable renderImage={renderImage}/>);
    expect(texts(md)).toContain('КАРТИНКА');
  });
  it('draws tables, rules and comments of a body line without eating their text', () => {
    const tree = mount(<LiveMarkdown value={'T\n| Слой | Хранилище |\n|---|---|\n| Телефон | кэш |\n---\n<!-- заметка -->'} onChange={jest.fn()} editable/>);
    const shown = texts(tree);
    expect(shown).toEqual(expect.arrayContaining(['Слой', 'Хранилище', 'Телефон', 'кэш', '<!-- заметка -->']));
    expect(plainSpecial('обычная строка')).toBeNull();
    expect(plainSpecial('---')).not.toBeNull();
  });
  it('has no toolbar until the keyboard is up and a line is being edited', () => {
    const tree = mount(<LiveMarkdown value={'T\nтекст'} onChange={jest.fn()} editable/>);
    expect(labels(tree)).not.toContain('Жирный');
  });
});

describe('the one toolbar', () => {
  it('has headings, list, checklist, bold, italic, strike, photo, link, undo, redo — and no «Готово»', () => {
    const noop = jest.fn();
    const tree = mount(<EditorToolbar onHeading={noop} onList={noop} onCheck={noop} onBold={noop} onItalic={noop} onStrike={noop} onPhoto={noop} onLink={noop} onUndo={noop} onRedo={noop}/>);
    expect(labels(tree)).toEqual(['Заголовок', 'Список', 'Чек-лист', 'Жирный', 'Курсив', 'Зачёркнутый', 'Фото', 'Ссылка', 'Отменить', 'Повторить']);
  });
  it('hides «Фото» when the page cannot store a photo, and greys the text tools on the title line', () => {
    const noop = jest.fn();
    const tree = mount(<EditorToolbar disabled onHeading={noop} onList={noop} onCheck={noop} onBold={noop} onItalic={noop} onStrike={noop} onLink={noop} onUndo={noop} onRedo={noop}/>);
    expect(labels(tree)).not.toContain('Фото');
    const bold = tree.root.findAll(node => node.props.accessibilityLabel === 'Жирный' && node.props.accessibilityState)[0];
    expect(bold.props.accessibilityState).toEqual({disabled: true});
  });
});

describe('the edits of the toolbar', () => {
  it('wraps and unwraps bold, italic and strike, and inserts a link at the caret', () => {
    expect(toggleWrap('a word b', {start: 2, end: 6}, '*')).toEqual({text: 'a *word* b', selection: {start: 3, end: 7}});
    expect(toggleWrap('a ~~word~~ b', {start: 4, end: 8}, '~~')).toEqual({text: 'a word b', selection: {start: 2, end: 6}});
    expect(toggleWrap('ab', {start: 1, end: 1}, '~~')).toEqual({text: 'a~~~~b', selection: {start: 3, end: 3}});
    expect(insertLink('см. ', {start: 4, end: 4}, 'сайт', 'https://a.b')).toEqual({text: 'см. [сайт](https://a.b)', selection: {start: 23, end: 23}});
    expect(insertLink('', {start: 0, end: 0}, '', 'https://a.b').text).toBe('[https://a.b](https://a.b)');
  });
});
