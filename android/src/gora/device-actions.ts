import {useEffect,useRef,useState} from 'react';
import type {ChatView,MessageDetail} from './contracts';
import {invalidate} from '../api';
import {device} from './device';
import {resyncNotifications} from './life';
import type {DeviceCard} from './voice';
import {deviceReports} from './device-report-outbox';
import {currentAccount} from './account-now';

/**
 * 2.0.0-beta.5 assistant device actions (openspec/changes/add-assistant-device-actions/contract.md §2). The agent calls
 * `device_action` (Claude: `mcp__gora-life__device_action`); the phone runs it once per toolCallId — only for a run this phone
 * started in this chat (never history, never a run started on the desktop) — shows a chip and reports the outcome.
 */
export type DeviceChip={id:string;state:'running'|'ok'|'error'|'confirm';text:string;card?:DeviceCard;runId?:string|null};
/** contract-v2 ⚠ actions: the phone asks before acting; cancel reports «пользователь отменил». */
export type DeviceConfirm={id:string;title:string;lines:string[];primary:string;accept:()=>void;cancel:()=>void};
/** The native executor confirms ⚠ actions itself (AlertDialog); a JS sheet would ask twice. Kept for a richer sheet later. */
const CONFIRM:Record<string,(input:Record<string,unknown>)=>{title:string;lines:string[];primary:string}>={};
const ALIASES:Record<string,string>={set_alarm:'alarms.set',set_timer:'timers.set',dismiss_alarm:'alarms.dismiss'};
const DEVICE_ACTION=/(^|__)device_action$/;
const LIFE_TOOL=/(^|__)(reminders?|reminder_[a-z_]+|calendar_[a-z_]+|gora)$|reminder/i;
const PEOPLE_TOOL=/(^|__)people$|people_/i;
/** Hub `liabilities` (debts/cards/loans) and any finance tool: refresh the Finance screens (and the payment reminders it moved). */
const FINANCE_TOOL=/(^|__)liabilities$|finance/i;
const READY=/input-available|output-available|sent_to_device|result|complete|done/;

/**
 * Sub-chats where this phone sent a turn, with the RUN that turn started (A-04/B-13): only that run may act on the phone, for as long as it
 * is the current one — not for a fixed time after the send, and never a run started elsewhere (desktop, another device) in the same sub-chat.
 * Entries are per account (server+profile+device), so a switched account never inherits a right.
 */
export type SentTurn={at:number;runId:string|null};
/** A send whose run id was not known yet claims the first run that shows up within this long. */
export const CLAIM_WINDOW_MS=2*60000;
const sentFrom=new Map<string,SentTurn>();
const nowAccount=currentAccount;
const sentKey=(account:string,subChatId:string)=>`${account}|${subChatId}`;
export function markSent(subChatId:string|null|undefined,runId?:string|null){if(subChatId)sentFrom.set(sentKey(nowAccount(),subChatId),{at:Date.now(),runId:runId??null});}
/** Whether the run on screen is the one this phone started. A send without a known run id claims the first run that appears soon after it. */
export function claimRun(sent:SentTurn|undefined,viewRunId:string|null|undefined,now:number):{mine:boolean;sent:SentTurn|undefined}{
  if(!sent||!viewRunId)return {mine:false,sent};
  if(sent.runId)return {mine:sent.runId===viewRunId,sent};
  if(now-sent.at>CLAIM_WINDOW_MS)return {mine:false,sent};
  return {mine:true,sent:{...sent,runId:viewRunId}};
}
/** A detail that names its own run (newer servers) must belong to the run this phone started; absent: the current run's. */
export const detailBelongs=(detail:MessageDetail,runId:string)=>{const own=(detail as {runId?:unknown}).runId;return typeof own!=='string'||own===runId;};
const handled=new Set<string>();

function inputOf(detail:MessageDetail):Record<string,unknown>|null{
  const line=detail.text.split('\n').find(item=>item.startsWith('Вход:'));if(!line)return null;
  try{const value=JSON.parse(line.slice(5).trim()) as unknown;return value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;}catch{return null;}
}

