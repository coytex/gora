import {bridge} from '../native';
import {TAB_LIST} from '../tabs';
import {clearLive, liveRefs, onLiveChange, restoreLive} from './live-chats';
import {decodeSnapshot, encodeSnapshot, type NavSnapshot, type ScreenDescriptor} from './restore';

/**
 * The last screen (tab + open chats) of this account. Memory first: the lock/PIN screens unmount the tabs but the JS process stays,
 * so coming back after a PIN restores from here. After a cold start it is read from the native vault (encrypted, per account) once the
 * session is connected. Only ids, titles and a few short task fields are saved; nothing of the conversation (see restore.ts).
 */
const KEY = 'ui:last-screen:v1';
const TABS = TAB_LIST.map(item => item.id);
let account = '';
let snapshot: NavSnapshot | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

const fresh = (): NavSnapshot => ({v: 1, at: Date.now(), tab: 'home', stacks: {}, live: []});
export const navSnapshot = (): NavSnapshot | null => snapshot;

function persist() {
  if (!snapshot || !account) return;
  snapshot = {...snapshot, at: Date.now(), live: liveRefs().map(({key, subChatId}) => ({key, subChatId}))};
  void bridge.writeFormDraft(KEY, {title: '', body: encodeSnapshot(snapshot), fields: {}, intent: null}).catch(() => { /* locked or offline: the memory copy still works */ });
}
function schedule() {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {timer = null; persist();}, 500);
}
onLiveChange(() => {if (snapshot) schedule();});

export function rememberTab(tab: string) {
  snapshot ??= fresh();
  if (snapshot.tab === tab) return;
  snapshot = {...snapshot, tab}; schedule();
}
export function rememberStack(tab: string, screens: ScreenDescriptor[]) {
  snapshot ??= fresh();
  const previous = snapshot.stacks[tab] ?? [];
  if (previous.length === screens.length && JSON.stringify(previous) === JSON.stringify(screens)) return;
  const stacks = {...snapshot.stacks};
  if (screens.length) stacks[tab] = screens; else delete stacks[tab];
  snapshot = {...snapshot, stacks}; schedule();
}
/** Moving on the screen counts as use: the 24 h of the snapshot run from the last use, not from the last navigation. */
export function touchNav() {if (snapshot && account) schedule();}
/** «Отключить» / unpair: forget the memory copy and the saved one in the vault (best effort, never blocks the disconnect). */
export async function forgetNavState() {
  const had = !!account;
  resetNavState();
  if (!had) return;
  try {await Promise.race([bridge.writeFormDraft(KEY, {title: '', body: '', fields: {}, intent: null}), new Promise(resolve => setTimeout(resolve, 1500))]);} catch { /* locked: the 24 h limit still applies */ }
}
/** Forget everything in memory (another account, «Отключить»). */
export function resetNavState() {
  snapshot = null; account = '';
  if (timer) {clearTimeout(timer); timer = null;}
  clearLive();
}
/**
 * Called once the session is connected as [forAccount]: another account starts clean; the same account keeps its memory copy;
 * a cold start reads the saved one (bounded wait, never an error).
 */
export async function hydrateNav(forAccount: string): Promise<NavSnapshot | null> {
  if (account && account !== forAccount) resetNavState();
  if (account === forAccount && snapshot) return snapshot;
  account = forAccount;
  try {
    const draft = await Promise.race([bridge.readFormDraft(KEY), new Promise<null>(resolve => setTimeout(() => resolve(null), 1500))]);
    // The user may have navigated while this was reading: that newer state wins.
    if (!snapshot) {
      snapshot = decodeSnapshot(draft?.body, TABS);
      if (snapshot) restoreLive(snapshot.live);
    }
  } catch { /* locked / unreadable: start from Главная */ }
  return snapshot;
}
