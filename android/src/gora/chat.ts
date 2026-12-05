import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {AppState} from 'react-native';
import type {ChatView,MessageDetail,Provider,TranscriptMessage} from './contracts';
import {bridge,call,errorCode,reviveTunnel,serverMessage,unlockPending,withTunnel} from '../native';
import {ApiError} from './contracts';
import {currentAccount} from './account-now';
import {useScreenActive} from '../nav';
import {markSent,useDeviceActions} from './device-actions';
import {stepsOf,type ToolStep} from './tool-steps';
import {useChatResilience} from './chat-offline';
import {createCoalescer,isStreamOnly,reuseHistory,type Coalescer} from './stream-view';
import {historyStale,metaRevision,olderStillValid,type ChatMeta} from './history-sync';
import {callOptional,serverHas} from './capabilities';
import {loadQueue,queueKey,restorable,saveQueue,type QueuedItem} from './chat-queue';

/**
 * One chat screen over the native chat owner (ChatSessionOwner.kt). The owner keeps exactly one open
 * conversation and streams it as `chatChanged`; this hook opens the screen's target, follows its events,
 * reattaches a run that is still going, picks a working model when the saved one is gone, and keeps a
 * follow-up queue so the user can write while the agent is still answering.
 */
/** The hub target never shows the «Экран блокировки» sub-chat (the lock-screen assistant's own, see src/gora/locked.ts). */
export type ChatTarget={kind:'hub'}|{kind:'chat';chatId:string;subChatId?:string|null};
export const LOCKED_SUBCHAT='Экран блокировки';
const targetKey=(target:ChatTarget)=>target.kind==='hub'?target.kind:`${target.chatId}:${target.subChatId??''}`;
/** B-02: the follow-up queue is stored per account (server+profile+device) AND chat: «hub» alone is the same string on every server. */
export const queueKeyOf=(account:string,target:ChatTarget)=>`${account}|${targetKey(target)}`;
const onLocked=(view:ChatView)=>view.subChats.find(sub=>sub.id===view.subChatId)?.name===LOCKED_SUBCHAT;
const accepts=(target:ChatTarget,view:ChatView)=>target.kind==='hub'?view.role==='hub'&&!onLocked(view):view.chatId===target.chatId&&(!target.subChatId||view.subChatId===target.subChatId);
/**
 * A view the person can work with: it can send, it has a run or a turn of its own, it carries a problem native already shows with its own action, or it is an
 * explicit empty/unsupported state. Anything else (no send, no reason: a session that lost its link behind the open, a catalog that never came) is a screen
 * still waiting: the watchdog below ends it with «Повторить» and re-opens it when the session comes back (D8, 2026-12-02: «Открываем…» for good after an outage).
 */
const SETTLED_REASONS=new Set(['PROVIDERS_FAILED','WORKSPACE_PROVIDER_UNSUPPORTED','COMPATIBLE_DURABLE_UNAVAILABLE','SUBCHAT_EMPTY']);
export const isSettled=(view:ChatView|null):boolean=>!!view&&(!!view.canSend||!!view.pending||!!view.runId||!!view.problem||!!view.confirmedCreation||SETTLED_REASONS.has(view.unavailableReason??''));
const openTarget=(target:ChatTarget)=>target.kind==='hub'?bridge.openHub():bridge.openChat(target.chatId,target.subChatId??null,null);
/** How long an open waits for the native owner while it is still busy with something that is not an open (a send that waits for the server), polling whether it opened this chat meanwhile. */
const BUSY_WAIT_MS=40000;
/** After this long an opening conversation says it is still being opened (and offers «Повторить»). */
export const SLOW_OPEN_MS=8000;
/** The hard end of an open: still nothing after this long, the screen says so with «Повторить» (the open itself may still finish and then replaces the error). */
export const OPEN_HARD_MS=60000;
/** Native code of an open that a newer open of ANOTHER conversation replaced: not a failure to show. */
export const OPEN_SUPERSEDED='OPEN_SUPERSEDED';
/** Open failures a lost link explains: the phone is enrolled, the session is just not connected (D2, 2026-12-02: «Телефон ещё не подключён» for minutes after an outage). */
export const LINK_LOST=new Set(['NOT_ENROLLED','TUNNEL_CLOSED','NETWORK_UNCERTAIN','REQUEST_TIMEOUT','LOCKED','UNLOCK_CANCELLED']);
/** «Повторить» waits for the session restore at most this long before it opens anyway (the native open queues behind a restore that is still running). */
export const REVIVE_WAIT_MS=10000;
const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
/** Opens that are running right now, by target: a second caller for the same target (two screens, an effect that ran twice) gets the same promise. */
const openRuns=new Map<string,Promise<ChatView>>();
/** The shared open of [wanted] (one native call per target at a time, see [openOnce]). */
export function openNative(wanted:ChatTarget,open:(target:ChatTarget)=>Promise<ChatView>=openTarget,peek:()=>Promise<ChatView|null>=()=>bridge.getChat().catch(()=>null),pause:(ms:number)=>Promise<void>=sleep,limitMs=BUSY_WAIT_MS):Promise<ChatView>{
  const key=targetKey(wanted),running=openRuns.get(key);
  if(running)return running;
  const run:Promise<ChatView>=openOnce(wanted,open,peek,pause,limitMs).finally(()=>{if(openRuns.get(key)===run)openRuns.delete(key);});
  openRuns.set(key,run);
  return run;
}
/**
 * Opens [wanted] natively. The native owner joins a second open of the same chat and lets a newer one replace an older (it never answers BUSY between two
 * opens), so BUSY here means a different operation (a send waiting for the server) holds it: that is waited for, polling whether the chat got opened meanwhile,
 * and never shown as «занято»: after the limit the person sees the plain «слишком долго» with «Повторить».
 */
