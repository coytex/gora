import {useSession} from './session';
import {connectionBanner} from './shell-state';

/** True while the phone has no link to the server (no network, or the server does not answer); «подключаемся…» is not offline. */
export function useOffline(): boolean {
  const banner = connectionBanner(useSession());
  return !!banner && banner.kind !== 'connecting';
}
