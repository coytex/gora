import React from 'react';
import {ScrollView,StyleSheet,Text,View} from 'react-native';
import {Sheet,ui} from '../src/ui';
import {AgentsSheet} from '../src/components/AgentsSheet';
import {HelperSteps,ToolLog} from '../src/components/ToolStep';
import {BackgroundSheet} from '../src/screens/project/BackgroundSheet';
import {TaskRunsContext} from '../src/gora/helper-steps';
import {stepsOf} from '../src/gora/tool-steps';
import {space} from '../src/theme';
import type {BackgroundRun,MessageDetail} from '../src/gora/contracts';
import type {ProjectOverview,ProjectTask} from '../src/gora/projects';

const noop=()=>{};
function Page({title,children}:{title:string;children:React.ReactNode}){
  return <View style={ui.screen}><Text style={[ui.title,s.title]}>{title}</Text><ScrollView contentContainerStyle={s.pad}>{children}</ScrollView></View>;
}
const task=(id:string,title:string,patch:Partial<ProjectTask>={}):ProjectTask=>({id,projectId:'p1',taskChatId:'tc-'+id,status:'running',provider:'claude-code',model:null,title,...patch} as ProjectTask);
const PROJECTS:ProjectOverview[]=[
  {id:'p1',name:'Сайт студии',path:'/srv/sites/studio',projectChatId:'pc-p1',tasks:[task('a','Собрать превью экранов'),task('b','Выбрать название',{status:'needs_input'})]},
];
const detail=(id:string,label:string,input:object,output?:unknown,state='output-available'):MessageDetail=>({id,kind:'tool',label,state:output===undefined?'input-available':state,part:0,text:[`Вход: ${JSON.stringify(input)}`,output===undefined?'':`Результат: ${JSON.stringify(output)}`].filter(Boolean).join('\n')});
const bg=(patch:Partial<BackgroundRun>={}):BackgroundRun=>({runId:'live',chatId:'pc-p1',provider:'kimi',model:'kimi-k2',effort:'high',agentName:'Проверяющий ссылки',title:'Проверка ссылок',status:'running',statusReason:null,startedAt:Date.now()-5*60000,finishedAt:null,currentTool:'Bash',outputTail:'Прогоняю тесты',...patch});

/** The kit screens of the helpers' step view (P2); data comes from preview/helper-fixtures.ts through the fixture server. */
export function HelperKit({id}:{id:string}){
  switch(id){
    case 'kit-helper-steps':case 'kit-helper-steps-done':case 'kit-helper-steps-gone':{
      const runId=id==='kit-helper-steps'?'live':id==='kit-helper-steps-done'?'done':'gone';
      return <Page title="Помощники"><Sheet visible onClose={noop} title="Проверка ссылок" subtitle={runId==='gone'?'Kimi · Kimi K2':'Kimi K2 · Глубоко'}><HelperSteps runId={runId}/></Sheet></Page>;
    }
    case 'kit-background-helper':
      return <Page title="Фоновые"><BackgroundSheet run={bg()} current={bg()} onClose={noop} canAct onChanged={noop}/></Page>;
    case 'kit-background-helper-done':
      return <Page title="Фоновые"><BackgroundSheet run={bg({runId:'done',status:'succeeded',finishedAt:Date.now()-60000,outputTail:null})} current={bg({runId:'done',status:'succeeded',finishedAt:Date.now()-60000,outputTail:null})} onClose={noop} canAct onChanged={noop}/></Page>;
    case 'kit-agents-helpers':{
      const now=Date.now();
      return <Page title="Главная"><AgentsSheet visible onClose={noop} projects={PROJECTS} runs={[]} headless={[]} canStop onAllTasks={noop} onOpenRow={noop}
        helpers={[{runId:'live',agentName:'Проверяющий ссылки',provider:'kimi',model:'kimi-k2',effort:'high',status:'running',startedAt:now-5*60000},{runId:'h2',provider:'claude-code',status:'running',startedAt:now-90000},{runId:'h3',agentName:'Сборщик',provider:'codex',status:'running',startedAt:now-40*60000}]}/></Page>;
    }
    case 'kit-task-step':{
      const steps=stepsOf([
        detail('t1','Task',{description:'Проверить ссылки на сайте',subagent_type:'general',idempotencyKey:'links-1',prompt:'Найди битые ссылки в шапке и подвале.'},'Нашёл одну битую ссылку и поправил.'),
        detail('t2','Task',{description:'Прогнать тесты',idempotencyKey:'tests-1'},'Все тесты прошли.'),
        detail('t3','Task',{description:'Свериться со справочником на сервере',idempotencyKey:'local-1'},undefined),
        detail('t4','Task',{description:'Старый запуск без ключа'},'Готово.'),
        detail('b1','Bash',{command:'git status',description:'Состояние репозитория'},{stdout:'clean',stderr:'',exitCode:0}),
      ],true);
      return <Page title="Беседа"><TaskRunsContext.Provider value={{chatId:'c1',subChatId:'s1'}}><ToolLog steps={steps}/></TaskRunsContext.Provider></Page>;
    }
    default:return <Page title="Набор"><Text style={ui.body}>Нет такого примера.</Text></Page>;
  }
}
const s=StyleSheet.create({title:{paddingHorizontal:space.lg,paddingTop:12},pad:{paddingHorizontal:space.lg,paddingVertical:space.md,gap:space.md}});