async function openOnce(wanted:ChatTarget,open:(target:ChatTarget)=>Promise<ChatView>,peek:()=>Promise<ChatView|null>,pause:(ms:number)=>Promise<void>,limitMs:number):Promise<ChatView>{
  const started=Date.now();
  for(;;){
    try{return await withTunnel(()=>open(wanted),false,true);}
    catch(failure){
      if(errorCode(failure)!=='BUSY')throw failure;
      if(Date.now()-started>limitMs)throw new ApiError('REQUEST_TIMEOUT','open');
      await pause(700);
      const now=await peek();
      if(now&&now.chatId&&now.subChatId&&accepts(wanted,now))return now;
    }
  }
}
/** A task chat whose sub-chat is gone: the task's CURRENT sub-chat (null: the chat's own first one) when the orchestrator knows a different one, else null. */
export async function currentTaskSubChat(chatId:string,failed:string):Promise<{subChatId:string|null}|null>{
  const task=await call<{taskSubChatId?:string|null}|null>('projectOrchestrator.taskForChat',{chatId}).catch(()=>null);
  if(!task)return null;
  const next=task.taskSubChatId??null;
  return next===failed?null:{subChatId:next};
}

const RUNNING=new Set(['sending','streaming','replaying','finishing','cancel-requested','reconnecting','queued']);
const TERMINAL=new Set(['ready','completed','failed','cancelled','interrupted','uncertain']);
/** True while an answer is being produced (or a sent turn waits for its run). */
export const isRunning=(view:ChatView|null)=>!!view&&(RUNNING.has(view.phase)||(view.pending&&view.phase!=='paused'));
/**
 * What the idle poll does about a RUN: reattach only for one that is really active on the server. A detached view (paused with a run: its
 * tries are used up or it hit a hard error) is the user's «Показать»; a finished answer needs no attach, so it never loops (beta.40
 * reattached a finished task every ~32 s). Messages that arrived without a run in sight (a reply from another device that finished between
 * two polls, a desktop edit) are caught by the revision check (history-sync.ts + bridge.refreshHistory), in any finished phase.
 */
export const pollWantsReattach=(view:ChatView,activeRuns:number)=>!isDetached(view)&&activeRuns>0;
/** A run exists but the stream is detached (network blip, app was away): «Продолжить» reattaches. */
export const isDetached=(view:ChatView|null)=>!!view&&view.phase==='paused'&&(view.pending||!!view.runId);

/**
 * What a follow-up written while the agent was answering does once the run is over (wave 2: a queued message is never lost):
 *  - 'send': the answer finished (or the user stopped it) and the owner takes a new turn, so it goes out;
 *  - 'restore': the run failed or the chat cannot send (engine gone): the text goes back to the composer with a notice, not into the void;
 *  - 'wait': the run is still going.
 */
export type QueuePlan='wait'|'send'|'restore';
const FAILED_END=new Set(['failed','interrupted','uncertain']);
export function planQueue(view:ChatView|null,queued:number):QueuePlan{
  if(!queued||!view)return 'wait';
  if(isRunning(view)||view.pending)return 'wait';
  if(isDetached(view))return 'wait';
  if(FAILED_END.has(view.phase)||view.phase==='paused')return 'restore';
  if(!view.canSend)return view.unavailableReason?'restore':'wait';
  return TERMINAL.has(view.phase)||view.phase==='ready'?'send':'wait';
}
/** Queued follow-ups outlive the screen (back and forth between chats): keyed by chat, in memory only. */
const queues=new Map<string,string[]>(),NO_QUEUE:string[]=[];
/** When a queued text was first queued (kept with it in the private store: an item the owner already took is told apart from one still waiting). */
const queuedAt=new Map<string,number>();
const stamped=(items:string[]):QueuedItem[]=>items.map(text=>{let at=queuedAt.get(text);if(at===undefined){at=Date.now();queuedAt.set(text,at);}return {text,at};});
/** Forgets every in-memory queue (tests; a sign-out). The private store is not touched. */
export function resetQueues(){queues.clear();queuedAt.clear();}
/** Puts a text back at the FRONT of a chat's queue when its screen is gone (a failed flush after the person left: never lost). */
export function requeueFront(mapKey:string,storeKey:string|null,text:string){
  const next=[text,...(queues.get(mapKey)??[])];
  queues.set(mapKey,next);
  void saveQueue(storeKey,stamped(next));
}

