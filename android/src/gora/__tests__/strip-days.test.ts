import {stripDays} from '../growth';

/** Server month for today 2026-10-25 with one log on 2026-10-24: index 33 of 35 is done. */
const month = Array.from({length: 35}, (_, index) => index === 33);

describe('habit strip days (beta.20)', () => {
  const original = process.env.TZ;
  afterAll(() => {process.env.TZ = original;});
  for (const zone of ['Europe/Moscow', 'America/New_York', 'UTC']) {
    it(`marks yesterday done for a 2026-10-24 log seen on 2026-10-25 in ${zone}`, () => {
      process.env.TZ = zone;
      for (const hour of [0, 1, 12, 23]) {
        const cells = stripDays(month, new Date(2026, 9, 25, hour, 30));
        expect(cells).toHaveLength(35);
        expect(cells[34]).toMatchObject({ymd: '2026-10-25', today: true, done: false});
        expect(cells[33]).toMatchObject({ymd: '2026-10-24', done: true});
        expect(cells.filter(cell => cell.done).map(cell => cell.ymd)).toEqual(['2026-10-24']);
        expect(cells[0].ymd).toBe('2026-09-21');
      }
    });
  }
  it('pads a short history on the left so today stays last', () => {
    const cells = stripDays([true, false], new Date(2026, 9, 25, 9));
    expect(cells[33]).toMatchObject({ymd: '2026-10-24', done: true});
    expect(cells[34].done).toBe(false);
  });
});
