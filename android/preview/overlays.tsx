import React,{useEffect} from 'react';
import {DeviceEventEmitter,View} from 'react-native';
import {SafeAreaProvider} from '../src/SafeArea';
import {ToastProvider} from '../src/ui';
import {AssistantRoot} from '../src/assistant/AssistantOverlay';
import {ShareRoot} from '../src/screens/files/ShareTarget';
import {VoiceMode} from '../src/screens/voice/VoiceMode';
import {MiniPlayer} from '../src/components/Player';
import type {ChatView} from '../src/gora/contracts';

export {OVERLAY_SCREENS} from './overlay-screens';

const at=(minutes:number)=>new Date(Date.now()-minutes*60000).toISOString();
const view=(history:ChatView['history'],extra:Partial<ChatView>={}):ChatView=>({chatId:'ch-hub',subChatId:'sub-hub',chatName:'Gora',chatKind:'hub',projectId:null,role:'hub',subChats:[],provider:null,model:null,canSend:true,unavailableReason:null,phase:'ready',pending:false,runId:null,streamText:'',history,historyTruncated:false,pendingMessage:null,details:[],problem:null,draft:null,transferActive:false,confirmedCreation:null,...extra});
const TURNS:ChatView['history']=[
  {id:'v1',role:'user',text:'Что у меня сегодня по задачам?',details:[],at:at(4)},
  {id:'v2',role:'assistant',text:'Сегодня три дела. Первое: ответить поставщику до обеда. Второе: проверить сборку мобильного приложения. Третье: оплатить аренду.<display>\n**Сегодня**\n\n- Ответить поставщику до 13:00\n- Проверить сборку мобильного приложения\n- Оплатить аренду до вечера\n</display>',details:[],at:at(3)},
  {id:'v3',role:'user',text:'Напомни про аренду в шесть вечера',details:[],at:at(2)},
  {id:'v4',role:'assistant',text:'Готово, напомню в 18:00.',details:[],at:at(1)},
];
const NEW=view([]);
const LESSON_LABEL={subChatId:'sub-lesson',language:'en',name:'Английский'};

function VoiceHost({id}:{id:string}){
  const empty=id==='overlay-voice'||/mic|speech|sendfail|noaccess|lesson/.test(id);
  const chat=empty?NEW:view(TURNS);
  const lesson=id==='overlay-voice-lesson'?LESSON_LABEL:undefined;
  return <SafeAreaProvider><ToastProvider><View style={{flex:1}}><VoiceMode view={chat} send={async()=>!/sendfail/.test(id)} onClose={()=>{}} lesson={lesson}/></View></ToastProvider></SafeAreaProvider>;
}

const queue=Array.from({length:12},(_,i)=>({id:`file:${i}`,title:['Разбор встречи с поставщиками','Идея для главной страницы','Голосовая заметка 14 ноября','Планы на неделю','Созвон по релизу','Список покупок'][i%6],artist:i%2?'Голосовая запись':null}));
function PlayerHost({id}:{id:string}){
  useEffect(()=>{
    const base={index:2,count:12,playing:true,buffering:false,ended:false,position:83000,duration:296000,buffered:150000,rate:1.25,repeat:'off',shuffle:false,id:'file:2',title:'Голосовая заметка 14 ноября',artist:'Голосовая запись',album:'Личные',queue};
    const state=id==='overlay-player-error'?{...base,playing:false,error:'Нет связи'}:id==='overlay-player-loading'?{...base,playing:false,buffering:true,position:0,duration:0,artist:null}:base;
    const timer=setTimeout(()=>DeviceEventEmitter.emit('playerState',JSON.stringify(state)),60);
    return()=>clearTimeout(timer);
  },[id]);
  return <SafeAreaProvider><ToastProvider><View style={{flex:1,justifyContent:'flex-end'}}><MiniPlayer/></View></ToastProvider></SafeAreaProvider>;
}

export function OverlayHost({id}:{id:string}){
  if(id.startsWith('overlay-assistant'))return <AssistantRoot/>;
  if(id.startsWith('overlay-share'))return <ShareRoot/>;
  if(id.startsWith('overlay-voice'))return <VoiceHost id={id}/>;
  return <PlayerHost id={id}/>;
}