export function useDeviceActions(view:ChatView|null):{chips:DeviceChip[];confirm:DeviceConfirm|null}{
  const [chips,setChips]=useState<DeviceChip[]>([]);
  const [confirms,setConfirms]=useState<DeviceConfirm[]>([]);
  const baseline=useRef<{sub:string|null;ids:Set<string>}>({sub:null,ids:new Set()});
  const sub=view?.subChatId??null;
  // Reports that could not be delivered are retried when a chat opens (the outbox also retries on its own timer and checks the connection).
  useEffect(()=>{void deviceReports.flush();},[]);
  useEffect(()=>{
    if(!view||!sub)return;
    // Everything already on screen when a chat opens is history: never executed, whatever its state.
    if(baseline.current.sub!==sub){
      const ids=new Set<string>();for(const message of view.history)for(const detail of message.details)ids.add(detail.id);
      for(const detail of view.details)ids.add(detail.id);
      baseline.current={sub,ids};setChips([]);setConfirms([]);return;
    }
    const account=nowAccount(),sendKey=sentKey(account,sub);
    const claim=claimRun(sentFrom.get(sendKey),view.runId,Date.now());
    if(claim.sent&&claim.sent!==sentFrom.get(sendKey))sentFrom.set(sendKey,claim.sent);
    const mine=claim.mine;
    let lifeTouched=false;
    for(const detail of view.details){
      const handledKey=`${account}|${detail.id}`;
      if(detail.kind!=='tool'||baseline.current.ids.has(detail.id)||handled.has(handledKey))continue;
      if(PEOPLE_TOOL.test(detail.label)&&/output-available|result|complete/.test(detail.state)){handled.add(handledKey);invalidate('people');continue;}
      if(FINANCE_TOOL.test(detail.label)&&/output-available|result|complete/.test(detail.state)){handled.add(handledKey);invalidate('finance');lifeTouched=true;continue;}
      if(LIFE_TOOL.test(detail.label)&&/output-available|result|complete/.test(detail.state)){handled.add(handledKey);lifeTouched=true;continue;}
      if(!DEVICE_ACTION.test(detail.label)||!mine||!READY.test(detail.state))continue;
      if(!view.runId||!detailBelongs(detail,view.runId))continue;
      const input=inputOf(detail);if(!input||typeof input.action!=='string')continue;
      handled.add(handledKey);
      const runId=view.runId,id=detail.id,action=ALIASES[input.action as string]??(input.action as string);
      // contract-v2: request/response — the agent waits for this report (with `result`), fire-and-forget actions are reported too.
      // B-06: the report is kept and retried (device-report-outbox.ts) instead of being lost with a dropped connection.
      const report=(ok:boolean,detailText:string,result?:unknown)=>{if(runId)void deviceReports.add({runId,toolCallId:id,action,ok,detail:detailText.slice(0,2000),...(result!==undefined?{result}:{})}).catch(()=>{});};
      const run=()=>{
        setChips(list=>[...list.filter(chip=>chip.id!==id),{id,state:'running',text:'Выполняю на телефоне…',runId}]);
        void device.action(input).then(outcome=>{
          setChips(list=>list.map(chip=>chip.id===id?{id,state:outcome.ok?'ok':'error',text:outcome.chip||outcome.detail,card:outcome.card,runId}:chip));
          report(outcome.ok,outcome.detail||outcome.chip||'',outcome.result);
        });
      };
      const ask=CONFIRM[action];
      if(ask){
        const text=ask(input);
        setChips(list=>[...list,{id,state:'confirm',text:text.title,runId}]);
        const close=()=>setConfirms(list=>list.filter(item=>item.id!==id));
        setConfirms(list=>[...list,{id,...text,
          accept:()=>{close();run();},
          cancel:()=>{close();setChips(list=>list.map(chip=>chip.id===id?{id,state:'error',text:'Отменено'}:chip));report(false,'пользователь отменил');}}]);
      } else run();
    }
    if(lifeTouched)void resyncNotifications().catch(()=>{});
  },[view,sub]);
  // Only the current turn's results: a new run starts with a clean strip (older chips belong to earlier answers).
  // view.runId is cleared when a run completes: remember the newest one seen.
  const lastRun=useRef<string|null>(null);if(view?.runId)lastRun.current=view.runId;
  return {chips:chips.filter(chip=>!chip.runId||chip.runId===lastRun.current),confirm:confirms[0]??null};
}
