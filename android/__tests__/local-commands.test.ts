import {nameVariants, parseLocal} from '../src/assistant/local-commands';

describe('lock-screen local commands', () => {
  it('calls a contact by relation in the dative', () => {
    const command = parseLocal('Позвони маме');
    expect(command).toEqual({kind: 'call', queries: ['маме', 'мама', 'мамя'], spoken: 'маме'});
    expect(nameVariants('артему')).toContain('артем');
  });
  it('calls a plain number', () => expect(parseLocal('набери 8 999 000 11 22')).toEqual({kind: 'action', input: {action: 'phone.call', number: '89990001122'}}));
  it('sets and deletes alarms', () => {
    expect(parseLocal('Поставь будильник на 7:30')).toEqual({kind: 'action', input: {action: 'alarms.set', hour: 7, minute: 30}});
    expect(parseLocal('поставь будильник на семь тридцать')).toEqual({kind: 'action', input: {action: 'alarms.set', hour: 7, minute: 30}});
    expect(parseLocal('удали будильник на 8:00')).toEqual({kind: 'action', input: {action: 'alarms.delete', hour: 8, minute: 0}});
    expect(parseLocal('будильник на 9 вечера поставь')).toEqual({kind: 'action', input: {action: 'alarms.set', hour: 21, minute: 0}});
    expect(parseLocal('разбуди меня в 6')).toEqual({kind: 'action', input: {action: 'alarms.set', hour: 6, minute: 0}});
  });
  it('timers, flashlight, dnd, media, volume, navigation', () => {
    expect(parseLocal('таймер на 5 минут')).toEqual({kind: 'action', input: {action: 'timers.set', seconds: 300}});
    expect(parseLocal('поставь таймер на полчаса')).toEqual({kind: 'action', input: {action: 'timers.set', seconds: 1800}});
    expect(parseLocal('включи фонарик')).toEqual({kind: 'action', input: {action: 'flashlight', on: true}});
    expect(parseLocal('выключи фонарик')).toEqual({kind: 'action', input: {action: 'flashlight', on: false}});
    expect(parseLocal('включи не беспокоить')).toEqual({kind: 'action', input: {action: 'dnd', on: true}});
    expect(parseLocal('пауза')).toEqual({kind: 'action', input: {action: 'media.control', command: 'pause'}});
    expect(parseLocal('громкость 30%')).toEqual({kind: 'action', input: {action: 'volume.set', level: 30}});
    expect(parseLocal('построй маршрут до работы')).toEqual({kind: 'action', input: {action: 'navigation.start', destination: 'работы'}});
  });
  it('answers time locally and leaves everything else to the server', () => {
    expect(parseLocal('который час', new Date(2026, 9, 24, 7, 5))?.kind).toBe('say');
    expect(parseLocal('прочитай последнее смс')).toBeNull();
    expect(parseLocal('добавь на утро принять креатин')).toBeNull();
    expect(parseLocal('какая погода')).toBeNull();
  });
});
