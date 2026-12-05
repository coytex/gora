const mockSet = jest.fn();
jest.mock('../../native', () => ({Native: {setSecureScreen: (enabled: boolean) => mockSet(enabled)}}));
import {acquireSecureScreen, secureScreenHolders} from '../secure-screen';

describe('FLAG_SECURE hook (N4): screens that show a secret are counted', () => {
  beforeEach(() => mockSet.mockClear());
  it('the flag goes on with the first screen and off with the last', () => {
    const first = acquireSecureScreen();
    expect(mockSet).toHaveBeenCalledTimes(1);
    expect(mockSet).toHaveBeenLastCalledWith(true);
    const second = acquireSecureScreen();
    expect(mockSet).toHaveBeenCalledTimes(1);
    expect(secureScreenHolders()).toBe(2);
    first();
    expect(mockSet).toHaveBeenCalledTimes(1);
    second();
    expect(mockSet).toHaveBeenLastCalledWith(false);
    expect(secureScreenHolders()).toBe(0);
  });
  it('giving back twice does not take someone else\'s hold', () => {
    const first = acquireSecureScreen(), second = acquireSecureScreen();
    first(); first();
    expect(secureScreenHolders()).toBe(1);
    second();
    expect(secureScreenHolders()).toBe(0);
  });
});