let catalogCache:{at:number;providers:Provider[]}|null=null;
type WireProvider={id:string;label:string;available:boolean;stale:boolean;models:{id:string;name:string}[];supportsProviderDefault?:boolean};
export async function codingProviders(force=false):Promise<WireProvider[]>{
  if(!force&&catalogCache&&Date.now()-catalogCache.at<120000)return catalogCache.providers as unknown as WireProvider[];
  const data=await call<{providers:WireProvider[]}>('subagents.catalog');
  const providers=(data?.providers??[]).filter(p=>p.available&&!p.stale);
  catalogCache={at:Date.now(),providers:providers as unknown as Provider[]};
  return providers;
}
const PREFERRED=['claude-code','codex','opencode','cursor','kimi','qwen'];
/** A working provider/model: keep the chat's provider when it still works, else the first preferred one. */
async function workingSelection(view:ChatView):Promise<{provider:string;model:string}|null>{
  const providers=await codingProviders(true);
  const usable=(p:WireProvider)=>p.models.length>0||!!p.supportsProviderDefault;
  const pick=(p:WireProvider)=>({provider:p.id,model:p.supportsProviderDefault?'':p.models[0].id});
  const same=providers.find(p=>p.id===view.provider&&usable(p));
  if(same){const keep=view.model&&same.models.some(m=>m.id===view.model);return keep?{provider:same.id,model:view.model!}:pick(same);}
  for(const id of PREFERRED){const p=providers.find(item=>item.id===id&&usable(item));if(p)return pick(p);}
  const first=providers.find(usable);return first?pick(first):null;
}

