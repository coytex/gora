/**
 * The connected account (server/profile/device, see session.ts accountKey) right now, '' without a session. session.ts is read lazily:
 * it binds native hooks when imported, which a chat, a queue or a test must not trigger just by loading a module that needs the key.
 */
export function currentAccount(): string {
  try {
    const api = require('./session') as typeof import('./session');
    return api.accountKey(api.sessionNow());
  } catch {return '';}
}
