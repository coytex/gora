import {createContext,useContext,useMemo} from 'react';
import {ApiError} from '../src/gora/contracts/errors';
import type {ChatView,Chat,DraftImage,DraftView,EnrollmentInfo,MessageDetail,SessionView,TranscriptMessage} from '../src/gora/contracts/types';
import type {BridgeEvents,FormDraft,GoraBridge,PickedFile} from '../src/gora/contracts/native';
import {ERRORS_RU} from '../src/gora/errors-ru';
import {setAccessFetcher} from '../src/gora/device-access';
import {seedUpdateSignal} from '../src/gora/shell-state';
import {EMPTY_UPDATE} from '../src/gora/update';
import {DeviceEventEmitter,NativeModules} from 'react-native';
import {data,fixtureRpc,FX,type Hooks} from './fixtures';
import {fullPart,logHistoryFor} from './agent-log';
import {flowGalleryHistory,FLOW_QUESTION_STREAM,flowNotesHistory,flowQuestionDetails,flowQuestionHistory,flowScreen} from './chatflow-fixtures';
import {TX,registerTerminalSink,terminalStream} from './terminal-fixtures';
import {serverNative} from './server-native';
import {installPhoneNative} from './phone-native';

/** Chat files of the «Файлы от агента» fixture (contract C2): what `getAssetInfo` answers. */
type PreviewAsset={id:string;name:string;mime:string;size:number;kind:string};
const previewAssets:Record<string,PreviewAsset>={
  a1:{id:'a1',name:'Отчёт по релизу.md',mime:'text/markdown',size:4210,kind:'chat-file'},
  a2:{id:'a2',name:'Смета на работы.pdf',mime:'application/pdf',size:182400,kind:'chat-file'},
  a3:{id:'a3',name:'app-debug.apk',mime:'application/vnd.android.package-archive',size:48213000,kind:'chat-file'},
  shot0001:{id:'shot0001',name:'Главный экран.png',mime:'image/png',size:48213,kind:'chat-file'},
  shot0002:{id:'shot0002',name:'Экран после правки.png',mime:'image/png',size:51877,kind:'chat-file'},
  a4:{id:'a4',name:'Экспорт расходов за октябрь 2026, финальная версия для бухгалтерии.xlsx',mime:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',size:96120,kind:'chat-file'},
};
const REPORT_MD='# Отчёт по релизу\n\nСборка **2.0.0-beta.40** прошла проверки.\n\n| Проверка | Итог |\n|---|---|\n| typecheck | чисто |\n| jest | 60 из 60 |\n\n- длинные беседы открываются по частям\n- файлы от агента приходят карточками\n\n```\nnpm run typecheck\n```';

/** The file layer's native side, enough for the composer: pick → upload with progress (the second file fails once, to show retry). */
const failedOnce=new Set<string>();
const sentNames=new Map<string,string>();
const uploadEmit=(id:string,state:string,sent:number,size:number,extra:Record<string,unknown>={})=>DeviceEventEmitter.emit('filesUpload',JSON.stringify({id,name:sentNames.get(id)??id,dir:'',size,sent,state,error:null,entry:null,relativeDir:null,...extra}));
(NativeModules as Record<string,unknown>).GoraNative={
  filesThumb:async()=>'{}',
  filesPick:async(source:string)=>JSON.stringify(source==='camera'?[{id:'pk-cam',name:'IMG_20261117_0914.jpg',size:3400000,mime:'image/jpeg'}]
    :[{id:'pk1',name:'Скриншот ошибки.png',size:1840000,mime:'image/png'},{id:'pk2',name:'Выписка за октябрь.pdf',size:912000,mime:'application/pdf'}]),
  filesUpload:async(dir:string,idsJson:string)=>{
    (JSON.parse(idsJson) as string[]).forEach((id,index)=>{
      const name=id==='pk1'?'Скриншот ошибки.png':id==='pk2'?'Выписка за октябрь.pdf':'IMG_20261117_0914.jpg',size=id==='pk1'?1840000:id==='pk2'?912000:3400000;
      sentNames.set(id,name);
      [[.3,'uploading'],[.7,'uploading']].forEach(([share,state],step)=>setTimeout(()=>uploadEmit(id,state as string,size*(share as number),size),400*(step+1)+index*150));
      const fail=id==='pk2'&&!failedOnce.has(id);
      setTimeout(()=>{
        if(fail){failedOnce.add(id);uploadEmit(id,'failed',size*.7,size,{error:'Связь прервалась на загрузке'});}
        else uploadEmit(id,'done',size,size,{entry:{name,path:`${dir}/${name}`,kind:'file',size,mtimeMs:Date.now(),mime:null}});
      },1500+index*150);
    });
  },
  filesUploads:async()=>FX.transfers?JSON.stringify([{id:'u1',name:'Скан договора.pdf',dir:'library',size:4200000,sent:2650000,state:'uploading',error:null,entry:null,relativeDir:null},{id:'u2',name:'Фото с выезда.jpg',dir:'library',size:3100000,sent:2100000,state:'failed',error:'UPLOAD_INTERRUPTED',entry:null,relativeDir:null}]):'[]',filesUploadRetry:async(id:string)=>{setTimeout(()=>uploadEmit(id,'done',912000,912000,{entry:{name:'Выписка за октябрь.pdf',path:'workspaces/gora-mobile/Входящие/ch-files/Выписка за октябрь.pdf',kind:'file',size:912000,mtimeMs:Date.now(),mime:null}}),700);},
  filesUploadCancel:async()=>{},filesUploadForget:async()=>{},filesReleasePicks:async()=>{},filesOpen:async()=>true,filesShare:async()=>true,filesSaveToDevice:async()=>'file',filesSaveToGallery:async()=>'file.jpg',
  ...(new URLSearchParams(globalThis.location?.search??'').get('screen')==='chat-speaking'?{ttsSpeak:async(_text:string,utteranceId:string)=>{setTimeout(()=>DeviceEventEmitter.emit('ttsState',JSON.stringify({state:'speaking',utteranceId})),300);},ttsStop:async()=>{}}:{}),
  // Overlays of area D (preview/overlays.tsx): the share sheet's content, the assistant and voice mode's native side as fixtures.
  filesSharedIn:async()=>JSON.stringify(/^overlay-share-text/.test(scr)?[]:/^overlay-share-one/.test(scr)?[{id:'sh1',name:'Скриншот экрана 17.11.png',size:1840000,mime:'image/png'}]
    :/^overlay-share-many/.test(scr)?Array.from({length:120},(_,i)=>({id:`sh${i}`,name:`IMG_${1000+i}.jpg`,size:3400000,mime:'image/jpeg'}))
    :scr.startsWith('overlay-share')?[{id:'sh1',name:'Скриншот ошибки.png',size:1840000,mime:'image/png'},{id:'sh2',name:'Смета на работы.pdf',size:182400,mime:'application/pdf'},{id:'sh3',name:'Голосовая заметка.m4a',size:912000,mime:'audio/mp4'}]:[]),
  filesSharedText:async()=>/^overlay-share-text/.test(scr)?'Купить хлеб, молоко и сыр на выходные. Ещё не забыть заказать торт на субботу и позвонить маме.':null,
  filesCloseShare:async()=>{},filesCloseShareKeep:async()=>{},
  keyguardLocked:async()=>/^overlay-assistant-locked/.test(scr),dismissKeyguard:async()=>true,takeOpenRequest:async()=>null,
  assistScreenContext:async()=>JSON.stringify({screenshot:true,text:true}),assistAttachScreen:async()=>'',assistDiscardScreen:async()=>{},assistOpenGora:async()=>{},assistClose:async()=>{},openAssistant:async()=>{},
  assistSetVoiceMode:async()=>{},assistSetVoiceTurn:async()=>{},assistTakeLaunch:async()=>null,assistStopListening:async()=>{},assistFinishListening:async()=>{},
  assistListen:async()=>{voiceScenario();},assistListenWith:async()=>{voiceScenario();},
  pronunciationSet:async()=>{},pronunciationLesson:async()=>{},voiceAudioRoute:async()=>'speaker',voiceAudioSetRoute:async(route:string)=>route,playerCommand:async()=>null,
  addListener:()=>{},removeListeners:()=>{},
};
/** What the fixture recogniser does when voice mode starts listening: an error for the failure screens, a partial phrase otherwise. */
function voiceScenario(){
  const say=(value:Record<string,unknown>,delay=120)=>setTimeout(()=>DeviceEventEmitter.emit('assistVoice',JSON.stringify({text:'',level:0,...value})),delay);
  if(/^overlay-voice-mic/.test(scr)){say({state:'error',text:'MIC_PERMISSION_DENIED'});return;}
  if(/^overlay-voice-speech/.test(scr)){say({state:'error',text:'SPEECH_UNAVAILABLE'});return;}
  if(/^overlay-voice-sendfail/.test(scr)){say({state:'listening'});say({state:'final',text:'Напомни про аренду в шесть вечера'},500);return;}
  say({state:'listening'});
}

Object.assign(NativeModules.GoraNative as object,serverNative);

installPhoneNative();
export type {ChatView,SessionView};
/** Browser preview of src/native.ts: the same exports over an in-memory FixtureBridge (no tunnel, no server). */
type Listener=(payload:never)=>void;
const subs=new Map<string,Set<Listener>>();
function emit<K extends keyof BridgeEvents>(event:K,payload:BridgeEvents[K]){subs.get(event)?.forEach(listener=>(listener as (value:BridgeEvents[K])=>void)(payload));}
const wait=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
const query=new URLSearchParams(globalThis.location?.search??'');
const screenParam=query.get('screen');
const scr=screenParam||'';
const mode=query.get('state')||(scr.startsWith('pairing')?'pairing':scr.startsWith('reconnect')?(scr==='reconnect-lock'?'connected':'reconnect'):screenParam==='home-offline'||/offline/.test(screenParam??'')?'offline':screenParam==='home-server'||screenParam==='home-dot-warning'||/^(settings-problem|server-problem)/.test(screenParam??'')?'server':/^server-mismatch/.test(screenParam??'')?'newer':screenParam==='home-connecting'||/^overlay-[a-z]+-connecting/.test(scr)?'connecting':'connected');

// The avatar's accent dot: the browser has no native updater, so this fixture tells the shell that a newer build is waiting.
if(screenParam==='home-update')seedUpdateSignal({...EMPTY_UPDATE,state:'available',currentVersion:'2.0.0-beta.48',currentBuild:48,canInstall:true,available:{version:'2.0.0-beta.49',build:49,size:61000000,publishedAt:null,notesRu:['Новая оболочка: Главная, Чаты, Пространства, Сервисы'],notesEn:[]}});

// ---------- session ----------
const identity={serverId:'gora-srv-1',profileId:'demo',deviceId:'dev-pixel-8'};
const KEY='ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIPreviewFixtureKeyOnly0000000000000000 gora-phone';
let enrollments:EnrollmentInfo[]=mode==='pairing'?[]:mode==='reconnect'&&scr!=='reconnect-multi'?[{id:'enr1',server:'gora-srv-1',profile:'demo',device:'Pixel 8',active:true}]
  :/server-none|device-self-single|devices-empty/.test(screenParam??'')?[{id:'enr1',server:'gora-srv-1',profile:'demo',device:'dev-pixel-8',active:true,host:'203.0.113.10'}]
  :[{id:'enr1',server:'gora-srv-1',profile:'demo',device:'dev-pixel-8',active:true,host:'203.0.113.10'},{id:'enr2',server:'gora-home-srv',profile:'3fa2c1d0e7',device:'a91b02ef44',active:false,host:'gora-home.invalid'}];
const base=():SessionView=>({phase:'boot',busy:false,problem:null,notice:null,identity:null,serverLabel:'',enrollmentsCount:enrollments.length,activeEnrollmentId:enrollments.find(item=>item.active)?.id??null,publicKey:null,pendingEnrollmentKey:null,deviceSecure:!/nosecure/.test(scr),restoring:false});
const connected=():SessionView=>({...base(),phase:'connected',identity,serverLabel:`${identity.serverId} / ${identity.profileId}`,publicKey:KEY});
let session:SessionView=mode==='pairing'?{...base(),phase:'notEnrolled'}:mode==='reconnect'?{...base(),phase:'locked',serverLabel:`${identity.serverId} / ${identity.profileId}`,publicKey:KEY}
  :mode==='offline'?{...connected(),offline:true,problem:'NETWORK_UNCERTAIN'}:mode==='server'?{...connected(),problem:'TUNNEL_CLOSED'}:mode==='newer'?{...connected(),problem:'PROTOCOL_VERSION'}:mode==='connecting'?{...connected(),phase:'connecting',busy:true}:connected();
const setSession=(next:SessionView)=>{session=next;emit('sessionChanged',session);return session;};

// ---------- chat engine ----------
const iso=(minutesAgo:number)=>new Date(Date.now()-minutesAgo*60000).toISOString();
const FILES_CHAT='ch-files';
const filesHistory=(chatId:string):TranscriptMessage[]=>[
  {id:'f1',role:'user',text:'Собери отчёт по релизу и пришли файлы. Скриншот ошибки приложил.\n\n@[file:1|/srv/files/workspaces/app/Входящие/'+chatId+'/Скриншот ошибки.png]',details:[]},
  {id:'f2',role:'assistant',text:['Готово, отчёт собран. Файлы:','','[Отчёт по релизу.md](gora-asset://a1)','[Смета на работы.pdf](gora-asset://a2)','[app-debug.apk](gora-asset://a3)','[Экспорт расходов за октябрь 2026, финальная версия для бухгалтерии.xlsx](gora-asset://a4)','','Исходники отчёта лежат в `/srv/files/workspaces/app/docs/report.md`, а журнал сборки в /srv/files/workspaces/app/build/log-missing.txt.'].join('\n'),details:[]},
];
const ANSWER=['## Итоги проверки','','Я прошёл по экранам приложения и собрал замечания:','','- **Главная** — счётчики совпадают с сервером','- **Беседы** — сортировка по времени обновления','- **Файлы** — страницы открываются без задержки','','| Экран | Статус | Замечаний |','|---|---|---|','| Главная | готово | 0 |','| Проекты | готово | 2 |','| Беседы | в работе | 1 |','','Пример правки:','','```ts','export function greeting(hour: number): string {','  return hour < 12 ? \'Доброе утро\' : \'Добрый день\';','}','```','','![Скриншот главного экрана](gora-asset://shot0001)','','![Экран после правки](gora-asset://shot0002)'].join('\n');
const tool=(id:string,label:string,input:unknown,state='output-available'):MessageDetail=>({id,kind:'tool',label,text:`Вход: ${JSON.stringify(input)}${state==='output-available'?'\nВыход: готово':''}`,state});
const think=(id:string):MessageDetail=>({id,kind:'reasoning',label:'Размышление',text:'Сначала проверю текущее состояние экранов, затем соберу замечания по каждому разделу и предложу правки.',state:'done'});
const STEPS=[{at:300,done:300,make:(s:string)=>think('d-think'+s)},
  {at:700,done:1200,make:(s:string,state='output-available')=>tool('d-bash'+s,'Bash',{command:'bun run typecheck'},state)},
  {at:1300,done:1800,make:(s:string,state='output-available')=>tool('d-read'+s,'Read',{file_path:'src/screens/HomeScreen.tsx'},state)},
  {at:1900,done:2400,make:(s:string,state='output-available')=>tool('d-edit'+s,'Edit',{file_path:'src/screens/HomeScreen.tsx',old_string:'Добрый день',new_string:'Доброе утро'},state)}] as const;
const detailsAt=(elapsed:number,suffix:string)=>STEPS.filter(step=>elapsed>=step.at).map(step=>step.make(suffix,elapsed>=step.done?'output-available':'input-available'));

interface Run{start:number;user:TranscriptMessage|null;answer:string;timer:ReturnType<typeof setInterval>|null;boot:ReturnType<typeof setTimeout>|null}
interface ChatState{chat:Chat;history:TranscriptMessage[];draft:DraftView;phase:string;pending:boolean;pendingMessage:TranscriptMessage|null;runId:string|null;streamText:string;details:MessageDetail[];problem:string|null;provider:string;model:string;level?:string|null;ultra?:boolean;run:Run|null}
const states=new Map<string,ChatState>();
let current:ChatState|null=null,sequence=0,pickedImage=false;
const seq=()=>++sequence;
const hooks:Hooks={
  history:chatId=>states.get(chatId)?.history,
  pushUser:(chatId,text)=>{const state=ensure(chatId);state.history.push({id:'m-'+chatId+'-'+seq(),role:'user',text,details:[]});},
  cancelChat:chatId=>{const state=states.get(chatId);if(state)void cancelRun(state);},
};
function ensure(chatId:string):ChatState{
  let state=states.get(chatId);if(state)return state;
  const chat=data.chats.get(chatId);if(!chat)throw new ApiError('CHAT_NOT_FOUND','openChat');
  const task=data.tasks.find(item=>item.taskChatId===chatId);
  const prompt=chat.kind==='hub'?'Что у меня запланировано на эту неделю?':chat.kind==='project'?'Подготовь план релиза и распредели задачи между агентами.':chat.kind==='task'?`Задача: ${chat.name}.`:'Разбери заметки за неделю и предложи приоритеты.';
  const user:TranscriptMessage={id:`m-${chatId}-1`,role:'user',text:prompt,details:[]};
  const answer:TranscriptMessage={id:`m-${chatId}-2`,role:'assistant',text:ANSWER,details:STEPS.map(step=>step.make(chatId))};
  const question:TranscriptMessage={id:`m-${chatId}-2`,role:'assistant',text:'Нужно ваше решение: оставить прежний формат дат в списке бесед или перейти на относительный («5 мин назад»)? Отвечу, как только подтвердите.',details:[think(chatId)]};
  const history=scr==='secret-chip'&&chat.id==='ch-ideas'?[{id:'sc1',role:'user' as const,text:'Подключи OpenRouter, ключ: {{secret:OPENROUTER_API_KEY}}',details:[]},{id:'sc2',role:'assistant' as const,text:'Принял. Ключ лежит в хранилище, использую его по имени OPENROUTER_API_KEY.',details:[]}]:chat.id===FILES_CHAT?filesHistory(chatId):flowScreen(chat.id,scr)==='notes'?flowNotesHistory():flowScreen(chat.id,scr)==='gallery'?flowGalleryHistory():flowScreen(chat.id,scr)==='question'?flowQuestionHistory():logHistoryFor(chat.id)??(chat.id.startsWith('new-')?[]:task?.status==='running'?[user]:task?.status==='needs_input'?[user,question]:[user,answer]);
  state={chat,history,draft:{revision:'r0',message:'',context:null,images:[]},phase:'ready',pending:false,pendingMessage:null,runId:null,streamText:'',details:[],problem:null,
    provider:task?.provider??'claude-code',model:task?.model??'claude-sonnet-4-5',run:null};
  if(task?.status==='running'){state.phase='streaming';state.pending=true;state.runId='run-'+task.id;state.streamText=ANSWER.split('\n').slice(0,7).join('\n');state.details=detailsAt(1500,chatId);}
  // chat-question: the agent is still generating and waits for a pending AskUserQuestion
  if(flowScreen(chat.id,scr)==='question'){state.phase='streaming';state.pending=true;state.runId='run-flow-question';state.streamText=FLOW_QUESTION_STREAM;state.details=flowQuestionDetails();}
  states.set(chatId,state);return state;
}
const roleOf=(kind:string):ChatView['role']=>kind==='hub'?'hub':kind==='project'?'orchestrator':kind==='task'?'task':kind==='document'?'document':'workspace';
function view(state:ChatState):ChatView{
  const {chat}=state;
  return {chatId:chat.id,subChatId:'sub-'+chat.id,chatName:chat.name,chatKind:chat.kind??null,projectId:chat.projectId,role:roleOf(chat.kind??'workspace'),subChats:chat.id==='ch-ideas'?[{id:'sub-'+chat.id,name:'Основная'},{id:'sub-'+chat.id+'-1',name:'[1] Основная'},{id:'sub-'+chat.id+'-2',name:'Вариант без миграции'}]:[{id:'sub-'+chat.id,name:'Основная'}],
    provider:state.provider,model:state.model,level:state.level??null,ultra:!!state.ultra,canSend:true,unavailableReason:null,phase:state.phase,pending:state.pending,runId:state.runId,streamText:state.streamText,
    history:state.history,historyTruncated:false,historyStart:60,hasOlder:true,historyRevision:1,pendingMessage:state.pendingMessage,details:state.details,problem:screenParam==='chat-long'?'FRAME_TOO_LARGE' as ChatView['problem']:state.problem,draft:{...state.draft},transferActive:false,confirmedCreation:null};
}
const push=(state:ChatState)=>{if(current===state)emit('chatChanged',view(state));return view(state);};
const emptyView=():ChatView=>({chatId:null,subChatId:null,chatName:'',chatKind:null,projectId:null,role:'workspace',subChats:[],provider:null,model:null,canSend:false,unavailableReason:null,phase:'ready',pending:false,runId:null,streamText:'',history:[],historyTruncated:false,pendingMessage:null,details:[],problem:null,draft:null,transferActive:false,confirmedCreation:null});
const clearRun=(state:ChatState)=>{if(state.run?.timer)clearInterval(state.run.timer);if(state.run?.boot)clearTimeout(state.run.boot);state.run=null;};
function settle(state:ChatState,phase:string){
  state.phase=phase;state.pending=false;state.pendingMessage=null;state.runId=null;state.streamText='';state.details=[];clearRun(state);
}
function finish(state:ChatState){
  const run=state.run;if(!run)return;
  if(run.user)state.history.push(run.user);
  state.history.push({id:'m-'+state.chat.id+'-'+seq(),role:'assistant',text:run.answer,details:STEPS.map(step=>step.make('f'+seq()))});
  settle(state,'completed');push(state);
}
function startRun(state:ChatState,text:string):ChatView{
  const user:TranscriptMessage={id:'m-'+state.chat.id+'-'+seq(),role:'user',text,details:[]};
  const answer=`Принял: «${text}».\n\n${ANSWER}`;
  clearRun(state);
  state.run={start:Date.now(),user,answer,timer:null,boot:null};
  Object.assign(state,{phase:'sending',pending:true,pendingMessage:user,runId:'run-'+seq(),streamText:'',details:[]});
  state.chat.updatedAt=new Date().toISOString();
  state.run.boot=setTimeout(()=>{
    if(!state.run)return;state.phase='streaming';push(state);
    state.run.timer=setInterval(()=>{
      const run=state.run;if(!run)return;
      const elapsed=Date.now()-run.start;
      if(elapsed>=3000)return finish(state);
      state.streamText=run.answer.slice(0,Math.floor(run.answer.length*Math.max(0,elapsed-500)/2500));
      state.details=detailsAt(elapsed,'l');push(state);
    },60);
  },250);
  return push(state);
}
async function cancelRun(state:ChatState):Promise<ChatView>{
  if(!state.pending)return view(state);
  const run=state.run;
  state.phase='cancel-requested';push(state);
  if(run?.timer){clearInterval(run.timer);run.timer=null;}
  if(run?.boot){clearTimeout(run.boot);run.boot=null;}
  await wait(350);
  if(run?.user){state.history.push(run.user);if(state.streamText)state.history.push({id:'m-'+state.chat.id+'-'+seq(),role:'assistant',text:state.streamText,details:state.details});}
  settle(state,'cancelled');return push(state);
}
function needChat():ChatState{if(!current)throw new ApiError('CHAT_NOT_FOUND','getChat');return current;}
const draftOf=(state:ChatState):DraftView=>({...state.draft});
const touch=(state:ChatState,change:Partial<DraftView>)=>{state.draft={...state.draft,...change,revision:'r'+seq()};return draftOf(state);};

// ---------- bridge ----------
const forms=new Map<string,FormDraft>();
// «Чаты»: the pinned screen starts with a pinned project and a pinned conversation (gora/pins.ts keeps them in this vault).
if(screenParam==='chats-archived'||screenParam==='archived-projects')forms.set('ui:archived-projects:v1',{title:'',body:JSON.stringify({v:1,keys:['project:p4','project:p5']}),fields:{},intent:null});
if(screenParam==='chats-pinned')forms.set('ui:pins:v1',{title:'',body:JSON.stringify({v:1,keys:['project:p5','chat:ch-letter']}),fields:{},intent:null});
// «Превью»: what the pane remembered (window size, turned) for the cases that look at a tablet, a laptop or a turned window.
if(/^pv-(tablet|laptop|landscape)/.test(screenParam??''))forms.set('preview:state:p1',{title:'',body:JSON.stringify({size:/^pv-laptop/.test(screenParam??'')?'laptop':'tablet',landscape:/^pv-landscape/.test(screenParam??''),port:null,path:'/',versionChatId:null}),fields:{},intent:null});
// Drafts the screens of area D were asked to show (ОП-9): the text typed before the link was lost.
{
  const soon=Date.now()+3600e3,seed=(key:string,fields:Record<string,string>,body='')=>forms.set(key,{title:'',body,fields,intent:String(Date.now()-120000)});
  if(scr==='reminders-unsynced')forms.set('draft:reminder-unsynced:list',{title:'',body:JSON.stringify([{localId:'u1',title:'Позвонить маме',notes:'',dueAt:soon,recurrence:'none'},{localId:'u2',title:'Оплатить интернет',notes:'',dueAt:soon+86400e3,recurrence:'none'}]),fields:{},intent:'1'});
  if(scr==='reminders-draft')seed('draft:reminder:new',{title:'Купить подарок Ане',notes:'до пятницы',due:String(soon),repeat:'none'});
  if(scr==='spaces-draft')seed('draft:note:new',{},'Идея для поездки\nвзять палатку и карту');
  if(scr==='people-draft')seed('draft:person:new',{name:'Игорь Смирнов',relationship:'friend',importance:'2',phone:'',email:'',title:'',company:'',birthday:'',geography:'',bio:'',notes:'',tags:''});
}
const fixtureBridge:GoraBridge={
  constants:()=>({themePreference:((): 'system'|'light'|'dark'=>{try{const stored=globalThis.localStorage?.getItem('gora-theme');if(stored==='light'||stored==='dark'||stored==='system')return stored;}catch{/* private mode */}return 'system';})(),versionName:'2.0.0',versionCode:200,debug:true,deviceSecure:true}),
  on:(event,listener)=>{const group=subs.get(event)??new Set<Listener>();group.add(listener as Listener);subs.set(event,group);return()=>{group.delete(listener as Listener);};},
  getSession:async()=>session,
  // Paging fixture: 60 older demo messages before the loaded history, served 40 at a time.
  // Cut tool results of the agent-log fixture: the whole part, as chats.getSubChatToolPart would answer.
  toolPart:async(_subChatId,_messageIndex,partIndex)=>{await wait(400);const state=needChat();const detail=state.history.flatMap(message=>message.details).find(item=>item.kind==='tool'&&item.part===partIndex&&fullPart(item.id));const full=detail&&fullPart(detail.id);if(!full)throw new ApiError('TOOL_PART_NOT_FOUND','toolPart');return {detail:full,truncated:false};},
  olderMessages:async(_subChatId,before,limit)=>{await wait(500);const start=Math.max(0,before-limit);
    return {messages:Array.from({length:before-start},(_,i)=>({id:`older-${start+i}`,role:(start+i)%2?'assistant':'user',text:(start+i)%2?`Ответ ${start+i}: всё готово, детали в отчёте.`:`Сообщение ${start+i}`,details:[]})),start,hasMore:start>0,revision:1};},
  restore:async()=>{
    if(mode==='reconnect'||scr==='reconnect-lock'){
      // The reconnect screens of the preview: one scenario per screen id (offline loop, working for good, a cancelled prompt, a removed phone).
      if(scr==='reconnect-working'){setSession({...session,restoring:true});await wait(600000);}
      const code=scr==='reconnect-revoked'?'DEVICE_REVOKED_REMOVE_SSH_PUBLIC_KEY_WITH_OWNER':/^reconnect-(confirm|multi|nosecure|lock)$/.test(scr)?'UNLOCK_CANCELLED':'NETWORK_UNCERTAIN';
      setSession({...session,restoring:true});await wait(400);setSession({...session,restoring:false,problem:code});throw new ApiError(code,'restore');
    }
    return setSession(connected());
  },
  lock:async()=>{setSession({...base(),phase:'locked',serverLabel:session.serverLabel,publicKey:KEY});},
  onForeground:async()=>{},
  requestUnlock:async()=>true,
  openSecuritySettings:async()=>{},
  listEnrollments:async()=>enrollments.map(item=>({...item})),
  switchEnrollment:async id=>{if(screenParam==='server-switching')await wait(60000);enrollments=enrollments.map(item=>({...item,active:item.id===id}));return setSession(connected());},
  removeEnrollment:async id=>{enrollments=enrollments.filter(item=>item.id!==id);if(!enrollments.some(item=>item.active)&&enrollments[0])enrollments[0]={...enrollments[0],active:true};if(!enrollments.length)setSession({...base(),phase:'notEnrolled'});return enrollments.map(item=>({...item}));},
  generatePhoneKey:async wizardId=>{await wait(200);const pending={wizardId,keyId:'key-'+seq(),publicKey:KEY};setSession({...session,pendingEnrollmentKey:pending});return pending;},
  enroll:async()=>{await wait(500);enrollments=[{id:'enr1',server:identity.serverId,profile:identity.profileId,device:'Pixel 8',active:true}];return setSession(connected());},
  revokeDevice:async()=>{enrollments=[];return setSession({...base(),phase:'notEnrolled'});},
  pair:async()=>fixtureBridge.enroll({host:'gora.invalid',port:22,user:'gora',fingerprint:'SHA256:fixture',serverId:identity.serverId,profileId:identity.profileId},'000000','w','k'),
  scanPairingQr:async()=>{if(scr==='pairing-camera')throw new ApiError('PAIR_CAMERA_UNAVAILABLE','scan');return scr==='pairing-error'?'https://example.com/not-gora':null;},
  rpc:async(path,inputJson,_mutation)=>{await wait(60);if(path==='terminal.createOrAttach'&&TX.hold)await new Promise(()=>{});const result=fixtureRpc(path,inputJson?JSON.parse(inputJson):{},hooks);return result===undefined?'':JSON.stringify(result);},
  subscribe:async(path)=>{
    const id='sub-'+seq();
    if(path==='terminal.stream'){
      const plan=terminalStream();if(plan.refuse)throw plan.refuse;
      registerTerminalSink(data=>emit('subscriptionEvent',{id,data}));
      plan.events.forEach(event=>setTimeout(()=>{if(event.close)emit('subscriptionClosed',{id,code:event.close as never});else emit('subscriptionEvent',{id,data:event.data});},event.at));
    }
    return id;
  },

  unsubscribe:async()=>{},
  openHub:async()=>{const hub=[...data.chats.values()].find(chat=>chat.kind==='hub');if(!hub)return emptyView();current=ensure(hub.id);return view(current);},
  openChat:async(chatId,_sub,context)=>{current=ensure(chatId);if(context)current.draft={...current.draft,context};return view(current);},
  getChat:async()=>current?view(current):emptyView(),
  selectModel:async(provider,model,reasoning)=>{const state=needChat();state.provider=provider;state.model=model||'claude-sonnet-4-5';state.level=reasoning?.level??null;state.ultra=!!reasoning?.ultra;return push(state);},
  send:async()=>{
    const state=needChat();
    if(state.pending)throw new ApiError('PENDING_TURN_EXISTS','send');
    const text=state.draft.message.trim();if(!text&&!state.draft.images.length)throw new ApiError('INVALID_INPUT','send');
    state.draft={...state.draft,revision:'r'+seq(),message:'',images:[]};
    return startRun(state,text||'Посмотри на приложенное изображение.');
  },
  reconnect:async()=>needChat()&&view(needChat()),
  refreshHistory:async()=>needChat()&&view(needChat()),
  pause:async()=>view(needChat()),
  cancelRun:async()=>cancelRun(needChat()),
  editDraft:async text=>touch(needChat(),{message:text}),
  setDraftContext:async page=>touch(needChat(),{context:page}),
  deleteDraft:async()=>touch(needChat(),{message:'',context:null,images:[]}),
  removeImage:async sha=>{const state=needChat();return touch(state,{images:state.draft.images.filter(image=>image.sha256!==sha)});},
  pickChatImage:async():Promise<PickedFile|null>=>{pickedImage=true;return {name:'screenshot.png',mime:'image/png',size:48213};},
  attachPickedImage:async()=>{
    const state=needChat();if(!pickedImage)return view(state);pickedImage=false;
    const n=seq(),image:DraftImage={name:`screenshot-${n}.png`,mime:'image/png',size:48213,sha256:'sha'+n.toString(16).padStart(61,'0')};
    touch(state,{images:[...state.draft.images,image]});return push(state);
  },
  pickUpload:async()=>({name:'смета.pdf',mime:'application/pdf',size:182400}),
  uploadPicked:async()=>({assetId:'up'+seq()}),
  cancelTransfer:async()=>{},
  downloadAsset:async()=>true,
  fetchAssetImage:async (id,maxBytes)=>{
    // the full-size viewer asks with 8 MiB (the inline preview with 16): the failed and offline fixtures break only that one
    if(maxBytes===8*1024*1024&&screenParam==='viewer-failed')throw new ApiError('HTTP_500','fetchAssetImage');
    if(maxBytes===8*1024*1024&&screenParam==='viewer-offline')throw new ApiError('NETWORK_UNCERTAIN','fetchAssetImage');
    const hue=[...id].reduce((sum,char)=>sum+char.charCodeAt(0),0)*37%360;
    const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="360" height="720" viewBox="0 0 360 720"><rect width="360" height="720" rx="36" fill="rgb(16,19,23)"/><rect x="10" y="10" width="340" height="700" rx="28" fill="hsl(${hue},45%,96%)"/><rect x="28" y="40" width="120" height="14" rx="7" fill="hsl(${hue},40%,35%)"/><rect x="28" y="64" width="200" height="10" rx="5" fill="hsl(${hue},20%,70%)"/>`
      +[0,1,2,3].map(i=>`<rect x="28" y="${108+i*84}" width="304" height="68" rx="14" fill="white" stroke="hsl(${hue},25%,86%)"/><circle cx="62" cy="${142+i*84}" r="18" fill="hsl(${hue+i*20},55%,60%)"/><rect x="92" y="${126+i*84}" width="150" height="10" rx="5" fill="hsl(${hue},30%,30%)"/><rect x="92" y="${146+i*84}" width="100" height="8" rx="4" fill="hsl(${hue},15%,72%)"/>`).join('')
      +`<rect x="28" y="${460}" width="304" height="140" rx="14" fill="hsl(${hue},50%,90%)"/><rect x="28" y="640" width="304" height="46" rx="23" fill="hsl(${hue},60%,45%)"/></svg>`;
    // react-native-web percent-encodes the markup after `utf8,` itself: keep it raw and free of `#`.
    return {dataUri:'data:image/svg+xml;utf8,'+svg,width:360,height:720};
  },
  getAssetInfo:async id=>previewAssets[id]??{id,name:'Файл.bin',mime:'application/octet-stream',size:1048576,kind:'chat-file'},
  readAssetText:async id=>id==='a1'?{text:REPORT_MD,cut:false}:{text:'Дата;Категория;Сумма\n01.10.2026;Сервисы;1290,00\n03.10.2026;Транспорт;640,00',cut:false},
  readArtifactText:async()=>({text:'<h1>Артефакт</h1>',cut:false}),
  readFormDraft:async key=>forms.get(key)??null,
  writeFormDraft:async(key,draft)=>{forms.set(key,draft);},
  eraseFormDraft:async key=>{forms.delete(key);},
  copyText:async text=>{try{await globalThis.navigator?.clipboard?.writeText(text);}catch{/* no clipboard permission */}return true;},
  readClipboardText:async()=>{try{return await globalThis.navigator?.clipboard?.readText()??'';}catch{return 'npm run build';}},
  share:async()=>true,
  setThemePreference:async value=>{try{globalThis.localStorage?.setItem('gora-theme',value);}catch{/* private mode */}const url=new URL(globalThis.location.href);url.searchParams.delete('theme');globalThis.history.replaceState(null,'',url);globalThis.location.reload();},
  setCanvasColor:()=>{},
  reloadUi:()=>globalThis.location.reload(),
  haptic:()=>{},
  setSecureScreen:async()=>{},
  previewProxyOpen:async()=>{if(/^pv-proxy-error/.test(screenParam??''))throw new ApiError('TUNNEL_CLOSED','previewProxyOpen');return {base:'http://p-abcdefghijklmnopqrstuvwxyz.localhost:41234'};},
  previewProxyClose:async()=>{},previewClearData:async()=>{},previewSnapshot:async()=>({id:"snap",name:"Preview.png",size:1024,mime:"image/png"}),setOrientationMode:async()=>{},setImmersive:async()=>{},
  oauthLoopbackStart:async()=>{throw new ApiError('RPC_ERROR','oauthLoopbackStart');},
  oauthLoopbackWait:async()=>null,
  oauthLoopbackStop:async()=>{},
};

// ---------- the exports of src/native.ts ----------
// D43: the lock screen of the preview: the session is live for a moment, then Gora locks itself (the same call as «Заблокировать сейчас»).
if(scr==='reconnect-lock')setTimeout(()=>{void fixtureBridge.lock();},900);
export function getBridge():GoraBridge{return fixtureBridge;}
export const bridge:GoraBridge=fixtureBridge;
export function appVersion():{name:string;code:number}{return {name:'2.0.0',code:200};}
export const Native={
  copyText:(text:string)=>bridge.copyText(text),
  share:(text:string)=>bridge.share(text),
  setThemePreference:(value:string)=>bridge.setThemePreference(value as 'system'|'light'|'dark').then(()=>true),
  reloadUi:()=>bridge.reloadUi(),
  haptic:(kind:'confirm'|'toggle'|'longPress'|'reject')=>{try{bridge.haptic(kind);}catch{/* preview */}},
  setSecureScreen:(_enabled:boolean)=>{},
  oauthLoopbackStart:()=>bridge.oauthLoopbackStart(),
  oauthLoopbackWait:(timeoutMs:number)=>bridge.oauthLoopbackWait(timeoutMs),
  oauthLoopbackStop:()=>{void bridge.oauthLoopbackStop();},
};
export const AccountContext=createContext('');
export function parsePath(path:string):{procedure:string;input:unknown}{
  const at=path.indexOf('?');
  if(at<0)return {procedure:path,input:{}};
  return {procedure:path.slice(0,at),input:JSON.parse(path.slice(at+1))};
}
export function rpcPath(procedure:string,input?:unknown):string{return input===undefined?procedure:`${procedure}?${JSON.stringify(input)}`;}
export async function call<T>(procedure:string,input:unknown={},mutation=false):Promise<T>{
  const text=await bridge.rpc(procedure,JSON.stringify(input??{}),mutation);
  if(text===''||text==null)return null as T;
  try{return JSON.parse(text) as T;}catch{throw new ApiError('DECODE_INVALID_JSON',procedure);}
}
setAccessFetcher(()=>call('runtime.whoami'));
export function useCrm(){const account=useContext(AccountContext);return useMemo(()=>({
  account,
  request:async<T,>(path:string,method='GET',body?:unknown):Promise<T>=>{
    if(method==='GET'){const {procedure,input}=parsePath(path);return call<T>(procedure,input,false);}
    return call<T>(path,body??{},true);
  },
  getCache:async(_key:string):Promise<string|null>=>null,
  setCache:async(_key:string,_value:string):Promise<boolean>=>true,
}),[account]);}
export function errorCode(error:unknown):string{
  if(error instanceof ApiError)return error.code;
  const code=(error as {code?:unknown}|null)?.code;
  if(typeof code==='string'&&code)return code;
  const message=(error as {message?:unknown}|null)?.message;
  if(typeof message==='string'&&/^[A-Z_]{2,80}$/.test(message))return message;
  return 'RPC_ERROR';
}
export function errorText(error:unknown):string{
  const code=typeof error==='string'?error:errorCode(error);
  if(code==='RPC_ERROR'&&error instanceof Error&&error.message&&!/^[A-Z_]+$/.test(error.message))return error.message;
  const text=ERRORS_RU[code]??(code.startsWith('DECODE_')?ERRORS_RU.DECODE:undefined)??ERRORS_RU.fallback;
  return text.replace('{code}',code);
}
export function serverMessage(error:unknown):string|null{
  const message=(error as {message?:unknown}|null)?.message;
  return typeof message==='string'&&/[А-Яа-яЁё]/.test(message)&&message.trim().length<=400?message.trim():null;
}
export function failureText(error:unknown):string{return serverMessage(error)??errorText(error);}
export const OFFLINE=['NETWORK_UNCERTAIN','STREAM_CLOSED','TUNNEL_CLOSED','CONNECTION_KEY_OR_STORAGE_FAILED'];
export const DENIED=['UNAUTHORIZED','FORBIDDEN','SERVER_PROFILE_MISMATCH','DEVICE_MISMATCH','IDENTITY_UNVERIFIED','PROTOCOL_VERSION','DEVICE_REVOKED_REMOVE_SSH_PUBLIC_KEY_WITH_OWNER'];
/** Preview has no tunnel: the reviver is accepted and calls run once. */
export function setTunnelReviver(_fn:()=>Promise<boolean>){}
export function reviveTunnel():Promise<boolean|string>{return Promise.resolve(true);}
export const unlockPending=()=>false;
export async function withTunnel<T>(run:()=>Promise<T>,_mutation=false):Promise<T>{return run();}