export function useNativeChat(target:ChatTarget,{watchRuns=false}:{watchRuns?:boolean}={}){
  const active=useScreenActive();
  const [view,setView]=useState<ChatView|null>(null),[error,setError]=useState<string|null>(null),[errorDetail,setErrorDetail]=useState<string|null>(null),[opening,setOpening]=useState(true),[slow,setSlow]=useState(false);
  /** A failure of a call: its code, and the server's own Russian words when it sent some (a 403 with «Только владелец…»). */
  const fail=useCallback((failure:unknown)=>{setError(errorCode(failure));setErrorDetail(serverMessage(failure));},[]);
  const clearError=useCallback(()=>{setError(null);setErrorDetail(null);},[]);
  // A task chat whose sub-chat was deleted is opened at the task's current one: the redirect replaces the target's sub-chat for as long as the screen's own target still names the deleted one.
  const [redirect,setRedirect]=useState<{chatId:string;from:string;to:string|null}|null>(null);
  const effective:ChatTarget=redirect&&target.kind==='chat'&&target.chatId===redirect.chatId&&target.subChatId===redirect.from?{kind:'chat',chatId:target.chatId,subChatId:redirect.to}:target;
  const key=targetKey(effective);
  const account=currentAccount(),accountRef=useRef(account);accountRef.current=account;
  const memKey=queueKeyOf(account,effective);
  const [queueState,setQueueState]=useState<{key:string;items:string[]}>(()=>({key:memKey,items:queues.get(memKey)??NO_QUEUE}));
  const [restored,setRestored]=useState<string|null>(null);
  const targetRef=useRef(effective);targetRef.current=effective;
  const stoppedHere=useRef(false);
  // Another chat shows its own saved queue; the previous one stays saved under its key (never flushed into the wrong chat).
  const queue=queueState.key===memKey?queueState.items:queues.get(memKey)??NO_QUEUE;
  const queueRef=useRef(queue);queueRef.current=queue;
  const viewRef=useRef(view);viewRef.current=view;
  const errorRef=useRef(error);errorRef.current=error;
  // The screen-level watchdog of an open (D8). It looks at what the screen shows, not at a promise: a view that is not usable (see isSettled) while this screen is on top
  // is an open still going on, however the native call ended or whichever call joined which. After SLOW_OPEN_MS the screen says so with «Повторить»; after OPEN_HARD_MS it says it did not work, with «Повторить».
  const unsettled=active&&!!view&&accepts(effective,view)&&!isSettled(view);
  const waiting=opening||unsettled;
  useEffect(()=>{
    if(!waiting){setSlow(false);return;}
    const timer=setTimeout(()=>setSlow(true),SLOW_OPEN_MS);
    return()=>clearTimeout(timer);
  },[waiting]);
  const [stalled,setStalled]=useState(false);
  const idleUnsettled=unsettled&&!opening;
  useEffect(()=>{
    if(!idleUnsettled){setStalled(false);return;}
    const timer=setTimeout(()=>setStalled(true),OPEN_HARD_MS);
    return()=>clearTimeout(timer);
  },[idleUnsettled]);
  /** The private-store key of the chat on screen (null until its view is loaded, or while another chat's view is still shown). */
  const persistKey=()=>{const shownView=viewRef.current;return shownView&&accepts(targetRef.current,shownView)?queueKey(shownView.chatId,shownView.subChatId):null;};
  const setQueue=useCallback((update:(previous:string[])=>string[],persist=true)=>{
    const next=update(queueRef.current),at=queueKeyOf(accountRef.current,targetRef.current);queueRef.current=next;
    if(next.length)queues.set(at,next);else queues.delete(at);
    setQueueState({key:at,items:next.length?next:NO_QUEUE});
    // B-10 / C-05: the queue is also kept on the phone (encrypted), so the process dying or the screen closing cannot lose a follow-up.
    if(persist)void saveQueue(persistKey(),stamped(next));
  },[]);
  const mounted=useRef(true),ticket=useRef(0),fixing=useRef(false),sending=useRef(false);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  // Streaming events (~16/s, each the whole view) are merged to one render per STREAM_MS; anything structural (phase, a new message, a problem) goes through at once.
  const shown=useRef<ChatView|null>(null),coalescer=useRef<Coalescer<ChatView>|null>(null);
  if(!coalescer.current)coalescer.current=createCoalescer<ChatView>(value=>{if(mounted.current){shown.current=value;setView(value);setError(null);setErrorDetail(null);}});
  const accept=useCallback((next:ChatView)=>{
    if(!mounted.current||!accepts(targetRef.current,next))return;
    const merged=reuseHistory(shown.current,next);
    coalescer.current!.push(merged,!isStreamOnly(shown.current,merged));
  },[]);
  useEffect(()=>()=>coalescer.current?.cancel(),[]);
  useEffect(()=>bridge.on('chatChanged',accept),[accept]);
  /**
   * One idle catch-up (every few seconds while the chat is on screen and nothing runs here, and once when the app or the screen comes back):
   *  - a run started elsewhere (the orchestrator reacting to finished tasks, the task runner, the desktop) is attached;
   *  - a transcript that moved on without us is read again: `chats.getMeta` (no transcript) says the server's revision of this sub-chat, a
   *    different one than the page on screen means new messages. Servers without getMeta fall back to a blind re-read every few polls.
   * `ticks` 0 (foreground) always counts as a blind-poll tick for such a server.
   */
  const catchUp=useCallback(async(ticks:number)=>{
    const current=viewRef.current;
    if(!current?.subChatId||isRunning(current)||current.pending||sending.current)return;
    const subChatId=current.subChatId,chatId=current.chatId;
    const [runs,meta]=await Promise.all([
      call<{id:string}[]>('runs.listActive',{subChatId}),
      chatId&&serverHas('chats.getMeta')?callOptional(call,'chats.getMeta',{chatId},false):Promise.resolve(null),
    ]);
    const now=viewRef.current;
    if(!now||now.subChatId!==subChatId||isRunning(now)||now.pending||sending.current)return;
    if(pollWantsReattach(now,runs?.length??0))return bridge.reconnect().then(accept);
    const revision=meta&&meta.ok?metaRevision(meta.value as ChatMeta|null,subChatId):null;
    if(historyStale(now,revision,ticks))return bridge.refreshHistory().then(accept);
  },[accept]);

  /**
   * Opens the target. Native publishes the cached transcript (and every step after it) as `chatChanged` while this runs, so a chat opened before
   * paints at once through [accept]; this promise only settles the screen's state. [force] (the «Повторить» button) skips the shortcut of an already
   * open chat and reads it again. A failure stays on the screen as an error with «Повторить» until the next try (C-06); it never clears itself.
   * One open per target at a time: the effect below runs again when the screen comes back on top or the app is foregrounded, and a second run for the same target
   * while the first is still opening takes the first one's promise (the native owner joins the same open too).
   */
  const running=useRef<{key:string;promise:Promise<void>}|null>(null),superseded=useRef<string|null>(null),activeRef=useRef(active);activeRef.current=active;
  const openNow=useCallback(async(force:boolean)=>{
    const mine=++ticket.current,wanted=targetRef.current;
    let quiet=false,hardTimer:ReturnType<typeof setTimeout>|null=null;
    // This very chat is already on screen (back from a task chat, app foregrounded): refresh it quietly instead of flashing the skeleton.
    if(!(viewRef.current&&accepts(wanted,viewRef.current)))setOpening(true);
    // «Повторить» after a lost link restores the session first (the tunnel and the owner), then opens: a retry that only asked the dead session again kept saying the same thing.
    const relink=force&&LINK_LOST.has(errorRef.current??'');
    if(force)clearError();
    // The hard end: still not open after OPEN_HARD_MS (an unlock prompt being answered is not slowness): say so with «Повторить»; a late success replaces it.
    let deferred=0;
    const hardEnd=()=>{
      hardTimer=null;
      if(!mounted.current||mine!==ticket.current)return;
      // A person answering the unlock prompt is given up to 2 more minutes (8 x 15 s), not for ever: a revival that hangs ends in the error too.
      if(deferred++<8&&typeof unlockPending==='function'&&unlockPending()){hardTimer=setTimeout(hardEnd,15000);return;}
      setError('REQUEST_TIMEOUT');setErrorDetail(null);setOpening(false);
    };
    hardTimer=setTimeout(hardEnd,OPEN_HARD_MS);
    try{
      if(relink&&typeof reviveTunnel==='function')await Promise.race([reviveTunnel().catch(()=>false),sleep(REVIVE_WAIT_MS)]);
      if(!mounted.current||mine!==ticket.current)return;
      const now=force?null:await bridge.getChat().catch(()=>null);
      let next=now&&now.chatId&&accepts(wanted,now)?now:null;
      // «Повторить» starts its own native call: it never joins one an earlier attempt left behind.
      if(force)openRuns.delete(targetKey(wanted));
      if(!next)next=await openNative(wanted);
      if(!mounted.current||mine!==ticket.current)return;
      superseded.current=null;
      coalescer.current?.cancel();shown.current=next;setView(next);clearError();
      // A run that was going when the screen (or app) left: attach to its stream again (a link that was being rebuilt is retried at once, not after its backoff).
      if(next.phase==='paused'||next.phase==='reconnecting'||((next.pending||next.runId)&&!RUNNING.has(next.phase)))void bridge.reconnect().then(accept).catch(()=>{});
    }catch(failure){
      if(!mounted.current||mine!==ticket.current)return;
      const code=errorCode(failure);
      if(code===OPEN_SUPERSEDED){
        // Another conversation was opened over this one (the assistant, another screen): no error. Once more, a moment later, if this screen is still the one on top.
        quiet=true;
        if(superseded.current!==targetKey(wanted)){
          superseded.current=targetKey(wanted);
          setTimeout(()=>{if(mounted.current&&activeRef.current&&mine===ticket.current&&!(viewRef.current&&accepts(targetRef.current,viewRef.current)))void open(true);},1500);
        }
        return;
      }
      if(code==='SUBCHAT_NOT_FOUND'&&wanted.kind==='chat'&&wanted.subChatId){
        // The task row points at a sub-chat that was deleted since the list was read: read the task again once and open its current sub-chat.
        const again=await currentTaskSubChat(wanted.chatId,wanted.subChatId);
        if(!mounted.current||mine!==ticket.current)return;
        if(again){quiet=true;setRedirect({chatId:wanted.chatId,from:wanted.subChatId,to:again.subChatId});return;}
        // Nothing to redirect to: the screen says «Беседа удалена» (never the cached transcript of a conversation that is gone).
        coalescer.current?.cancel();shown.current=null;setView(null);
      }
      fail(failure);
    }
    finally{
      if(hardTimer)clearTimeout(hardTimer);
      if(mounted.current&&mine===ticket.current&&!quiet)setOpening(false);
    }
  },[accept,fail,clearError]);
  const open=useCallback((force=false):Promise<void>=>{
    const wantedKey=targetKey(targetRef.current),current=running.current;
    if(!force&&current&&current.key===wantedKey)return current.promise;
    const promise:Promise<void>=openNow(force).finally(()=>{if(running.current?.promise===promise)running.current=null;});
    running.current={key:wantedKey,promise};
    return promise;
  },[openNow]);
  const retryOpen=useCallback(()=>open(true),[open]);
  // The session came back (a restore after an outage, the keepalive): a screen that is not usable yet, or that failed on the link, opens again by itself.
  // Only the step from a lost link back to a live one counts (every busy/idle flip of a healthy session is a sessionChanged too, and a chat still loading its catalog is not stuck).
  const linkDown=useRef(false);
  useEffect(()=>bridge.on('sessionChanged',session=>{
    if(!session)return;
    if(session.phase!=='connected'||!!session.problem||!!session.offline||!!session.restoring){linkDown.current=true;return;}
    if(!linkDown.current)return;
    linkDown.current=false;
    if(!mounted.current||!activeRef.current||running.current)return;
    const shownView=viewRef.current;
    if(shownView&&accepts(targetRef.current,shownView)){if(isSettled(shownView))return;}
    else if(errorRef.current&&!LINK_LOST.has(errorRef.current))return;
    void open(true);
  }),[open]);
  // The idle catch-up after an open: one at a time (two opens that shared one promise must not both look at the server).
  const catching=useRef(false);
  const openThenCatchUp=useCallback(()=>open().then(()=>{if(!watchRuns||catching.current)return;catching.current=true;return catchUp(0).finally(()=>{catching.current=false;});}).catch(()=>{}),[open,watchRuns,catchUp]);
  // (Re)open when the target changes and whenever the screen comes back on top: another screen may have opened another chat; then catch up once.
  useEffect(()=>{if(active)void openThenCatchUp();},[key,active,openThenCatchUp]);
  // Back from another app (or the assistant overlay): the owner's open chat may have changed, and the server's moved on while we were away.
  useEffect(()=>{const sub=AppState.addEventListener('change',state=>{if(state==='active'&&active)void openThenCatchUp();});return()=>sub.remove();},[active,openThenCatchUp]);

  // The saved model disappeared from the catalogue (the 1.x «Модель недоступна» dead end): pick a working one quietly.
  useEffect(()=>{
    // Only a fully opened chat (its sub-chat loaded) whose own engine is gone: the owner publishes half-loaded views while opening.
    if(!view||!view.subChatId||opening||fixing.current||view.canSend||isRunning(view)||view.pending||view.runId)return;
    const reason=view.unavailableReason;
    if(!(reason==='MODEL_UNAVAILABLE'||reason==='PROVIDER_UNAVAILABLE'))return;
    fixing.current=true;
    void workingSelection(view).then(choice=>choice?bridge.selectModel(choice.provider,choice.model).then(accept):undefined).catch(()=>{}).finally(()=>{fixing.current=false;});
  },[view,opening,accept]);

  const sendText=useCallback(async(text:string)=>{
    if(sending.current)return false;sending.current=true;stoppedHere.current=false;
    try{
      // The native owner keeps ONE open chat; the assistant overlay (or another screen) may have opened a different one since.
      const now=await bridge.getChat().catch(()=>null);
      if(!now||!now.chatId||!accepts(targetRef.current,now)){const wanted=targetRef.current;accept(await openNative(wanted));}
      await bridge.editDraft(text);const sent=await bridge.send();markSent(sent.subChatId,sent.runId);accept(sent);return true;}
    catch(failure){fail(failure);return false;}
    finally{sending.current=false;}
  },[accept,fail]);
  /** Sends now when idle; while the agent is answering the message waits in the queue and goes out right after. */
  const submit=useCallback(async(text:string)=>{
    const value=text.trim();const draftImages=view?.draft?.images.length??0;
    if(!value&&!draftImages)return false;
    if(isRunning(view)||view?.pending){setQueue(previous=>[...previous,value]);return true;}
    return sendText(value);
  },[view,sendText,setQueue]);
  // The queue of a chat that was waiting when the process died comes back from the private store (items the owner already took are dropped).
  const storeKey=view&&accepts(effective,view)?queueKey(view.chatId,view.subChatId):null;
  const restoredFor=useRef<string|null>(null);
  useEffect(()=>{
    if(!storeKey||restoredFor.current===storeKey)return;
    restoredFor.current=storeKey;
    let alive=true;
    void loadQueue(storeKey).then(saved=>{
      if(!alive||!mounted.current||!saved.length)return;
      const items=restorable(saved,viewRef.current);
      if(items.length!==saved.length)void saveQueue(storeKey,items);
      // A screen that stayed alive already holds its queue in memory: that one is the newer truth.
      if(!items.length||queueRef.current.length)return;
      items.forEach(item=>queuedAt.set(item.text,item.at));
      setQueue(()=>items.map(item=>item.text),false);
    });
    return()=>{alive=false;};
  },[storeKey,setQueue]);
  // Flush the queue once the run is over and the owner accepts a new turn. The item stays in the private store until the owner took its turn:
  // a failed send brings it back (into the composer while the screen lives, into the queue when it is gone), the process dying loses nothing.
  const flushing=useRef(false);
  useEffect(()=>{
    const plan=planQueue(view,queue.length);
    if(plan==='wait')return;
    if(plan==='restore'){const all=queue.join('\n\n');setQueue(()=>[]);setRestored(previous=>previous?`${previous}\n\n${all}`:all);return;}
    if(sending.current||flushing.current)return;
    const [next,...rest]=queue,mapKey=targetKey(targetRef.current),store=persistKey();
    flushing.current=true;
    setQueue(()=>rest,false);
    void saveQueue(store,stamped([next,...rest]));
    void sendText(next).then(ok=>{
      if(ok){void saveQueue(store,stamped(queues.get(mapKey)??[]));return;}
      // The send itself failed (the owner refused the turn): the text goes back to the composer; a screen that is gone keeps it in the queue.
      if(mounted.current){setRestored(previous=>previous?`${previous}\n\n${next}`:next);void saveQueue(store,stamped(queues.get(mapKey)??[]));}
      else requeueFront(mapKey,store,next);
    }).finally(()=>{flushing.current=false;});
  },[queue,view,sendText,setQueue]);
  const cancel=useCallback(async()=>{stoppedHere.current=true;try{accept(await bridge.cancelRun());}catch(failure){fail(failure);}},[accept,fail]);
  /** «Прервать и отправить»: stop the answer; the queued message goes out as soon as the run settles. */
  const interrupt=useCallback(async(text:string)=>{const value=text.trim();if(value)setQueue(previous=>[value,...previous]);await cancel();},[cancel,setQueue]);
  const resume=useCallback(async()=>{try{accept(await withTunnel(()=>bridge.reconnect()));}catch(failure){fail(failure);}},[accept,fail]);
  // 2.0.0-beta.41: re-attach quietly while the link is gone; mark this chat live in «Беседы».
  useChatResilience(view,active,()=>withTunnel(()=>bridge.reconnect()).then(accept),isRunning(view),isDetached(view));
  const attachImage=useCallback(async()=>{
    try{const picked=await bridge.pickChatImage();if(!picked)return;accept(await bridge.attachPickedImage());}
    catch(failure){fail(failure);}
  },[accept,fail]);
  const removeImage=useCallback(async(sha:string)=>{try{await bridge.removeImage(sha);accept(await bridge.getChat());}catch(failure){fail(failure);}},[accept,fail]);
  const selectModel=useCallback(async(provider:string,model:string,reasoning?:{level:string|null;ultra:boolean}|null):Promise<boolean>=>{try{accept(await bridge.selectModel(provider,model,reasoning));return true;}catch(failure){fail(failure);return false;}},[accept,fail]);
  // Runs started elsewhere (the orchestrator reacting to finished tasks, the task runner, the desktop) are not ours to stream
  // until we attach, and a transcript can move on without a run we could see: look every few seconds while idle (see catchUp).
  useEffect(()=>{
    if(!watchRuns||!active)return;
    let ticks=0,polling=false;
    const timer=setInterval(()=>{
      const current=viewRef.current;
      // One look at a time: a slow tunnel must not pile up requests behind a call that has not answered yet.
      if(polling||!current?.subChatId||isRunning(current)||current.pending||sending.current)return;
      ticks++;
      // 2.0.0-beta.26 battery: every 4 s for the first minute after the chat goes idle, then every 16 s (was 4 s forever).
      if(ticks>15&&ticks%4!==0)return;
      polling=true;
      void catchUp(ticks).catch(()=>{}).finally(()=>{polling=false;});
    },4000);
    return()=>clearInterval(timer);
  },[watchRuns,active,catchUp]);
  const {chips:deviceChips,confirm:deviceConfirm}=useDeviceActions(view);
  const dropQueued=useCallback((index:number)=>setQueue(previous=>previous.filter((_,i)=>i!==index)),[setQueue]);
  return {view,error,errorDetail,opening,queue,restored,clearRestored:()=>setRestored(null),stoppedHere:()=>stoppedHere.current,deviceChips,deviceConfirm,submit,cancel,interrupt,resume,attachImage,removeImage,selectModel,dropQueued,reopen:()=>open(false),retry:retryOpen,slow,unsettled,stalled,clearError};
}


