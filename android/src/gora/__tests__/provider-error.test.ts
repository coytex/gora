import {classifyProviderError} from '../provider-error';
import {endedNote, explainFailure, providerFailureOf} from '../chat-status';

const CREDIT = '[Outrun code: 402] Insufficient credits: the minimum for this request is $0.04, currently available $0.02. Add credits at the provider.';

describe('provider errors', () => {
  it('classify like the desktop', () => {
    expect(classifyProviderError(CREDIT)).toEqual({kind: 'credit', provider: 'Outrun', needed: '$0.04', available: '$0.02'});
    expect(classifyProviderError('HTTP 401: Invalid API key').kind).toBe('auth');
    expect(classifyProviderError('HTTP 429 Too Many Requests').kind).toBe('rate');
    expect(classifyProviderError('HTTP 503 Service Unavailable').kind).toBe('server');
    expect(classifyProviderError('Error: model "x" does not exist').kind).toBe('model');
    expect(classifyProviderError('something odd').kind).toBe('other');
  });
  it('out of credit: the provider and both amounts, the raw text behind «Подробнее», change model', () => {
    const found = providerFailureOf(CREDIT)!;
    expect(found.failure.reason).toBe('У провайдера Outrun закончился баланс: нужно $0.04, доступно $0.02. Пополните баланс или выберите другую модель.');
    expect(found.failure.canChangeModel).toBe(true);
    expect(found.details).toBe(CREDIT);
    expect(found.failure.reason).not.toMatch(/Insufficient|credits/);
  });
  it('credit without amounts or provider still reads well', () => {
    expect(providerFailureOf('Error: insufficient_quota')!.failure.reason).toBe('У провайдера закончился баланс. Пополните баланс или выберите другую модель.');
  });
  it('a bad key opens «Провайдеры»; a rate limit says «Повторить позже»', () => {
    const auth = providerFailureOf('HTTP 401: Invalid API key provided.')!.failure;
    expect(auth.openProviders).toBe(true);
    expect(auth.reason).toMatch(/ключ API/);
    const rate = providerFailureOf('HTTP 429 Too Many Requests: rate limit reached')!.failure;
    expect(rate.retryLabel).toBe('Повторить позже');
    expect(rate.openProviders).toBeUndefined();
    expect(providerFailureOf('HTTP 503 Service Unavailable')!.failure.reason).toMatch(/Сервер провайдера не отвечает/);
    expect(providerFailureOf('Error: model "gpt-9" does not exist')!.failure.reason).toMatch(/не нашёл выбранную модель/);
  });
  it('is never read into a bare code of the phone, an ordinary answer or a long text', () => {
    expect(providerFailureOf('UNAUTHORIZED')).toBeNull();
    expect(providerFailureOf('FORBIDDEN')).toBeNull();
    expect(providerFailureOf('Вот ваш баланс по счетам за месяц: всё сходится.')).toBeNull();
    expect(providerFailureOf('Сегодня разберём, как работает rate limit в API. ' + 'Длинное объяснение. '.repeat(40))).toBeNull();
    expect(providerFailureOf('')).toBeNull();
    expect(explainFailure('UNAUTHORIZED')).toBeNull();
  });
  it('the ended note of a failed run says the credit reason', () => {
    const note = endedNote('failed', null, false, CREDIT)!;
    expect(note.reason).toMatch(/закончился баланс/);
    expect(note.failure?.kind).toBe('credit');
    expect(note.retry).toBe(true);
  });
  it('the old explanations are unchanged', () => {
    expect(explainFailure('HTTP_503')?.kind).toBe('server');
    expect(explainFailure('LIMIT')?.kind).toBe('limit');
    expect(explainFailure('ENGINE_UNAVAILABLE')?.kind).toBe('engine');
    expect(explainFailure('ничего особенного')).toBeNull();
  });
});

describe('short English answers are not provider errors', () => {
  it.each(['Done. I added the API key check to settings.ts.', 'The rate limit is 100 requests per minute.'])('%s', text => {
    expect(providerFailureOf(text)).toBeNull();
  });
  it('a bare provider message still matches', () => {
    expect(providerFailureOf('Invalid API key')).not.toBeNull();
  });
});
