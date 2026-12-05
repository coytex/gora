import {backspaceAtStart, blockOf, editBody, parseLines, serializeLines, setMarker, spansOf, toggleTask} from '../blocks';

const texts = (lines: {text: string}[]) => lines.map(line => line.text);

describe('live editor blocks', () => {
  it('round-trips any markdown byte for byte, CRLF and odd markers included', () => {
    for (const doc of ['T\nтекст\n- [x] milk\n- [ ] bread\n## Reminders\nCall **before Friday**', 'a\r\nb\r\n', '* star\n+ plus\n1) one\n> quote\n\n', '', 'one line', '| a | b |\n|---|---|\n```\ncode\n```']) {
      expect(serializeLines(parseLines(doc))).toBe(doc);
    }
  });

  it('separates the marker from the edited text', () => {
    expect(blockOf('- [x] milk')).toMatchObject({kind: 'done', prefix: '- [x] ', body: 'milk'});
    expect(blockOf('  - [ ] sub')).toMatchObject({kind: 'task', prefix: '  - [ ] ', body: 'sub', indent: 2});
    expect(blockOf('## Reminders')).toMatchObject({kind: 'h2', prefix: '## ', body: 'Reminders'});
    expect(blockOf('* item')).toMatchObject({kind: 'bullet', prefix: '* ', body: 'item'});
    expect(blockOf('3) third')).toMatchObject({kind: 'ordered', number: '3)', body: 'third'});
    expect(blockOf('> said')).toMatchObject({kind: 'quote', body: 'said'});
    expect(blockOf('![x](gora-asset://a1)').kind).toBe('image');
    expect(blockOf('#hashtag')).toMatchObject({kind: 'plain', body: '#hashtag'});
  });

  it('keeps the marker when the text changes, and touches no other line', () => {
    const lines = parseLines('T\n* item\nrest');
    const op = editBody(lines, lines[1].id, 'item two', '\n');
    expect(serializeLines(op.lines)).toBe('T\n* item two\nrest');
  });

  it('Enter continues lists, unticks the new item and numbers on', () => {
    let lines = parseLines('T\n- [x] milk');
    let op = editBody(lines, lines[1].id, 'milk\n', '\n');
    expect(texts(op.lines)).toEqual(['T', '- [x] milk', '- [ ] ']);
    expect(op.cursor).toBe(0);
    lines = parseLines('1. one');
    op = editBody(lines, lines[0].id, 'one\n', '\n');
    expect(texts(op.lines)).toEqual(['1. one', '2. ']);
    lines = parseLines('plain');
    op = editBody(lines, lines[0].id, 'pl\nain', '\n');
    expect(texts(op.lines)).toEqual(['pl', 'ain']);
  });

  it('Enter on an empty item ends the list', () => {
    const lines = parseLines('- a\n- ');
    const op = editBody(lines, lines[1].id, '\n', '\n');
    expect(serializeLines(op.lines)).toBe('- a\n');
  });

  it('Backspace at the start drops the marker first, then joins lines', () => {
    let lines = parseLines('T\n- [ ] milk');
    let op = backspaceAtStart(lines, lines[1].id)!;
    expect(texts(op.lines)).toEqual(['T', 'milk']);
    op = backspaceAtStart(op.lines, op.lines[1].id)!;
    expect(texts(op.lines)).toEqual(['Tmilk']);
    expect(op.cursor).toBe(1);
    lines = parseLines('a');
    expect(backspaceAtStart(lines, lines[0].id)).toBeNull();
  });

  it('toggles checkboxes and sets markers from the toolbar', () => {
    const lines = parseLines('- [ ] a\n- [X] b\nc');
    expect(texts(toggleTask(lines, lines[0].id))).toEqual(['- [x] a', '- [X] b', 'c']);
    expect(texts(toggleTask(lines, lines[1].id))[1]).toBe('- [ ] b');
    expect(texts(setMarker(lines, lines[2].id, 'heading'))[2]).toBe('## c');
    expect(texts(setMarker(setMarker(lines, lines[2].id, 'heading'), lines[2].id, 'heading'))[2]).toBe('c');
    expect(texts(setMarker(lines, lines[0].id, 'task'))[0]).toBe('a');
    expect(texts(setMarker(lines, lines[2].id, 'task'))[2]).toBe('- [ ] c');
    expect(texts(setMarker(lines, lines[0].id, 'bullet'))[0]).toBe('- a');
  });

  it('draws inline marks without their markers', () => {
    expect(spansOf('Call **before Friday** and *soon*')).toEqual([{text: 'Call '}, {text: 'before Friday', bold: true}, {text: ' and '}, {text: 'soon', italic: true}]);
    expect(spansOf('see [site](https://x.y) `code` ~~old~~')).toEqual([{text: 'see '}, {text: 'site', link: 'https://x.y'}, {text: ' '}, {text: 'code', code: true}, {text: ' '}, {text: 'old', strike: true}]);
  });
});