/** The agent action log lives in tool-steps.ts (typed steps, grouping, diffs); chat screens keep importing these from here. */
export {stepsOf,reasoningOf,toolTitle} from './tool-steps';
/** «Загрузить полностью»: one tool part of an answer, whole (`chats.getSubChatToolPart`), as the same typed step. */
export async function loadToolPart(subChatId:string,messageIndex:number,step:ToolStep):Promise<{step:ToolStep;cut:boolean}>{
  const result=await bridge.toolPart(subChatId,messageIndex,step.part);
  const [full]=stepsOf([{...result.detail,id:step.id,parent:step.parent??result.detail.parent}],false);
  if(!full)throw new Error('TOOL_PART_NOT_FOUND');
  return {step:{...full,index:step.index,part:step.part,scope:step.scope,parent:step.parent},cut:result.truncated};
}

const NO_MESSAGES:TranscriptMessage[]=[];
/**
 * 2.0.0-beta.2 history paging. Native opens a chat with only its newest page (`historyStart`/`hasOlder`/`historyRevision`);
 * older pages come from `olderMessages` as the user scrolls up. A changed revision (rewind/edit on the server) drops the
 * loaded pages; when new turns move the newest page forward, the gap between it and the loaded pages is filled.
 * 2.0.0-beta.60: the revision grows with EVERY transcript write (each turn), so it alone must not drop the pages the reader loaded
 * (the list shrank and jumped under them after every answer): they stay while the messages still line up (`olderStillValid`).
 */
