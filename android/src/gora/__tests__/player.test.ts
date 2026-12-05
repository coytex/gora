import {clock, compactPlayer, coverColors, guessTags, isAudio, isVideo, miniLine, nextRate, nextRepeat, queueFromFiles, queueTitle, scrubTimes, speedLabel} from '../player';

describe('player helpers', () => {
  it('recognises audio and video by mime or extension', () => {
    expect(isAudio('beat.flac')).toBe(true);
    expect(isAudio('voice.opus')).toBe(true);
    expect(isAudio('x.bin', 'audio/mpeg')).toBe(true);
    expect(isAudio('clip.mp4')).toBe(false);
    expect(isVideo('clip.MOV')).toBe(true);
    expect(isVideo('a.bin', 'video/webm')).toBe(true);
  });

  it('guesses title and artist from file names', () => {
    expect(guessTags('Big Skeelz - Что такое Днепр.mp3')).toEqual({artist: 'Big Skeelz', title: 'Что такое Днепр'});
    expect(guessTags('VLAD_Vache_Amaryan_-_Krest_na_shee_vera_v_serdce_67290203.mp3')).toEqual({artist: 'VLAD Vache Amaryan', title: 'Krest na shee vera v serdce'});
    expect(guessTags('draft 3.wav')).toEqual({title: 'draft 3', artist: null});
  });

  it('formats time, cycles rate and repeat', () => {
    expect(clock(187_000)).toBe('3:07');
    expect(clock(3_723_000)).toBe('1:02:03');
    expect(clock(-1)).toBe('0:00');
    expect(nextRate(1)).toBe(1.25);
    expect(nextRate(2)).toBe(0.75);
    expect(nextRepeat('off')).toBe('all');
    expect(nextRepeat('all')).toBe('one');
    expect(nextRepeat('one')).toBe('off');
  });

  it('builds a queue from a folder: audio only, in order', () => {
    const queue = queueFromFiles([
      {name: 'Demo', path: 'library/Demo', kind: 'dir'},
      {name: 'A - One.mp3', path: 'library/A - One.mp3', kind: 'file', mime: 'audio/mpeg'},
      {name: 'cover.jpg', path: 'library/cover.jpg', kind: 'file', mime: 'image/jpeg'},
      {name: 'two.m4a', path: 'library/two.m4a', kind: 'file'},
    ]);
    expect(queue.map(item => [item.id, item.title, item.artist])).toEqual([['file:library/A - One.mp3', 'One', 'A'], ['file:library/two.m4a', 'two', null]]);
  });

  it('gives a stable generated cover', () => {
    expect(coverColors('Днепр')).toEqual(coverColors('Днепр'));
    expect(coverColors('a')).not.toEqual(coverColors('b'));
  });

  it('D47 texts: one speed chip, the mini line, «3 из 12», the times with a minus and «--:--»', () => {
    expect(speedLabel(1.25)).toBe('×1,25');
    expect(speedLabel(1)).toBe('×1');
    expect(miniLine({error: 'Нет связи', artist: 'A', buffering: false, position: 0, duration: 0})).toEqual({text: 'Нет связи', error: true});
    expect(miniLine({artist: null, buffering: true, position: 0, duration: 0})).toEqual({text: 'Загрузка…', error: false});
    expect(miniLine({artist: 'Big Skeelz', buffering: false, position: 0, duration: 0})).toEqual({text: 'Big Skeelz', error: false});
    expect(miniLine({artist: null, buffering: false, position: 83000, duration: 296000})).toEqual({text: '1:23 / 4:56', error: false});
    expect(queueTitle({count: 12, index: 2})).toBe('3 из 12');
    expect(queueTitle({count: 1, index: 0})).toBe('Сейчас играет');
    expect(scrubTimes(83000, 296000)).toEqual({left: '1:23', right: '−3:33'});
    expect(scrubTimes(5000, 0)).toEqual({left: '0:05', right: '--:--'});
  });

  it('D47: the transport buttons shrink to 44 dp at 320 dp or a large font', () => {
    expect(compactPlayer(320, 1)).toBe(true);
    expect(compactPlayer(360, 1.5)).toBe(true);
    expect(compactPlayer(411, 1)).toBe(false);
  });
});
