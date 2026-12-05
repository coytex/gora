import vectors from './secrets-detect-vectors.json';
import {detectPaste, detectSecrets, suggestName} from '../secrets-detect';
import {canonicalizeTokens, formatToken, isReservedName, isValidSecretName, parseTokens} from '../secrets-token';
import {insertedRun, normalizeSecretName} from '../secrets-paste';

// The same vectors file runs in the server repo (contract §2): keep it byte-identical.
describe('secret detector vectors', () => {
  (vectors as {text: string; expect: null | {kind: string; name: string; value: string}[]}[]).forEach((vector, index) => {
    it(`vector ${index + 1}: ${vector.expect ? vector.expect.map(item => item.kind).join('+') : 'no secret'}`, () => {
      const found = detectSecrets(vector.text, {genericWhole: true});
      if (vector.expect === null) {expect(found).toEqual([]); expect(detectPaste(vector.text)).toBeNull(); return;}
      expect(found.map(item => ({kind: item.kind, name: item.suggestedName, value: item.value}))).toEqual(vector.expect);
      for (const item of found) expect(vector.text.slice(item.start, item.end)).toBe(item.value);
      expect(detectPaste(vector.text)?.value).toBe(vector.expect[0].value);
    });
  });
  it('suggests a free name: OPENAI_API_KEY_2, then _3', () => {
    expect(suggestName('openai', new Set(['OPENAI_API_KEY']))).toBe('OPENAI_API_KEY_2');
    expect(suggestName('openai', new Set(['OPENAI_API_KEY', 'OPENAI_API_KEY_2']))).toBe('OPENAI_API_KEY_3');
    expect(suggestName('assignment', new Set(), 'STRIPE_SECRET')).toBe('STRIPE_SECRET');
  });
  it('the generic rule never fires inside a larger text, a reference is not a value', () => {
    expect(detectSecrets('look at Zk3Qm9vTx2LpR7sWb4NcY8dHf1aE here', {genericWhole: true})).toEqual([]);
    expect(detectSecrets('OPENAI_API_KEY={{secret:OPENAI_API_KEY}}', {genericWhole: true})).toEqual([]);
  });
});

describe('secret tokens', () => {
  it('names, reserved names, both spellings, canonical form', () => {
    expect(isValidSecretName('OPENAI_API_KEY')).toBe(true);
    for (const bad of ['a', 'lower', '1ABC', 'A', 'A'.repeat(65)]) expect(isValidSecretName(bad)).toBe(false);
    for (const name of ['PATH', 'HOME', 'LD_PRELOAD', 'GORA_TOKEN', 'DOCKER_HOST', 'NODE_OPTIONS']) expect(isReservedName(name)).toBe(true);
    expect(isReservedName('OPENAI_API_KEY')).toBe(false);
    expect(formatToken('A_B')).toBe('{{secret:A_B}}');
    expect(parseTokens('x {{secret:AB}} y @[secret:CD_E]').map(item => item.name)).toEqual(['AB', 'CD_E']);
    expect(canonicalizeTokens('a @[secret:AB] b {{secret:CD}}')).toBe('a {{secret:AB}} b {{secret:CD}}');
  });
});

describe('paste run', () => {
  it('finds what a change inserted, with the text on both sides; short or shrinking changes are not pastes', () => {
    expect(insertedRun('use  now', 'use KEYKEYKEY1 now')).toEqual({inserted: 'KEYKEYKEY1', before: 'use ', after: ' now'});
    expect(insertedRun('', 'abcdefgh')).toEqual({inserted: 'abcdefgh', before: '', after: ''});
    expect(insertedRun('ab', 'abc')).toBeNull();
    expect(insertedRun('abcdefghij', 'abcdef')).toBeNull();
  });
  it('brings a typed name to A–Z, digits and underscore', () => {
    expect(normalizeSecretName('my key-1')).toBe('MY_KEY_1');
    expect(normalizeSecretName('1abc')).toBe('ABC');
  });
});
