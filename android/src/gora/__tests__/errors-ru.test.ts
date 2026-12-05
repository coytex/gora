import {errorText} from '../../native';

describe('errorText: reading a live answer never shows a raw protocol code', () => {
  it.each(['DUPLICATE_PART', 'PART_REPLAY_REQUIRED', 'EVENT_AFTER_FINISH', 'EVENT_BEFORE_SNAPSHOT', 'MISSING_DELTA', 'INVALID_toolCallId', 'MESSAGE_PARTS', 'EXPECTED_OBJECT', 'SEQUENCE_ZERO', 'RUN_STATUS', 'WS_RESULT_UNSUPPORTED', 'MISSING_role'])('%s', code => {
    const text = errorText(code);
    expect(text).not.toContain(code);
    expect(text).not.toMatch(/Не удалось выполнить/);
    expect(text).toMatch(/[А-Яа-я]/);
  });
  it('journal and missing-run codes have their own words', () => {
    expect(errorText('RUN_NOT_FOUND')).toMatch(/не помнит/);
    expect(errorText('JOURNAL_SCOPE')).toMatch(/другой беседе/);
  });
  it('an unrelated unknown code keeps the general text with its code', () => {
    expect(errorText('SOMETHING_ELSE')).toBe('Не удалось выполнить (SOMETHING_ELSE). Обновите данные и попробуйте снова.');
  });
});
