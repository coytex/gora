import React,{useEffect,useState} from 'react';
import {ScrollView,StyleSheet,Text,View} from 'react-native';
import {Button,EmptyState,LockedNote,ScreenHeader,ui} from '../src/ui';
import {AutomationsList,EMPTY_TITLE,READ_ONLY_TEXT} from '../src/screens/automations/AutomationsScreen';
import {AutomationDetailView} from '../src/screens/automations/AutomationDetail';
import {TemplateSheet} from '../src/screens/automations/TemplateSheet';
import {toAutomations,toRuns,type Automation} from '../src/gora/automations';

const now=Date.now(),H=3600000,D=24*H,MSK='Europe/Moscow';
const raw=(over:Record<string,unknown>)=>({prompt:'Собери утреннюю сводку на сегодня: события в календаре, задачи и напоминания со сроком сегодня. Коротко, по пунктам.',target:{kind:'hub'},projectName:null,engine:{provider:null,model:null,effort:null},timeZone:MSK,delivery:{desktop:true,mobile:true},status:'active',pausedReason:null,maxRunsPerDay:24,running:false,webhook:null,...over});
export const FIXTURE:Automation[]=toAutomations([
  raw({id:'a1',name:'Утренняя сводка',trigger:{kind:'schedule',schedule:{kind:'daily',time:'07:30'}},nextRunAt:now+9*H,lastRunAt:now-15*H,lastStatus:'done'}),
  raw({id:'a2',name:'Отчёт за неделю',trigger:{kind:'schedule',schedule:{kind:'weekly',time:'17:00',days:[5]}},nextRunAt:now+3*D,lastRunAt:now-4*D,lastStatus:'failed'}),
  raw({id:'a3',name:'Проверка сайта',target:{kind:'project',projectId:'p1',chat:'single'},projectName:'Сайт студии',engine:{provider:'acp:claude-code',model:'sonnet',effort:null},trigger:{kind:'schedule',schedule:{kind:'hours',every:6,time:'08:00'}},running:true,nextRunAt:now+6*H,lastRunAt:now-6*H,lastStatus:'done'}),
  raw({id:'a4',name:'Новые файлы в папке',trigger:{kind:'file',folder:'/srv/files/inbox'},nextRunAt:null,lastRunAt:now-2*D,lastStatus:'done'}),
  raw({id:'a5',name:'Итоги дня',status:'paused',trigger:{kind:'schedule',schedule:{kind:'daily',time:'21:30'}},nextRunAt:null,lastRunAt:now-9*D,lastStatus:'done'}),
  raw({id:'a6',name:'Разбор входящих',status:'paused',pausedReason:{kind:'daily-cap',count:25},trigger:{kind:'webhook'},webhook:{set:true,hint:'x7kq'},nextRunAt:null,lastRunAt:now-3*H,lastStatus:'failed'}),
]);
const RUNS=toRuns([
  {id:'r1',automationId:'a1',reason:'schedule',status:'done',startedAt:now-15*H,finishedAt:now-15*H+95000,durationMs:95000,chatId:'c1',subChatId:null,projectId:null,result:'Сегодня две встречи: в 11:00 созвон с Иваном и в 15:30 запись к врачу. Дедлайн по смете в пятницу.'},
  {id:'r2',automationId:'a1',reason:'manual',status:'done',startedAt:now-2*D,finishedAt:now-2*D+41000,durationMs:41000,chatId:'c2',subChatId:null,projectId:null,result:'Встреч нет. Из задач: отправить смету, купить билеты.'},
  {id:'r3',automationId:'a1',reason:'schedule',status:'failed',startedAt:now-3*D,finishedAt:now-3*D+8000,durationMs:8000,chatId:null,subChatId:null,projectId:null,result:'Лимит модели закончился, запуск не состоялся.'},
  {id:'r4',automationId:'a1',reason:'catchup',status:'cancelled',startedAt:now-5*D,finishedAt:null,durationMs:null,chatId:null,subChatId:null,projectId:null,result:null},
]);
const noop=()=>{};
function Page({title,children,pad=false}:{title:string;children:React.ReactNode;pad?:boolean}){
  return <View style={ui.screen}><ScreenHeader title={title} back={noop}/><ScrollView contentContainerStyle={[{paddingBottom:40},pad&&{padding:16}]}>{children}</ScrollView></View>;
}
function Detail({item,canWrite,runs}:{item:Automation;canWrite:boolean;runs:typeof RUNS|null}){
  return <View style={ui.screen}><ScreenHeader title={item.name} back={noop}/><ScrollView contentContainerStyle={{paddingBottom:40}}>
    <AutomationDetailView item={item} runs={runs} now={now} canWrite={canWrite} active={item.status==='active'} busy={false} starting={false} onToggle={noop} onRunNow={noop} onDelete={noop} onOpenRun={noop}/>
  </ScrollView></View>;
}
function Sheeted({id,touched=false}:{id?:string;touched?:boolean}){
  const [open,setOpen]=useState(false);
  useEffect(()=>{const timer=setTimeout(()=>setOpen(true),300);return()=>clearTimeout(timer);},[]);
  return <Page title="Автоматизации" pad><Text style={ui.body}>Новая автоматизация открывается листом.</Text><View style={{marginTop:12}}><Button title="Создать из шаблона" onPress={()=>setOpen(true)}/></View>
    <TemplateSheet visible={open} onClose={()=>setOpen(false)} onCreated={noop} initialId={id} initialTouched={touched}/></Page>;
}
export function AutomationsKit({id}:{id:string}){
  switch(id){
    case 'kit-automations':return <Page title="Автоматизации"><AutomationsList items={FIXTURE} now={now} onOpen={noop}/></Page>;
    case 'kit-automations-empty':return <Page title="Автоматизации"><EmptyState icon="repeat" title={EMPTY_TITLE} hint="Агент будет сам делать задачу по расписанию. Начните с шаблона." actionLabel="Создать из шаблона" onAction={noop}/></Page>;
    case 'kit-automations-viewer':return <Page title="Автоматизации"><LockedNote text={READ_ONLY_TEXT}/><AutomationsList items={FIXTURE.slice(0,3)} now={now} onOpen={noop}/></Page>;
    case 'kit-automations-detail':return <Detail item={FIXTURE[0]!} canWrite runs={RUNS}/>;
    case 'kit-automations-detail-capped':return <Detail item={FIXTURE[5]!} canWrite runs={RUNS.slice(0,1)}/>;
    case 'kit-automations-detail-viewer':return <Detail item={FIXTURE[1]!} canWrite={false} runs={RUNS}/>;
    case 'kit-automations-templates':return <Sheeted/>;
    case 'kit-automations-form':return <Sheeted id="weeklyReport"/>;
    case 'kit-automations-form-error':return <Sheeted id="watchFolder" touched/>;
    default:return <Page title="Набор"><Text style={ui.body}>Нет такого примера.</Text></Page>;
  }
}
const s=StyleSheet.create({});void s;
