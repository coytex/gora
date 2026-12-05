/** P2 agents and helpers: fictional activity of helpers and Task runs for the kit screens (`kit-helper-*`, `kit-task-step`, `kit-agents-helpers`). */
type Row=Record<string,unknown>;
const T=Date.now()-6*60000;
const ev=(seq:number,e:Row)=>({seq,at:T+seq*7000,...e});
const EVENTS=[
  ev(1,{type:'thinking-delta',text:'Нужно найти все ссылки в шапке и проверить, что они открываются.'}),
  ev(2,{type:'tool-start',toolCallId:'c1',toolName:'Glob'}),
  ev(3,{type:'tool-start',toolCallId:'c1',toolName:'Glob',input:{pattern:'src/**/*.tsx'}}),
  ev(4,{type:'tool-end',toolCallId:'c1',toolName:'Glob',output:{filenames:['src/Header.tsx','src/Footer.tsx','src/pages/Contacts.tsx'],truncated:false}}),
  ev(5,{type:'tool-start',toolCallId:'c2',toolName:'Read'}),
  ev(6,{type:'tool-start',toolCallId:'c2',toolName:'Read',input:{file_path:'/srv/sites/studio/src/Header.tsx'}}),
  ev(7,{type:'tool-end',toolCallId:'c2',toolName:'Read',output:'     1\texport function Header() {\n     2\t  return <nav>…</nav>;\n     3\t}'}),
  ev(8,{type:'tool-start',toolCallId:'c3',toolName:'Edit',input:{file_path:'src/Header.tsx',old_string:'href="/kontakty"',new_string:'href="/contacts"'}}),
  ev(9,{type:'tool-end',toolCallId:'c3',toolName:'Edit',output:{ok:true,path:'src/Header.tsx',replacements:1}}),
  ev(10,{type:'tool-start',toolCallId:'c4',toolName:'Bash'}),
  ev(11,{type:'tool-start',toolCallId:'c4',toolName:'Bash',input:{command:'npm run build',description:'Собрать сайт'}}),
  ev(12,{type:'tool-end',toolCallId:'c4',toolName:'Bash',output:{stdout:'vite v6 build\n✓ 42 modules transformed',stderr:'',exitCode:0}}),
  ev(13,{type:'tool-start',toolCallId:'c5',toolName:'Bash',input:{command:'npm test',description:'Прогнать тесты'}}),
];
const base={agentName:'Проверяющий ссылки',taskTitle:'Проверка ссылок',provider:'kimi',model:'kimi-k2',effort:'high'};
export const helperActivityFx=(runId:string):Row|null=>{
  if(runId==='gone')return null;
  if(runId==='done')return {runId,...base,status:'succeeded',finished:true,events:[...EVENTS.slice(0,12),ev(13,{type:'text-delta',text:'Нашёл одну битую ссылку в шапке («Контакты») и поправил адрес. Сайт собирается без ошибок.'})]};
  return {runId,...base,status:'running',finished:false,events:EVENTS};
};
export const TASK_RUNS_FX=[
  {runId:'tr1',taskKey:'links-1',provider:'kimi',model:'kimi-k2',effort:'high',startedAt:T},
  {runId:'tr2',taskKey:'tests-1',provider:'claude-code',model:'claude-sonnet-4-5',effort:null,startedAt:T+60000},
  {runId:'tr3',taskKey:'local-1',provider:'openai:7f3c2a10-5b1d-4e8a-9c3f-0123456789ab',model:'qwen3-8b',effort:null,startedAt:T+120000},
];
