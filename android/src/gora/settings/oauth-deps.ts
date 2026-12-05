import {Linking} from 'react-native';
import {Native} from '../../native';
import type {OAuthDeps} from './oauth';
import {rpc} from './rpc';

/** The real calls of C28: the server's three procedures, the loopback receiver of N2 and the system browser. */
export const realOAuthDeps = (): OAuthDeps => ({
  begin: input => rpc('claude.beginMcpOAuth', input),
  complete: (code, state) => rpc('claude.completeMcpOAuth', {code, state}),
  flow: state => rpc('claude.getMcpOAuthFlow', {state}),
  listen: {start: () => Native.oauthLoopbackStart(), wait: timeoutMs => Native.oauthLoopbackWait(timeoutMs), stop: () => Native.oauthLoopbackStop()},
  open: url => Linking.openURL(url),
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  now: () => Date.now(),
});
