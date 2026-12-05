import {insertLineAfter, parseLines, serializeLines} from '../blocks';

describe('C-12 photo insert keeps what was typed while the photo uploaded', () => {
  const photo = '![](gora-asset://abc)';
  it('puts the picture after the anchor line of the CURRENT lines', () => {
    const lines = parseLines('Название\nпервая\nвторая');
    const anchor = lines[1].id;
    // while the picker was open the user kept typing into the same line and added another one
    const typed = lines.map(line => line.id === anchor ? {...line, text: 'первая, дописано'} : line).concat([{id: 999, text: 'новая строка', eol: ''}]);
    typed[2] = {...typed[2], eol: '\n'};
    const out = serializeLines(insertLineAfter(typed, anchor, photo, '\n', 1000));
    expect(out).toBe('Название\nпервая, дописано\n![](gora-asset://abc)\nвторая\nновая строка');
  });
  it('appends at the end when the anchor line is gone or there was none', () => {
    const lines = parseLines('A\nB');
    expect(serializeLines(insertLineAfter(lines, 12345, photo, '\n', 5))).toBe('A\nB\n![](gora-asset://abc)');
    expect(serializeLines(insertLineAfter(lines, null, photo, '\n', 6))).toBe('A\nB\n![](gora-asset://abc)');
  });
  it('keeps the line endings of a CRLF page', () => {
    const lines = parseLines('A\r\nB\r\n');
    expect(serializeLines(insertLineAfter(lines, lines[0].id, photo, '\r\n', 7))).toBe('A\r\n![](gora-asset://abc)\r\nB\r\n');
  });
});