export function useOlderHistory(view:ChatView|null){
  const [older,setOlder]=useState<TranscriptMessage[]>([]),[start,setStart]=useState(0),[more,setMore]=useState(true),[loading,setLoading]=useState(false);
  const owner=useRef<{sub:string|null;revision:number|undefined}>({sub:null,revision:undefined}),busy=useRef(false);
  const sub=view?.subChatId??null,revision=view?.historyRevision,newestStart=view?.historyStart;
  useEffect(()=>{
    const before=owner.current;
    if(before.sub===sub&&before.revision===revision)return;
    owner.current={sub,revision};
    if(before.sub===sub&&olderStillValid(older,start,view?.history??NO_MESSAGES,newestStart))return;
    setOlder([]);setMore(true);setStart(0);
  },[sub,revision]); // eslint-disable-line react-hooks/exhaustive-deps
  const fetchPage=useCallback(async(before:number,limit:number)=>{
    if(!sub)return null;
    try{const page=await bridge.olderMessages(sub,before,limit);if(owner.current.sub!==sub)return null;
      // The transcript moved on since the page on screen was read: read that page again (the loaded pages are kept, they are checked when it arrives).
      if(revision!==undefined&&page.revision!==revision){void bridge.refreshHistory().catch(()=>{});return null;}
      return page;}
    catch(failure){if(errorCode(failure)==='HISTORY_PAGING_UNAVAILABLE')setMore(false);return null;}
  },[sub,revision]);
  const canLoad=!!view?.hasOlder&&(older.length?more&&start>0:true);
  const loadOlder=useCallback(async()=>{
    if(busy.current||!canLoad||newestStart===undefined)return;
    busy.current=true;setLoading(true);
    try{const page=await fetchPage(older.length?start:newestStart,40);if(page){setOlder(previous=>[...page.messages,...previous]);setStart(page.start);setMore(page.hasMore);}}
    finally{busy.current=false;setLoading(false);}
  },[canLoad,fetchPage,older.length,start,newestStart]);
  // New turns moved the newest page forward: fetch the messages between the loaded pages and it. A compact page is cut by size
  // (CONTRACT C1), so walk back page by page until the gap is covered.
  useEffect(()=>{
    if(!older.length||newestStart===undefined||busy.current)return;
    const loadedEnd=start+older.length;
    if(newestStart<=loadedEnd)return;
    busy.current=true;
    void (async()=>{
      const got:TranscriptMessage[][]=[];let before=newestStart,covered=false;
      for(let guard=0;guard<20&&before>loadedEnd;guard++){
        const page=await fetchPage(before,Math.min(200,before-loadedEnd));
        if(!page)return;
        got.unshift(page.messages.slice(Math.max(0,loadedEnd-page.start)));
        if(page.start<=loadedEnd){covered=true;break;}
        if(!page.messages.length||page.start>=before)break;
        before=page.start;
      }
      // The walk did not reach the loaded pages (a hole): drop them, they are read again from the newest on scroll.
      if(!covered){setOlder([]);setStart(0);setMore(true);return;}
      const merged=got.flat();
      if(merged.length)setOlder(previous=>[...previous,...merged]);
    })().finally(()=>{busy.current=false;});
  },[newestStart,older.length,start,fetchPage]);
  const shown=view?.history??NO_MESSAGES;
  // The position of each message in the whole transcript (what `chats.getSubChatToolPart` wants as messageIndex).
  const indexes=useMemo(()=>{
    const map=new Map<string,number>();
    older.forEach((message,i)=>map.set(message.id,start+i));
    (view?.history??[]).forEach((message,i)=>{if(newestStart!==undefined)map.set(message.id,newestStart+i);});
    return map;
  },[older,start,view?.history,newestStart]);
  // Same array while neither page set changed: the message list (memoized rows, FlatList data) must not see a new array on every composer keystroke.
  const messages=useMemo(()=>{const ids=new Set(shown.map(message=>message.id));return [...older.filter(message=>!ids.has(message.id)),...shown];},[older,shown]);
  return {messages,loadOlder,loading,canLoad,indexes};
}
