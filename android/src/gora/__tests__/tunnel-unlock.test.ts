/** A call that needs a revived tunnel says «нужна разблокировка» when the unlock is what is missing, never a bare dead-link code (only for screens that ask for it). */
import {setTunnelReviver, withTunnel, unlockPending, REVIVE_DEADLINE_MS} from '../../native';

const dead = () => Promise.reject({code: 'TUNNEL_CLOSED'});

describe('withTunnel and a locked phone', () => {
  it('surfaces LOCKED / UNLOCK_CANCELLED for a screen that waits on a person (the open of a conversation)', async () => {
    setTunnelReviver(async () => 'LOCKED');
    await expect(withTunnel(dead, false, true)).rejects.toMatchObject({code: 'LOCKED'});
    setTunnelReviver(async () => 'UNLOCK_CANCELLED');
    await expect(withTunnel(dead, false, true)).rejects.toMatchObject({code: 'UNLOCK_CANCELLED'});
  });
  it('keeps the original failure for every other caller (background polls do not turn into lock errors)', async () => {
    setTunnelReviver(async () => 'LOCKED');
    await expect(withTunnel(dead)).rejects.toMatchObject({code: 'TUNNEL_CLOSED'});
  });
  it('a revived tunnel repeats the call once; a failed revival keeps the original failure', async () => {
    const run = jest.fn().mockRejectedValueOnce({code: 'TUNNEL_CLOSED'}).mockResolvedValue('ok');
    setTunnelReviver(async () => true);
    await expect(withTunnel(run, false, true)).resolves.toBe('ok');
    setTunnelReviver(async () => false);
    await expect(withTunnel(dead, false, true)).rejects.toMatchObject({code: 'TUNNEL_CLOSED'});
  });
  it('says a revival is going on while the unlock waits for the person (a hard clock must not run out meanwhile)', async () => {
    let answer!: (value: boolean) => void;
    setTunnelReviver(() => new Promise<boolean>(resolve => {answer = resolve;}));
    const pending = withTunnel(jest.fn().mockRejectedValueOnce({code: 'TUNNEL_CLOSED'}).mockResolvedValue('ok'), false, true);
    await Promise.resolve(); await Promise.resolve();
    expect(unlockPending()).toBe(true);
    answer(true);
    await expect(pending).resolves.toBe('ok');
    expect(unlockPending()).toBe(false);
  });
  it('a session native lost although the phone is enrolled (NOT_ENROLLED) is revived and the call repeated, a mutation too (nothing was sent)', async () => {
    const run = jest.fn().mockRejectedValueOnce({code: 'NOT_ENROLLED'}).mockResolvedValue('ok');
    setTunnelReviver(async () => true);
    await expect(withTunnel(run, true, true)).resolves.toBe('ok');
    expect(run).toHaveBeenCalledTimes(2);
    setTunnelReviver(async () => false);
    await expect(withTunnel(() => Promise.reject({code: 'NOT_ENROLLED'}), false, true)).rejects.toMatchObject({code: 'NOT_ENROLLED'});
  });
  it('a revival that hangs ends at its deadline: the call fails with its own failure and the next call may revive again', async () => {
    jest.useFakeTimers();
    try {
      setTunnelReviver(() => new Promise(() => {}));
      const pending = withTunnel(dead, false, true);
      const outcome = expect(pending).rejects.toMatchObject({code: 'TUNNEL_CLOSED'});
      await jest.advanceTimersByTimeAsync(1000);
      expect(unlockPending()).toBe(true);
      await jest.advanceTimersByTimeAsync(REVIVE_DEADLINE_MS + 10);
      await outcome;
      expect(unlockPending()).toBe(false);
    } finally {jest.useRealTimers();}
  });
});
