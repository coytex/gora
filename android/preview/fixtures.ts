import {ApiError} from '../src/gora/contracts/errors';
import type {Chat,TranscriptMessage} from '../src/gora/contracts/types';
import {LOG_CHATS} from './agent-log';
import {helperActivityFx,TASK_RUNS_FX} from './helper-fixtures';
import {gitHandlers} from './git-fixtures';
import {previewCase, previewHandlers} from './preview-fixtures';
import {TX,terminalHandlers} from './terminal-fixtures';
import {settingsHandlers} from './settings-fixtures';
import {serverHandlers} from './server-fixtures';
import {extensionHandlers} from './extensions-fixtures';
import {phoneHandlers} from './phone-fixtures';

/** Fictional Russian data in the shapes the server routers return (ISO dates, integer cents, integer goal values). Domains use .invalid. */
/* eslint-disable @typescript-eslint/no-explicit-any */
type Row=Record<string,any>;
export interface Hooks{history(chatId:string):TranscriptMessage[]|undefined;pushUser(chatId:string,text:string):void;cancelChat(chatId:string):void}
const minutes=(n:number)=>new Date(Date.now()-n*60000).toISOString();
const ms=(days:number,hours=0)=>Date.now()+days*86400000+hours*3600000;
const day=(n:number)=>new Date(ms(n)).toISOString();
let counter=100;const id=(prefix:string)=>`${prefix}${++counter}`;

const projects:Row[]=[
  {id:'p1',name:'Gora Mobile',path:'/srv/files/workspaces/app'},
  {id:'p2',name:'Сайт студии',path:'/srv/projects/studio-site'},
  {id:'p3',name:'Личный бюджет',path:'/srv/projects/home-budget'},
  {id:'p4',name:'Game Studio',path:'/srv/projects/game-studio'},
  {id:'p5',name:'Исследования',path:'/srv/projects/research'},
];
const task=(n:number,projectId:string,status:string,title:string,extra:Row={}):Row=>({id:'t'+n,projectId,taskChatId:'tc'+n,taskSubChatId:'sub-tc'+n,status,provider:n%3===0?'codex':'claude-code',model:n%3===0?'gpt-5-codex':n%2?'claude-sonnet-4-5':'claude-opus-4-1',title,
  execution:{activeRunIds:status==='running'?['run-t'+n]:[],lastActivityAt:minutes(status==='stalled'?95:3)},brief:{goal:title+' — довести до рабочего состояния и проверить на устройстве.'},report:null,lastError:null,createdAt:minutes(300+n*20),updatedAt:minutes(n*7),...extra});
const tasks:Row[]=[
  task(1,'p1','running','Собрать превью экранов для QA'),
  task(2,'p1','needs_input','Переименовать «Беседы» в «Чаты»?'),
  task(3,'p2','queued','Обновить главную страницу сайта'),
  task(4,'p2','stalled','Подключить форму заявок'),
  task(5,'p3','done','Свести расходы за сентябрь',{report:{summary:'Сведено 42 операции: расходы 118 400 ₽, доходы 210 000 ₽. Категории «Продукты» и «Транспорт» превышают лимит.'}}),
  task(6,'p4','failed','Починить сборку арены',{lastError:'Сборка завершилась с ошибкой: не найден модуль physics-core.'}),
  task(7,'p5','cancelled','Сравнить подходы к синхронизации'),
  // 2.0.0-beta.40 tasks-ux: a busier project (current step, results, a failure, a task that waits with the server's reason)
  task(8,'p1','done','Обновить экран «Проекты»: вкладка «Агенты»',{report:{summary:'Добавлен переключатель «Проекты | Агенты», список «Работают сейчас» и счётчик задач в строке проекта. Проверено на 360 × 800.'},execution:{activeRunIds:[],lastActivityAt:minutes(42)}}),
  task(9,'p1','failed','Собрать релизный APK',{lastError:'Gradle: не найден keystore для подписи релиза.',execution:{activeRunIds:[],lastActivityAt:minutes(75)}}),
  task(10,'p1','done','Починить прокрутку чата после возврата из задачи',{report:{summary:'Позиция списка сохраняется: возврат в чат проекта больше не открывает его заново.'},execution:{activeRunIds:[],lastActivityAt:minutes(130)}}),
  task(11,'p2','running','Проверить ссылки на сайте студии',{execution:{activeRunIds:['run-t11'],lastActivityAt:minutes(1),currentStep:'Проверяет страницу «Контакты»: 14 из 38 ссылок'}}),
  task(12,'p1','needs_input','Выбрать название для вкладки «Агенты»',{attention:{kind:'needs_input',reason:'ждёт ответа владельца: «Агенты» или «Работа»?',since:Date.now()-600000,error:null,modelUnavailable:false},execution:{activeRunIds:[],lastActivityAt:minutes(12)}}),
];
const chats=new Map<string,Chat>();
const addChat=(chat:Chat)=>chats.set(chat.id,chat);
addChat({id:'ch-hub',name:'Gora',projectId:null,kind:'hub',updatedAt:minutes(2),archivedAt:null});
projects.forEach((p,i)=>addChat({id:'pc-'+p.id,name:p.name,projectId:p.id,kind:'project',updatedAt:minutes(15+i*140),archivedAt:null}));
tasks.forEach(t=>addChat({id:t.taskChatId,name:t.title,projectId:t.projectId,kind:'task',updatedAt:minutes(10+t.id.slice(1)*35),archivedAt:null}));
addChat({id:'ch-files',name:'Файлы от агента',projectId:'p1',kind:'workspace',updatedAt:minutes(1),archivedAt:null});
LOG_CHATS.forEach(addChat);
addChat({id:'ch-ws1',name:'Разбор недели',projectId:'p5',kind:'workspace',updatedAt:minutes(2600),archivedAt:null});
// «Чаты» (stream chat): conversations of several projects, one answering now, one with a long name.
addChat({id:'ch-ideas',name:'Идеи для релиза',projectId:'p1',kind:'workspace',updatedAt:minutes(180),archivedAt:null});
addChat({id:'ch-run',name:'Сравнить тарифы хостинга и выбрать вариант на год вперёд с учётом резервного копирования',projectId:'p3',kind:'workspace',updatedAt:minutes(1),archivedAt:null,running:true} as Chat);
addChat({id:'ch-letter',name:'Черновик письма клиенту',projectId:'p2',kind:'workspace',updatedAt:minutes(600),archivedAt:null});
const archived:Chat[]=[
  {id:'ch-old',name:'Старый черновик плана',projectId:'p2',kind:'workspace',updatedAt:minutes(20000),archivedAt:minutes(9000)},
  {id:'ch-old2',name:'Обзор конкурентов',projectId:'p5',kind:'workspace',updatedAt:minutes(30000),archivedAt:minutes(14000)},
  {id:'ch-old3',name:'Идеи для названия',projectId:'p1',kind:'workspace',updatedAt:minutes(50000),archivedAt:minutes(30000)},
];
/** Git branches of the fixture projects: Gora Mobile is a repository with many branches (the chips get a search), the others are plain folders. */
const GIT_BRANCHES=['main','feature/chats-list','feature/create-sheet','fix/archive-undo','release/2.0','docs/readme','refactor/pins','chore/deps','experiment/dock','hotfix/toast'];
const gitBranches=(path:string)=>path===projects[0].path
  ?{current:'main',defaultBranch:'main',local:GIT_BRANCHES.slice(0,7).map((branch,i)=>({branch,lastCommitDate:1700000000000-i*86400000})),remote:GIT_BRANCHES,checkedOutBranches:{}}
  :{current:'',defaultBranch:'main',local:[],remote:[],checkedOutBranches:{}};
const projectOf=(projectId:string|null)=>{const p=projects.find(item=>item.id===projectId);return p?{id:p.id,name:p.name,path:p.path}:null;};
const projectChat=(projectId:string)=>'pc-'+projectId;
// ---------- what the screen id asks for (preview/main.tsx lists them): how much waits, whether agents work, which role ----------
const params=new URLSearchParams(globalThis.location?.search??'');
const screenId=params.get('screen')||'home';
/** wait: how many tasks need the owner (0, 1, 3 or all five) and, with 9, an approval, a decision and two reminders too; agents: false turns running and queued tasks into done ones. */
export const FX={bare:/^overlay-[a-z]+-noaccess/.test(screenId),failed:/^overlay-share-failed/.test(screenId),wait:/^home-empty/.test(screenId)?0:/^home-one/.test(screenId)?1:/^home-three/.test(screenId)?3:9,agents:!/^home-empty/.test(screenId),viewer:params.get('role')==='viewer'||/viewer/.test(screenId),closed:/closed|^project-noaccess/.test(screenId),none:/^services-none/.test(screenId),memory:/^memory-empty/.test(screenId)?'empty':/^memory-error/.test(screenId)?'error':'list',narrow:params.get('w')==='320',spaces:/^spaces-empty/.test(screenId)?'empty':'list',transfers:/^files-(folder-)?transfers/.test(screenId),trash:/^space-trash-empty/.test(screenId)?'empty':'list',chats:/^doc-chats-empty/.test(screenId)?'empty':'list'};
/** Screens of «Чаты»: no conversations at all, the list fails, offline, a role without chats, an empty archive. */
const CHATS_FX={empty:/^chats-empty/.test(screenId),error:/^chats-error/.test(screenId),offline:/^chats-offline/.test(screenId),noAccess:/^chats-noaccess/.test(screenId),archiveEmpty:/^archive-empty/.test(screenId)};
/** The project screens (stream «project»): which case a screen id asks for. */
export const PX={nofolder:/^project-nofolder/.test(screenId),nogit:/^project-nogit/.test(screenId),bg:/^project-(bg|tasks-bg)/.test(screenId),emptyTasks:/^project-tasks-empty/.test(screenId),
  mcp:/^project-mcp-missing/.test(screenId)?'missing':/^project-mcp-empty/.test(screenId)?'empty':/^project-mcp-error/.test(screenId)?'error':'ok',
  plan:/^project-(hub|plan)/.test(screenId)||screenId==='project-five',goal:/^project-goal-none/.test(screenId)?'none':/^project-goal-inspecting/.test(screenId)?'inspecting':/^project-goal-clear/.test(screenId)?'clear':'ready',
  results:/^project-results-empty/.test(screenId)?'empty':/^project-results-auto/.test(screenId)?'auto':'cards',schema:/schema/.test(screenId),busyDelete:/delete-busy/.test(screenId)};
const ATTENTION=['t2','t12','t4','t6','t9'];
const shaped=(t:Row):Row=>{
  const at=ATTENTION.indexOf(t.id);
  if(at>=0&&at>=FX.wait)return {...t,status:'done',attention:null,lastError:null,execution:{...t.execution,activeRunIds:[]}};
  if(!FX.agents&&['running','queued'].includes(t.status))return {...t,status:'done',execution:{...t.execution,activeRunIds:[]}};
  return t;
};
const queuedFx=():Row[]=>PX.bg?[task(13,'p1','queued','Собрать релизный APK ещё раз',{execution:{activeRunIds:[],lastActivityAt:minutes(2)}})]:[];
const tasksOf=(projectId:string)=>PX.emptyTasks&&projectId==='p1'?[]:[...tasks,...queuedFx()].filter(t=>t.projectId===projectId).map(shaped);
const overview=()=>projects.map(p=>({...p,projectChatId:projectChat(p.id),tasks:tasksOf(p.id)}));
const question=(n:number,projectId:string,projectName:string,what:string,placeholder:string,where:string):Row=>({kind:'question',id:'need'+n,projectId,projectName,chatId:'pc-'+projectId,chatName:'Чат проекта',what,placeholder,where,createdAt:Date.now()-n*3600000,blocks:n===1?2:0});
const resultCard=(n:number,projectId:string,projectName:string,chatName:string,summary:string,extra:Row={}):Row=>({kind:'result',id:'card'+n,projectId,projectName,chatId:'ch-r'+n,chatName,summary,createdAt:Date.now()-n*5400000,files:3,added:42,removed:11,sizes:['phone'],shotsAt:1,shotsFailed:false,state:'waiting',madeUp:[],madeUpPending:0,blocks:0,...extra});
/** The agents' decisions: the A02 page shows five (two projects, so the chips are there); Главная with many rows adds an approval and a few decisions; the quiet variants none. */
let waitingCalls=0;
const waitingFx=():Row[]=>{
  // `waiting-empty`: the first two answers (the shell and Главная) still list the decisions so the row can be tapped; the page itself then finds none.
  if(/empty/.test(screenId)&&++waitingCalls>2)return [];
  if(FX.wait<9&&!/^waiting/.test(screenId))return [];
  if(/^project/.test(screenId))return [question(1,'p1','Gora Mobile','Как назвать вкладку со списком агентов: «Агенты» или «Работают»?','Агенты','вкладка проекта'),resultCard(2,'p1','Gora Mobile','Обновить экран «Проекты»','Добавлен переключатель и счётчик задач в строке проекта.'),resultCard(4,'p1','Gora Mobile','Тёмная тема для чата','Контраст пузырей поправлен, тёмная тема не режет глаза.')];
  const rows=[question(1,'p1','Gora Mobile','Как назвать вкладку со списком агентов: «Агенты» или «Работают»?','Агенты','вкладка проекта'),question(2,'p2','Сайт студии','Какой телефон поставить в шапке сайта?','+7 000 000-00-00','шапка, справа'),
    resultCard(1,'p2','Сайт студии','Переписать шапку сайта','Поправил шапку: логотип слева, меню справа, на телефоне меню прячется в кнопку.',{madeUp:[{key:'phone',kind:'phone',value:'+7 000 000-00-00',label:'Телефон',where:'шапка, справа',source:'scanned'}],madeUpPending:1}),
    resultCard(2,'p1','Gora Mobile','Обновить экран «Проекты»','Добавлен переключатель и счётчик задач в строке проекта.'),resultCard(3,'p2','Сайт студии','Подключить форму заявок','Форма отправляет заявку на почту, поля проверяются на месте.')];
  return /^waiting/.test(screenId)?[...rows,{kind:'approval',id:'ap1',projectId:'p1',projectName:'Gora Mobile',chatId:'tc1',chatName:'Собрать превью экранов',tool:'Bash',createdAt:Date.now()-7200000}]:[{kind:'approval',id:'ap1',projectId:'p1',projectName:'Gora Mobile',chatId:'tc1',chatName:'Собрать превью экранов',tool:'Bash',createdAt:Date.now()-7200000},rows[0],rows[2]];
};
const reminderRows=():Row[]=>FX.wait>=9?[{id:'rm1',title:'Позвонить в студию про макеты',notes:'',dueAt:new Date(Date.now()-5400000).toISOString(),status:'open',source:'user'},{id:'rm2',title:'Оплатить хостинг',notes:'',dueAt:(()=>{const d=new Date();d.setHours(23,30,0,0);return d.toISOString();})(),status:'open',source:'user'}]:[];

// ---------- providers ----------
const catalog={providers:[
  {id:'claude-code',label:'Claude Code',available:true,stale:false,modelSource:'cli',supportsProviderDefault:true,models:[{id:'claude-sonnet-4-5',name:'Claude Sonnet 4.5'},{id:'claude-opus-4-1',name:'Claude Opus 4.1'}]},
  {id:'codex',label:'Codex',available:true,stale:false,modelSource:'cli',supportsProviderDefault:true,models:[{id:'gpt-5-codex',name:'GPT-5 Codex'}]},
]};
let defaults:Row|null={provider:'claude-code',model:'claude-sonnet-4-5',revision:3,updatedAt:Date.now()-86400000};

// ---------- diary ----------
const spaces:Row[]=[
  {id:'diary-default',name:'Дневник',description:'Личные заметки и мысли',instructions:''},
  {id:'sp-kb',name:'База знаний Gora',description:'Архитектура, решения, запросы',instructions:'Пиши кратко.'},
];
const folders:Row[]=[
  {id:'f1',spaceId:'diary-default',name:'2026',parentId:null,revision:1},
  {id:'f2',spaceId:'diary-default',name:'Идеи',parentId:null,revision:1},
  {id:'f3',spaceId:'sp-kb',name:'Архитектура',parentId:null,revision:1},
  {id:'f4',spaceId:'sp-kb',name:'Рецепты запросов',parentId:null,revision:2},
];
const entry=(eid:string,spaceId:string,title:string,md:string,folderId:string|null,age:number,parentId:string|null=null):Row=>({id:eid,spaceId,title,markdown:md,contentMarkdown:md,content:md,revision:2,folderId,parentId,createdAt:minutes(age+600),updatedAt:minutes(age),isPinned:0});
const entries:Row[]=[
  entry('e1','diary-default','Планы на неделю','# Планы на неделю\n\n- Закончить превью экранов\n- Проверить тёмную тему\n- Позвонить в студию\n\n> Главное — не распыляться.',null,60),
  entry('e2','diary-default','Скриншот с телефона','# Скриншот с телефона\n\nГлавный экран после правок:\n\n![Главный экран](gora-asset://shot0001)\n\nЗамечания:\n\n1. Заголовок слишком плотный\n2. Нужен отступ у карточек',null,180),
  entry('e6','diary-default','Итоги года','# Итоги года\n\nСделано много, впереди релиз.','f1',4000),
  entry('e3','diary-default','Идея: голосовые заметки','# Голосовые заметки\n\nДиктовать мысли и получать краткое резюме.',  'f2',2900),
  entry('e4','sp-kb','Схема синхронизации','# Схема синхронизации\n\n| Слой | Хранилище |\n|---|---|\n| Телефон | кэш в памяти |\n| Сервер | SQLite |\n\n```sql\nSELECT * FROM chats ORDER BY updated_at DESC;\n```','f3',320),
  entry('e5','sp-kb','Рецепт: отчёт по проекту','Попроси агента составить отчёт: цель, шаги, результат, риски.','f4',5000),
];
entries.find(e=>e.id==='e3')!.isPinned=1;
const assets:Row[]=[{id:'shot0001',name:'screen-home.png',mime:'image/png',size:48213,sha256:'a'.repeat(64),external:false,ownerType:'diary-entry',ownerId:'e2'}];

// ---------- boards ----------
const boards:Row[]=[
  {id:'b1',title:'Gora Mobile 2.0',description:'Дорожная карта приложения',position:0,kind:'local',revision:3,createdAt:day(-30),updatedAt:day(-1)},
  {id:'b2',title:'Личные дела',description:'',position:1,kind:'local',revision:1,createdAt:day(-60),updatedAt:day(-5)},
];
const columns:Row[]=[
  {id:'c1',boardId:'b1',title:'Бэклог',position:0,revision:1},{id:'c2',boardId:'b1',title:'В работе',position:1,revision:1},{id:'c3',boardId:'b1',title:'Готово',position:2,revision:1},
  {id:'c4',boardId:'b2',title:'Сегодня',position:0,revision:1},{id:'c5',boardId:'b2',title:'На неделе',position:1,revision:1},
];
const btask=(tid:string,boardId:string,columnId:string,title:string,position:number,dueDays:number|null,completed=false,description=''):Row=>({id:tid,boardId,columnId,title,description,position,dueDate:dueDays===null?null:day(dueDays),due:dueDays===null?null:ms(dueDays),completed,revision:1,conflict:0,createdAt:day(-20),updatedAt:day(-1)});
const btasks:Row[]=[
  btask('bt1','b1','c1','Экран «Финансы»: диаграмма расходов',0,3,false,'Круговая диаграмма по категориям'),
  btask('bt2','b1','c1','Поддержка планшетов',1,null),
  btask('bt3','b1','c2','Превью экранов для QA',0,-2,false,'Просрочено: нужно закончить до релиза'),
  btask('bt4','b1','c2','Тёмная тема для чата',1,1),
  btask('bt5','b1','c3','Экран подключения',0,-6,true),
  btask('bt6','b2','c4','Оплатить интернет',0,-1,false),
  btask('bt7','b2','c4','Записаться к врачу',1,0),
  btask('bt8','b2','c5','Разобрать антресоль',0,6),
];

// ---------- goals / habits / finance ----------
const goals:Row[]=[
  {id:'g1',title:'Выпустить Gora Mobile 2.0',description:'Релиз в закрытый канал',targetValue:20,currentValue:14,unit:'экранов',deadline:day(12),status:'active',color:null,createdAt:day(-40),updatedAt:day(-1)},
  {id:'g2',title:'Накопить на отпуск',description:null,targetValue:300000,currentValue:182500,unit:'₽',deadline:day(75),status:'active',color:null,createdAt:day(-90),updatedAt:day(-3)},
  {id:'g3',title:'Прочитать 12 книг',description:'По одной в месяц',targetValue:12,currentValue:5,unit:'книг',deadline:day(-10),status:'active',color:null,createdAt:day(-300),updatedAt:day(-8)},
  {id:'g4',title:'Бегать 3 раза в неделю',description:null,targetValue:null,currentValue:0,unit:null,deadline:null,status:'paused',color:null,createdAt:day(-120),updatedAt:day(-30)},
  {id:'g5',title:'Переехать на новый сервер',description:null,targetValue:1,currentValue:1,unit:null,deadline:day(-40),status:'done',color:null,createdAt:day(-150),updatedAt:day(-45)},
];
const habits:Row[]=[
  {id:'h1',name:'Зарядка',type:'good',frequency:'daily',isActive:1,schedule:'[0,1,2,3,4,5,6]',completed:true},
  {id:'h2',name:'Чтение 30 минут',type:'good',frequency:'daily',isActive:1,schedule:'[1,2,3,4,5]',completed:false},
];
const accounts:Row[]=[
  {id:'a1',name:'Основная карта',currency:'RUB',balance:18432050,createdAt:day(-300),updatedAt:day(-1)},
  {id:'a2',name:'Накопления',currency:'RUB',balance:52000000,createdAt:day(-300),updatedAt:day(-9)},
];
const tx=(n:number,accountId:string,type:string,amount:number,category:string,note:string,daysAgo:number):Row=>({id:'x'+n,accountId,type,amount,category,note,date:day(-daysAgo),createdAt:day(-daysAgo),updatedAt:day(-daysAgo)});
const transactions:Row[]=[
  tx(1,'a1','income',21000000,'Зарплата','Сентябрь',2),tx(2,'a1','expense',184050,'Продукты','Супермаркет у дома',0),tx(3,'a1','expense',64000,'Транспорт','Такси',1),
  tx(4,'a1','expense',129000,'Сервисы','Хостинг и домены',3),tx(5,'a1','expense',350000,'Кафе','Ужин с командой',4),tx(6,'a2','income',5000000,'Накопления','Пополнение',9),
  tx(7,'a1','expense',89900,'Здоровье','Аптека',6),tx(8,'a1','income',1500000,'Фриланс','Правки по сайту',7),tx(9,'a1','expense',240000,'Дом','Интернет и коммунальные',8),tx(10,'a1','expense',45000,'Подписки','Музыка',10),
];

const people:Row[]=[{id:'pe1',name:'Анна Смирнова',relationship:'work',email:'anna@example.invalid',phone:'',notes:'',followUp:null}];
const personalities:Row[]=[{id:'cm1',name:'Деловой',systemPrompt:'Отвечай кратко и по делу.'}];
const memories:Row[]=[
  {id:'mem1',title:'Стиль ответов',content:'Пользователь любит краткие ответы.',kind:'note',importance:2,tags:'стиль, ответы',updatedAt:minutes(300),edgeCount:0},
  {id:'mem2',title:'Не ест глютен',content:'Анна Петрова: аллергия, учитывать при выборе места.\n\nЕсли в меню нет безглютенового, лучше предложить другое место.',kind:'fact',importance:3,tags:'еда, Анна',updatedAt:minutes(2000),edgeCount:2,sourceKind:'chat',sourceId:'ch-ws1'},
  {id:'mem3',title:'Релиз в пятницу',content:'Сборка 2.0.0 должна выйти до конца недели.',kind:'project',importance:5,updatedAt:minutes(120),edgeCount:1},
  {id:'mem4',title:'Анна Петрова',content:'Коллега и подруга. День рождения 12 марта.',kind:'person',importance:4,updatedAt:minutes(900),edgeCount:1},
  {id:'mem5',title:'Поездка в Сочи',content:'Летом 2023: море, горы, канатная дорога.',kind:'memory',importance:1,updatedAt:minutes(9000),edgeCount:0},
  {id:'mem6',title:'Фрагмент: архитектура.pdf',content:'Первая глава о синхронизации.',kind:'source',updatedAt:minutes(9500)},
];

const page=(rows:Row[],i:Row)=>{const from=i.offset??0;return rows.slice(from,i.limit?from+i.limit:undefined);};
const must=<T,>(row:T|undefined,code:string):T=>{if(!row)throw new ApiError(code);return row;};
const taskReportMessages=(chatId:string,hooks:Hooks)=>(hooks.history(chatId)??[]).map(m=>({id:m.id,role:m.role,parts:[...m.details.filter(d=>d.kind==='tool').map(d=>({type:'tool-'+d.label,toolCallId:d.id,state:d.state,input:{}})),{type:'text',text:m.text}]}));
const taskStatus=(t:Row,status:string)=>{t.status=status;t.updatedAt=new Date().toISOString();if(status!=='running')t.execution={...t.execution,activeRunIds:[]};};
const stamp=()=>new Date().toISOString();

const PLAN_TEXT='# План: пять сегментов проекта\n\nСначала ряд сегментов, потом страницы.\n\n## Шаги\n\n1. Ряд из пяти иконок с точками\n2. Задачи: Ждут вас, Работают, Фоновые, Готово\n3. Хаб «Проект»: Результаты, План, Цель, MCP\n4. Настройки проекта с удалением\n\n## Риски\n\n- Узкий экран 320 dp\n- Крупный шрифт';
const mcpServers=()=>[
  {ref:{engine:'claude',origin:'__global__',name:'blender'},source:'builtin',transport:'stdio',status:'connected',statusSource:'none',toolsCount:14,readOnly:true},
  {ref:{engine:'claude',origin:'__global__',name:'github'},source:'global',transport:'http',status:'needs-auth',statusSource:'none',toolsCount:null},
  {ref:{engine:'claude',origin:'/srv/files/workspaces/app',name:'postgres'},source:'project',projectName:'Gora Mobile',transport:'stdio',status:'connected',statusSource:'none',toolsCount:6},
  {ref:{engine:'codex',origin:'plugin:superpowers',name:'browser'},source:'plugin',pluginName:'Superpowers',transport:'stdio',status:'failed',statusSource:'session',toolsCount:0,statusDetail:'timeout'},
];
const bgRuns=()=>PX.bg?[
  {runId:'br1',chatId:'pc-p1',provider:'claude-code',model:'claude-sonnet-4-5',effort:null,agentName:'Проверяющий ссылки',title:'Проверка ссылок',status:'running',statusReason:null,startedAt:Date.now()-2*60000,finishedAt:null,currentTool:'Read',outputTail:null},
  {runId:'br2',chatId:'pc-p1',provider:'codex',model:'gpt-6-luna',effort:'xhigh',agentName:'Сборщик',title:'Сборка превью',status:'succeeded',statusReason:null,startedAt:Date.now()-9*60000,finishedAt:Date.now()-4*60000,currentTool:null,outputTail:null},
  {runId:'br3',chatId:'pc-p1',provider:'claude-code',agentName:null,title:'npm run dev',kind:'shell',command:'npm run dev -- --host 127.0.0.1',taskId:'bash1',status:'running',statusReason:null,startedAt:Date.now()-4*60000,finishedAt:null,currentTool:null,outputTail:'VITE v8.3.2 ready in 312 ms\n  Local: http://127.0.0.1:5173/'},
]:[];
const goalBoard=():Row=>{
  const base={goal:'Довести приложение до релиза: превью, тёмная тема, проверка на 320 dp',chatId:'pc-p1',questions:[] as Row[],answered:true,items:[] as Row[],total:0,done:0,needYou:0,working:0,startable:0};
  if(PX.goal==='none')return {...base,goal:'',phase:'none'};
  if(PX.goal==='inspecting')return {...base,phase:'inspecting'};
  if(PX.goal==='clear')return {...base,phase:'clear',total:3,done:3,items:[{id:'i1',title:'Превью экранов',why:'',state:'done',chatId:'tc8',chatName:'Превью экранов',cardId:null,waitsFor:[],problem:false}]};
  return {...base,phase:'ready',answered:false,total:4,done:1,needYou:2,working:1,startable:1,
    questions:[{id:'q1',label:'Какой домен у сайта релиза?',hint:'Без http, например example.invalid',field:null,answer:''},{id:'q2',label:'Есть ли готовый логотип?',hint:'',field:null,answer:''}],
    items:[{id:'i1',title:'Экран «Проект»: пять сегментов',why:'Сейчас переключатель из двух вкладок',state:'working',chatId:'tc1',chatName:'Собрать превью экранов',cardId:null,waitsFor:[],problem:false},
      {id:'i2',title:'Тёмная тема для чата',why:'Пузыри режут глаз ночью',state:'you',chatId:'tc2',chatName:'Тёмная тема',cardId:'card4',waitsFor:[],problem:false},
      {id:'i3',title:'Проверка на 320 dp',why:'Узкий экран обрезает кнопки',state:'you',chatId:'tc9',chatName:'Проверка',cardId:null,waitsFor:['Экран «Проект»: пять сегментов'],problem:true},
      {id:'i4',title:'Релизная сборка',why:'',state:'waiting',chatId:null,chatName:'',cardId:null,waitsFor:['Проверка на 320 dp'],problem:false}]};
};
/** A project that adds finished work by itself: one card per state (in the site, taken back, not yet, an overlap, unsaved edits). */
const autoFeed=():Row=>{
  const card=(id:string,chatName:string,summary:string,extra:Row):Row=>({id,chatId:'ch-'+id,chatName,projectId:'p1',createdAt:Date.now()-3600000,summary,files:4,added:120,removed:18,state:'waiting',sizes:[],overlaps:[],shotsAt:0,shotsFailed:false,retaking:false,madeUp:[],madeUpPending:0,...extra});
  return {autoApply:true,live:[],questions:[],cards:[
    card('a2','Корзина: выбор доставки','Добавлен выбор доставки и пересчёт суммы.',{}),
    card('a3','Админка: ступени цен','Ступени цен в карточке товара.',{applyError:{code:'conflict',conflicts:['apps/web/src/App.tsx','apps/web/src/api/hooks.ts'],at:Date.now()-60000,agentAsked:true}}),
    card('a4','Инфостраницы','Страницы «Доставка» и «Оплата».',{applyError:{code:'main-dirty',conflicts:[],at:Date.now()-60000,agentAsked:false}}),
    card('a1','Оптовый магазин: сведение','Магазин собран: лендинг с hero, каталог, корзина, оформление заказа.',{state:'accepted',applied:{at:Date.now()-600000,auto:true},includes:Array.from({length:19},(_,i)=>({chatId:'t'+i,chatName:'Задача '+i}))}),
    card('a5','Новая иконка проекта','Иконка в шапке.',{state:'rejected',undoneAt:Date.now()-7200000}),
  ]};
};
const resultsFeed=():Row=>PX.results==='auto'?autoFeed():PX.results==='empty'?{cards:[],live:[],questions:[]}:{
  cards:[
    {id:'card2',chatId:'ch-r2',chatName:'Обновить экран «Проекты»',projectId:'p1',createdAt:Date.now()-5400000,summary:'Добавлен переключатель и счётчик задач в строке проекта.',files:3,added:42,removed:11,state:'waiting',sizes:['phone'],overlaps:[{cardId:'card4',chatId:'ch-r4',chatName:'Тёмная тема для чата'}],shotsAt:1,shotsFailed:false,retaking:false,madeUp:[],madeUpPending:0},
    {id:'card4',chatId:'ch-r4',chatName:'Тёмная тема для чата',projectId:'p1',createdAt:Date.now()-9000000,summary:'Контраст пузырей поправлен.',files:5,added:80,removed:20,state:'waiting',sizes:['phone'],overlaps:[],shotsAt:1,shotsFailed:false,retaking:false,
      madeUp:[{key:'phone',kind:'phone',value:'+7 000 000-00-00',label:'Телефон',where:'шапка, справа',source:'scan'},{key:'year',kind:'year',value:'2019',label:'Год основания',where:'подвал',source:'scan'}],madeUpPending:2},
    {id:'card5',chatId:'ch-r5',chatName:'Починить прокрутку чата',projectId:'p1',createdAt:Date.now()-90000000,summary:'',files:1,added:4,removed:2,state:'accepted',sizes:[],overlaps:[],shotsAt:0,shotsFailed:false,retaking:false,madeUp:[],madeUpPending:0},
    {id:'card6',chatId:'ch-r6',chatName:'Новая иконка проекта',projectId:'p1',createdAt:Date.now()-120000000,summary:'',files:2,added:9,removed:1,state:'rejected',sizes:[],overlaps:[],shotsAt:0,shotsFailed:false,retaking:false,madeUp:[],madeUpPending:0}],
  live:[],questions:[{id:'need1',chatId:'pc-p1',chatName:'Чат проекта',what:'Нужен телефон для подвала',placeholder:'+7 000 000-00-00',where:'страница «Контакты»',createdAt:Date.now()-3600000},{id:'need2',chatId:'pc-p1',chatName:'Чат проекта',what:'Нужен адрес студии',placeholder:'[адрес]',where:'подвал',createdAt:Date.now()-7200000}]};
const passportFx=():Row=>({name:'Gora Mobile',address:'',phone:'+7 000 000-00-00',hours:'Пн–Пт 10:00–19:00',links:'',tone:'Спокойный, без восклицательных знаков',about:'Приложение для работы с агентами с телефона.',extra:'',updatedAt:Date.now()-86400000,
  ...(PX.schema?{schema:{fields:[{key:'name',label:'Название'},{key:'phone',label:'Телефон'},{key:'hours',label:'Часы работы'},{key:'tone',label:'Тон текстов'},{key:'about',label:'О проекте'}]}}:{})});
/** procedure → handler; mutations change the in-memory arrays above. */
const handlers:Record<string,(i:Row,h:Hooks)=>unknown>={
  ...settingsHandlers,
  ...extensionHandlers,
  ...serverHandlers,
  ...phoneHandlers,
  'runtime.whoami':()=>({identity:{kind:'device',deviceId:'dev-pixel-8'},serverId:'gora-srv-1',profileId:'demo',protocolVersion:2,leaseEpoch:7,...(FX.bare?{role:{preset:'custom',areas:{}}}:FX.viewer?{role:{preset:'viewer'}}:FX.none?{role:{preset:'custom',areas:{chats:'full',projects:'full'}}}:/^chats-noaccess/.test(screenId)?{role:{preset:'custom',areas:{files:'read'}}}:/^composer-attach-none/.test(screenId)?{role:{preset:'custom',areas:{chats:'full',files:'none'}}}:FX.closed||/^composer-attach-readonly/.test(screenId)?{role:{preset:'custom',areas:{chats:'full',files:'read'}}}:TX.read?{role:{preset:'custom',areas:{chats:'full',projects:'full',files:'full',terminal:'read'}}}:/readonly/.test(screenId)?{role:{preset:'custom',areas:{chats:'full',projects:'read',settings:'read',devices:'read',mac:'read'}}}:/oldserver/.test(screenId)?{role:{preset:'custom',areas:{chats:'full',projects:'read',settings:'read'}}}:{})}),
  'waiting.list':()=>({items:waitingFx(),blocked:0}),
  'reminders.list':()=>reminderRows(),
  'subagents.runActivity':i=>helperActivityFx(String(i.runId)),
  'subagents.taskRuns':()=>TASK_RUNS_FX,
  'subagents.activeRuns':()=>FX.agents?[{id:'helper-1',projectId:'p1',status:'running'}]:[],
  'projectOrchestrator.undismissTask':()=>({ok:true}),
  'waiting.hideResults':i=>({ok:true,hidden:(i.cardIds??[]).length}),
  'waiting.unhideResults':()=>({ok:true,hidden:0}),
  'runtime.revokeDevice':()=>({ok:true}),
  'previewVersion.reopen':()=>({ok:true}),
  'results.picture':(i)=>({url:'data:image/svg+xml;utf8,'+`<svg xmlns="http://www.w3.org/2000/svg" width="195" height="410" viewBox="0 0 195 410"><rect width="195" height="410" fill="${i.kind==='before'?'rgb(233,233,236)':'rgb(223,230,255)'}"/><rect x="14" y="40" width="167" height="36" rx="8" fill="white"/><rect x="14" y="92" width="167" height="120" rx="8" fill="white"/></svg>`}),
  'projects.list':()=>CHATS_FX.empty?[]:projects.map(({id:pid,name,path})=>({id:pid,name,path})),
  'chats.list':i=>{if(FX.failed)throw new ApiError('NETWORK_UNCERTAIN','chats.list');if(CHATS_FX.error)throw new ApiError('HTTP_500','chats.list');if(CHATS_FX.offline)throw new ApiError('NETWORK_UNCERTAIN','chats.list');return CHATS_FX.empty?[]:[...chats.values()].filter(c=>!i.projectId||c.projectId===i.projectId).sort((a,b)=>String(b.updatedAt).localeCompare(String(a.updatedAt)));},
  'chats.listArchived':i=>CHATS_FX.archiveEmpty?[]:archived.filter(c=>!i.projectId||c.projectId===i.projectId),
  // Fake vault for the «Секреты» screens (names and tails only, like the real server).
  'secrets.list':()=>[
    {id:'sec1',scope:'project',projectId:'p1',name:'OPENROUTER_API_KEY',last4:'b1a0',createdAt:minutes(60*24*9),updatedAt:minutes(60*24*9),lastUsedAt:minutes(60*20)},
    {id:'sec2',scope:'global',projectId:null,name:'GITHUB_TOKEN',last4:'hJ6',createdAt:minutes(60*24*30),updatedAt:minutes(60*24*12),lastUsedAt:minutes(60*24*3)},
    {id:'sec3',scope:'project',projectId:'p5',name:'ANTHROPIC_API_KEY',last4:'dHf1',createdAt:minutes(60*24*4),updatedAt:minutes(60*24*4),lastUsedAt:null},
  ],
  'chats.get':i=>{const c=chats.get(i.id)??archived.find(a=>a.id===i.id);return c?{...c,subChats:c.id==='ch-ideas'?[{id:'sub-'+c.id,name:'Основная'},{id:'sub-'+c.id+'-1',name:'[1] Основная'},{id:'sub-'+c.id+'-2',name:'Вариант без миграции'}]:[{id:'sub-'+c.id,name:'Основная'}],project:projectOf(c.projectId)}:null;},
  'chats.getMeta':i=>({id:i.chatId,subChats:[{id:'sub-'+i.chatId,mode:'agent',updatedAt:new Date().toISOString()},{id:'sub-'+i.chatId+'-1',mode:'plan',updatedAt:new Date(Date.now()-86400000).toISOString()},{id:'sub-'+i.chatId+'-2',mode:'agent',updatedAt:new Date(Date.now()-3*86400000).toISOString()}]}),
  'englishLesson.state':()=>({language:'en',level:{label:'B1'},target:'I like this city.',session:{plan:[{sound:'θ',words:['think','thin'],status:'done'},{sound:'ð',words:['this','that'],status:'now',phrase:'I like this city.'},{sound:'w',words:['water'],status:'later'}]},history:[]}),
  'projects.get':i=>{const p=projects.find(item=>item.id===i.id);return p?{id:p.id,name:p.name,path:p.path,gitRemoteUrl:p.id==='p1'?'https://git.invalid/gora-mobile.git':null,iconAssetId:p.id==='p1'?'shot0001':null}:null;},
  'projects.missingPaths':()=>({ids:PX.nofolder?['p1']:[]}),
  'projects.rename':i=>{const p=must(projects.find(item=>item.id===i.id),'ITEM_NOT_FOUND');p.name=i.name;return p;},
  'projects.removeIcon':()=>({ok:true}),
  'projects.deletePlan':i=>[{id:i.ids[0],name:projects.find(p=>p.id===i.ids[0])?.name??'',path:'/srv',folder:{state:'trash',path:'/srv',drivePath:'/d'},worktrees:[],busy:PX.busyDelete?{tasks:['Собрать превью экранов'],chats:[]}:{tasks:[],chats:[]}}],
  'projects.delete':i=>{const at=projects.findIndex(p=>p.id===i.id);if(at>=0)projects.splice(at,1);return {ok:true};},
  'changes.getStatus':()=>{if(PX.nogit||PX.nofolder)throw new ApiError('RPC_ERROR','changes.getStatus');return {branch:'main',staged:[],unstaged:[{path:'src/screens/ProjectScreen.tsx'},{path:'src/gora/project-hub.ts'},{path:'src/screens/project/TasksPane.tsx'}],untracked:[]};},
  'results.list':()=>{
    const feed=resultsFeed();
    if(!/^pv-/.test(screenId))return feed;
    // «Превью»: the copies that wait for a decision (none, one, two, or the one with made-up values) and nothing else
    const C=previewCase(screenId),waiting=(feed.cards as Row[]).filter(card=>card.state==='waiting');
    const cards=C.madeup?waiting.filter(card=>card.id==='card4'):waiting.slice(0,C.copies);
    return {...feed,cards:C.rejectedBefore?[{...waiting[0],state:'waiting'}]:cards};
  },
  'results.hideCards':i=>({ok:true,hidden:(i.cardIds??[]).length}),
  'results.autoApply':()=>({on:PX.results==='auto'}),'results.setAutoApply':i=>({on:!!i.on}),'results.undo':()=>({ok:true}),
  'passport.get':()=>passportFx(),'passport.save':()=>({ok:true}),'passport.answerNeed':()=>({ok:true}),
  'goalBoard.get':()=>goalBoard(),'goalBoard.start':()=>({chatId:'pc-p1',subChatId:'sub-pc-p1',goal:'ok'}),'goalBoard.recheck':()=>({chatId:'pc-p1',subChatId:'sub-pc-p1',goal:'ok'}),'goalBoard.answer':()=>({saved:1}),'goalBoard.launch':()=>({ok:true}),
  'mcp.overview':()=>{if(PX.mcp==='missing')throw new ApiError('PROCEDURE_MISSING','mcp.overview');if(PX.mcp==='error')throw new ApiError('RPC_ERROR','mcp.overview');return {servers:PX.mcp==='empty'?[]:mcpServers(),pendingPluginApprovals:[],serverMeta:{discoveredAt:Date.now()}};},
  'subagents.backgroundRuns':()=>bgRuns(),'subagents.cancel':()=>({cancelled:true}),'subagents.activePlans':()=>[],'runs.stopBackgroundTask':()=>({stopped:true}),
  'projectOrchestrator.queueInfo':i=>i.taskId==='t13'?{position:2,reason:'a slot is free',blockedBy:[],projectRunning:2,projectLimit:2,engine:null}:null,
  'chats.getPendingPlanApprovals':i=>PX.plan&&(i.openSubChatIds??[]).includes('sub-pc-p1')?[{subChatId:'sub-pc-p1',chatId:'pc-p1'}]:[],
  'terminal.listSessionsByScopeKey':()=>[],
  'chats.getSubChat':(i,h)=>{const cid=String(i.id).replace(/^sub-/,'');const c=chats.get(cid);if(!c)return null;
    const t=tasks.find(item=>item.taskChatId===cid);
    if(cid==='pc-p1'&&PX.plan)return {id:i.id,chatId:cid,name:'Основная',mode:'plan',provider:'claude-code',model:'claude-sonnet-4-5',sessionId:null,workingDir:'/srv/files/workspaces/app',messages:[{id:'u1',role:'user',parts:[{type:'text',text:'Составь план перехода на новый экран проекта'}]},{id:'pl1',role:'assistant',parts:[{type:'text',text:'План готов.'},{type:'tool-ExitPlanMode',input:{plan:PLAN_TEXT},output:{}}]}],chat:{...c,worktreePath:null,kind:c.kind,documentSpaceId:null,project:projectOf(c.projectId)}};
    return {id:i.id,chatId:cid,name:'Основная',mode:screenId==='composer-plan'?'plan':'agent',provider:screenId==='composer-chooser-levels'?'acp:codex':(t?.provider??'claude-code'),model:screenId==='composer-chooser-levels'?'gpt-6[xhigh]':(t?.model??'claude-sonnet-4-5'),sessionId:null,workingDir:projectOf(c.projectId)?.path??null,messages:taskReportMessages(cid,h),
      chat:{...c,worktreePath:null,kind:c.kind,documentSpaceId:null,project:projectOf(c.projectId)}};},
  // the last page of a transcript (B19 reads the plan this way, never the whole chat)
  'chats.getSubChatMessagesPage':(i,h)=>{const sub=handlers['chats.getSubChat'](i,h) as Row|null;if(!sub)return null;const all=sub.messages as unknown[];return {messages:all,start:0,total:all.length,hasMore:false,nextBefore:0,revision:1};},
  'chats.create':i=>{const cid='new-'+id('c');chats.set(cid,{id:cid,name:i.name,projectId:i.projectId,kind:'workspace',updatedAt:stamp(),archivedAt:null});return {id:cid};},
  'chats.createSubChat':i=>({id:id('sub-'),chatId:i.chatId,name:i.name}),
  'chats.forkSubChat':i=>({id:id('sub-'),chatId:String(i.subChatId).replace(/^sub-/,''),name:'[1] Основная'}),
  'chats.renameSubChat':i=>({id:i.id,name:i.name}),'chats.deleteSubChat':()=>({deletedSubChat:true,deletedFiles:false}),'chats.updateSubChatMode':i=>({id:i.id,mode:i.mode}),
  'chats.getWorktreeStatus':i=>({hasWorktree:i.chatId==='ch-ideas',uncommittedCount:0}),
  'chats.exportChat':i=>({format:'markdown',content:'# Идеи для релиза\n\nПользователь: привет',filename:'Идеи-для-релиза.md'}),
  'claude.respondToolApproval':()=>{if(screenId==='chat-approval-elsewhere')throw new ApiError('PROCEDURE_MISSING','claude.respondToolApproval');return {ok:true};},
  'limits.overview':()=>screenId==='chat-limits-honest'?{at:Date.now(),providers:[{key:'claude:1',family:'claude',label:'Claude',providerIds:['claude-code'],windows:[
    {id:'w5',minutes:300,usedPercent:92,resetsAt:Date.now()+3*3600000},{id:'wk',kind:'weekly',usedPercent:84,resetsAt:Date.now()-50*60000},{id:'opus',kind:'weekly',usedPercent:null,resetsAt:Date.now()+2*86400000,scope:'Opus'}]}]}
    :screenId==='chat-limits-blocked'?{at:Date.now(),providers:[{key:'claude:1',family:'claude',label:'Claude',providerIds:['claude-code'],windows:[
    {id:'w5',minutes:300,usedPercent:null,resetsAt:Date.now()+3*3600000},{id:'wk',kind:'weekly',usedPercent:null,resetsAt:null}],note:'no-data',blockedUntil:Date.now()+90*60000,estimate:{tokens5h:1,tokensDay:2,tokensWeek:1240000,costUsdWeek:null,runsWeek:340}}]}
    :{at:Date.now(),providers:[{key:'claude:1',family:'claude',label:'Claude',providerIds:['claude-code'],windows:[
    {id:'w5',minutes:300,usedPercent:/^chat-limits/.test(screenId)?92:40,resetsAt:Date.now()+3*3600000},{id:'wk',kind:'weekly',usedPercent:31,resetsAt:Date.now()+3*86400000}]}]},
  // A20-A22: the catalog (Claude, Codex with real levels and Ultracode, Kimi not signed in, two local models: nine models, so the search shows), commands, skills, agents, files.
  'models.catalog':()=>{if(screenId==='composer-chooser-error')throw new ApiError('HTTP_500','models.catalog');const m=(mid:string,name:string,blurb:string,extra:Row={})=>({id:mid,name,blurb,variants:{fast:mid,normal:mid,deep:mid},...extra});
    return {providers:[
      {id:'claude-code',label:'Claude',available:true,reason:null,purposes:["tasks","hub","voice","oneshot"],models:[m('opus','Opus','Самая сильная, для сложных задач'),m('sonnet','Sonnet','Быстрее и дешевле, для обычной работы'),m('haiku','Haiku','Самая быстрая, для коротких ответов')]},
      {id:'acp:codex',label:'Codex',available:true,reason:null,purposes:["tasks","hub"],models:[m('gpt-6','GPT-6','Для кода и длинных правок',{reasoning:{levels:['low','medium','high','xhigh'],defaultLevel:'medium',ultra:'fanout'}}),m('gpt-6-mini','GPT-6 mini','Лёгкая версия, быстрее'),m('gpt-5.3-codex','GPT-5.3 Codex','Прошлое поколение')]},
      {id:'acp:kimi',label:'Kimi',available:false,reason:'Нет входа',reasonCode:'not-connected',purposes:["hub"],models:[m('kimi-k2','Kimi K2','Длинный контекст')]},
      {id:'local:lm1',kind:'local',label:'Локальная модель',available:true,reason:null,purposes:["hub","voice"],defaultModel:'qwen3-8b',models:[m('qwen3-8b','qwen3-8b','Подключение: сервер Gora'),m('lfm-2','lfm-2','Подключение: сервер Gora')]}]};},
  'models.config':()=>({config:{default:{provider:'claude-code',model:'opus',effort:'deep'},purposes:{},revision:3,updatedAt:Date.now()},effective:{}}),
  'models.chatOverride':()=>({choice:null}),'models.setChatOverride':()=>({ok:true}),'models.setConfig':()=>({config:{default:null,purposes:{},revision:4,updatedAt:Date.now()}}),
  'acpEngine.reasoningOptions':()=>({reasoning:{levels:['low','medium','high','xhigh'],ultra:true}}),
  'commands.list':()=>[{name:'release',description:'Подготовить заметки к релизу',source:'project',path:'/srv/files/workspaces/app/.claude/commands/release.md',argumentHint:'версия'},{name:'standup',description:'Итоги вчерашнего дня',source:'user',path:'/root/.claude/commands/standup.md'}],
  'commands.getContent':()=>({content:'Подготовь заметки к релизу $ARGUMENTS'}),
  'skills.list':()=>[{name:'unslop',description:'Убрать следы ИИ из интерфейса'},{name:'code-review',description:'Проверить изменения'}],
  'agents.list':()=>[{name:'reviewer',description:'Строгий ревьюер кода'},{name:'qa-mobile',description:'Проверка экранов телефона'}],
  'fileManager.search':i=>[{name:'README.md',path:'workspaces/gora-mobile/README.md',kind:'file',size:3200,mtimeMs:Date.now(),mime:'text/markdown'},{name:'релиз.md',path:'workspaces/gora-mobile/docs/релиз.md',kind:'file',size:900,mtimeMs:Date.now(),mime:'text/markdown'}].filter(e=>e.name.toLowerCase().includes(String(i.query).toLowerCase())),
  'chats.rename':i=>{const c=must(chats.get(i.id),'CHAT_NOT_FOUND');c.name=i.name;return c;},
  'chats.archive':i=>{const c=must(chats.get(i.id),'CHAT_NOT_FOUND');chats.delete(i.id);archived.unshift({...c,archivedAt:stamp()});return {ok:true};},
  'chats.delete':i=>{const at=archived.findIndex(c=>c.id===i.id);if(at>=0)archived.splice(at,1);chats.delete(i.id);return {ok:true};},
  'chats.archiveBatch':i=>(i.chatIds??[]).map((cid:string)=>{const c=must(chats.get(cid),'CHAT_NOT_FOUND');chats.delete(cid);archived.unshift({...c,archivedAt:stamp()});return c;}),
  'changes.getBranches':i=>gitBranches(String(i.worktreePath)),
  'chats.restore':i=>{const at=archived.findIndex(c=>c.id===i.id);if(at>=0){const [c]=archived.splice(at,1);chats.set(c.id,{...c,archivedAt:null});}return {ok:true};},
  'subagents.catalog':()=>catalog,
  'subagents.defaults':()=>defaults,
  'subagents.saveDefaults':i=>{if(defaults&&i.expectedRevision!==defaults.revision)throw new ApiError('SUBAGENT_DEFAULTS_CONFLICT');
    defaults={provider:i.provider,model:i.model,revision:(defaults?.revision??0)+1,updatedAt:Date.now()};return {ok:true,policy:defaults};},
  'openaiCompatible.list':()=>[{id:'oa1',name:'Локальная модель',models:['qwen3-coder'],defaultModel:'qwen3-coder',enabled:true,hasApiKey:false}],
  'openaiCompatible.models':()=>({models:[{id:'qwen3-coder',name:'Qwen3 Coder'}],source:'api'}),
  'projectOrchestrator.overview':()=>CHATS_FX.empty?[]:overview(),
  'projectOrchestrator.ensure':i=>({chatId:projectChat(i.projectId),subChatId:'sub-'+projectChat(i.projectId),created:false}),
  'projectOrchestrator.setEngine':()=>({ok:true}),
  'projectOrchestrator.tasks':i=>[...tasks.map(shaped),...queuedFx()].filter(t=>projectChat(t.projectId)===i.chatId&&!(PX.emptyTasks&&t.projectId==='p1')),
  'projectOrchestrator.chatRole':i=>String(i.chatId).startsWith('pc-')?'orchestrator':tasks.some(t=>t.taskChatId===i.chatId)?'task':null,
  'projectOrchestrator.taskForChat':i=>tasks.find(t=>t.taskChatId===i.chatId)??null,
  'projectOrchestrator.setTaskEngine':i=>{const t=must(tasks.find(item=>item.id===i.taskId),'TASK_NOT_FOUND');t.provider=i.provider;t.model=i.model??null;return {ok:true};},
  'projectOrchestrator.sendToTask':(i,h)=>{const t=must(tasks.find(item=>item.id===i.taskId),'TASK_NOT_FOUND');h.pushUser(t.taskChatId,i.message);if(t.status==='needs_input'||t.status==='stalled')taskStatus(t,'running');return {ok:true};},
  'projectOrchestrator.cancelTask':(i,h)=>{const t=must(tasks.find(item=>item.id===i.taskId),'TASK_NOT_FOUND');taskStatus(t,'cancelled');h.cancelChat(t.taskChatId);return {ok:true};},
  'projectOrchestrator.cancelAll':(i,h)=>{const live=tasks.filter(t=>projectChat(t.projectId)===i.chatId&&['queued','running','needs_input','stalled'].includes(t.status));live.forEach(t=>{taskStatus(t,'cancelled');h.cancelChat(t.taskChatId);});return {cancelled:live.length};},
  'projectOrchestrator.headlessRuns':()=>[],
  'runs.listActive':i=>tasks.filter(t=>t.status==='running'&&(!i.subChatId||i.subChatId===t.taskSubChatId)).map(t=>({id:'run-'+t.id,subChatId:t.taskSubChatId,status:'running'})),
  'diary.spacesList':()=>FX.spaces==='empty'?[]:spaces,
  'diary.onThisDay':()=>FX.spaces==='empty'?[]:[{id:'e6',spaceId:'diary-default',title:'Поездка в Сочи',folderId:'f1',revision:2,yearsAgo:3}],
  'diary.organizationTrash':()=>FX.trash==='empty'?{spaces:[],folders:[]}:{spaces:[{id:'sp-old',name:'Старые черновики',deletedAt:Date.now()-3*86400000}],folders:[{id:'f-old',name:'Рецепты',spaceId:'sp-kb',deletedAt:Date.now()-2*86400000}]},
  'diary.spaceHistoryRestore':()=>({ok:true}),'diary.folderHistoryRestore':()=>({ok:true}),'diary.entriesRestore':()=>({ok:true}),'diary.exportMarkdownBundle':()=>({files:[{path:'Работа/План-1.md',content:'# План\n\nТекст заметки.',assets:[]}],warnings:[]}),'diary.spaceHistoryList':()=>[{id:'sh1',entryId:'space:x',revision:1}],'diary.folderHistoryList':()=>[{id:'fh1',entryId:'folder:x',revision:2}],'diary.removeAttachment':()=>({ok:true}),
  'spaceLibrary.commentsList':i=>[{id:'cm1',entryId:i.entryId,body:'Проверить цифры до пятницы.',authorKind:'user',createdAt:Date.now()-7200000,resolved:0},{id:'cm2',entryId:i.entryId,body:'Добавить скриншоты.',authorKind:'agent',createdAt:Date.now()-86400000,resolved:0},{id:'cm3',entryId:i.entryId,body:'Заголовок поправили.',createdAt:Date.now()-172800000,resolved:1}],
  'spaceLibrary.commentAdd':()=>({ok:true}),'spaceLibrary.commentResolve':()=>({ok:true}),'spaceLibrary.commentDelete':()=>({ok:true}),'spaceLibrary.commentRestore':()=>({ok:true}),'spaceLibrary.childCreate':i=>entry(id('e'),'diary-default','Новая страница','',null,0,i.parentEntryId),
  'diary.spacesCreate':i=>{const s={id:id('sp'),name:i.name,description:'',instructions:''};spaces.push(s);return s;},
  'diary.spacesUpdate':i=>{must(spaces.find(s=>s.id===i.id),'SPACE_NOT_FOUND').name=i.name;return {ok:true};},
  'diary.spacesDelete':i=>{const at=spaces.findIndex(s=>s.id===i.id);if(at>=0)spaces.splice(at,1);return {ok:true};},
  'diary.foldersList':i=>folders.filter(f=>f.spaceId===i.spaceId),
  'diary.foldersCreate':i=>{const f={id:id('f'),spaceId:i.spaceId,name:i.name,parentId:i.parentId??null,revision:1};folders.push(f);return f;},
  'diary.foldersUpdate':i=>{const f=must(folders.find(item=>item.id===i.id),'FOLDER_NOT_FOUND');Object.assign(f,{name:i.name,parentId:i.parentId??null,revision:f.revision+1});return f;},
  'diary.foldersDelete':i=>{const at=folders.findIndex(f=>f.id===i.id);if(at>=0)folders.splice(at,1);return {ok:true};},
  'diary.entriesList':i=>page(entries.filter(e=>(i.spaceId===undefined||e.spaceId===i.spaceId)&&(i.search?`${e.title}\n${e.markdown}`.toLowerCase().includes(String(i.search).toLowerCase()):i.folderId===undefined||e.folderId===i.folderId)).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)),i),
  'diary.entriesGet':i=>entries.find(e=>e.id===i.id)??null,
  'diary.entriesCreate':i=>{const e=entry(id('e'),i.spaceId,i.title,i.contentMarkdown??'',i.folderId??null,0);e.revision=1;entries.unshift(e);return e;},
  'diary.entriesUpdate':i=>{const e=must(entries.find(item=>item.id===i.id),'ITEM_NOT_FOUND');
    if(i.expectedRevision!==undefined&&i.expectedRevision!==e.revision)throw new ApiError('DOCUMENT_REVISION_CONFLICT');
    if(i.title!==undefined)e.title=i.title;if(i.contentMarkdown!==undefined)e.markdown=e.contentMarkdown=e.content=i.contentMarkdown;
    if(i.folderId!==undefined)e.folderId=i.folderId;if(i.spaceId!==undefined)e.spaceId=i.spaceId;e.revision+=1;e.updatedAt=stamp();return e;},
  'diary.entriesDelete':i=>{const at=entries.findIndex(e=>e.id===i.id);if(at>=0)entries.splice(at,1);return {ok:true};},
  'diary.historyList':i=>[{id:'hv1',entryId:i.entryId,revision:1,snapshot:JSON.stringify({title:entries.find(e=>e.id===i.entryId)?.title??null,contentMarkdown:'Первая версия страницы.'}),actor:'user',createdAt:Date.now()-86400000}],
  'diary.historyRestore':i=>{const e=must(entries.find(item=>item.id===i.id),'ITEM_NOT_FOUND');e.markdown=e.contentMarkdown='Первая версия страницы.';e.revision+=1;return e;},
  'diary.addAttachment':()=>({ok:true}),
  'spaceLibrary.children':i=>entries.filter(e=>e.parentId===i.entryId),
  'spaceLibrary.parentSet':i=>{must(entries.find(e=>e.id===i.entryId),'ITEM_NOT_FOUND').parentId=i.parentEntryId;return {ok:true};},
  'spaceLibrary.sourcesList':()=>({items:[{id:'src1',name:'Архитектура.pdf',extractionStatus:'ready'},{id:'src2',name:'Заметки.txt',extractionStatus:'ready'}],nextOffset:null}),
  'spaceLibrary.sourceRead':i=>({source:{id:i.id},text:'Извлечённый текст источника. Первая глава посвящена синхронизации данных.',hasMore:false,extractionStatus:'ready'}),
  'spaceLibrary.sourcesImport':()=>({ok:true}),
  'documentChat.list':()=>FX.chats==='empty'?[]:[{id:'dc1',name:'Что мы решили про синхронизацию?',subChatId:'sub-dc1',updatedAt:Date.now()-86400000,messageCount:4},{id:'dc2',name:'Вопросы по базе знаний',updatedAt:Date.now()-5*86400000,messageCount:12}],
  'documentChat.rename':()=>({ok:true}),'documentChat.archive':()=>({ok:true}),'documentChat.restore':()=>({ok:true}),
  'documentChat.create':()=>({chatId:'ch-ws1',subChatId:'sub-ch-ws1'}),
  'assets.list':i=>assets.filter(a=>a.ownerType===i.ownerType&&a.ownerId===i.ownerId),
  'fileManager.roots':()=>[{id:'library',label:'Библиотека'},{id:'workspaces',label:'Рабочие папки'}],
  'fileManager.list':i=>({path:i.path,entries:i.path==='workspaces'?[{name:'gora-mobile',path:'workspaces/gora-mobile',kind:'dir',size:0,mtimeMs:Date.now(),mime:null}]
    :[{name:'docs',path:i.path+'/docs',kind:'dir',size:0,mtimeMs:Date.now(),mime:null},{name:'Релиз 2.0.pdf',path:i.path+'/Релиз 2.0.pdf',kind:'file',size:1480000,mtimeMs:Date.now(),mime:'application/pdf'},{name:'notes.md',path:i.path+'/notes.md',kind:'file',size:3200,mtimeMs:Date.now(),mime:'text/markdown'}]}),
  'fileManager.usage':()=>({total:200*1024**3,free:120*1024**3,used:80*1024**3,roots:[{id:'library',label:'Библиотека',files:420,bytes:12*1024**3},{id:'workspaces',label:'Рабочие папки',files:9000,bytes:31*1024**3}]}),
  'fileManager.trashList':()=>[{id:'tr1',name:'Отчёт за квартал.docx',originalPath:'library/Документы/Отчёты/Отчёт за квартал.docx',kind:'file',size:12*1024*1024,deletedAt:Date.now()-3*86400000},{id:'tr2',name:'Старые фото',originalPath:'library/Фото/Старые фото',kind:'dir',size:0,deletedAt:Date.now()-9*86400000}],
  'fileManager.starred':()=>[],'fileManager.recent':()=>[],'fileManager.jobs':()=>FX.transfers?[{id:'job1',kind:'compress',title:'Отчёты.zip',state:'running',done:4000,total:10000,files:3,skipped:0,result:null,error:null,sources:['library/Отчёты'],target:'library',startedAt:Date.now()-20000,finishedAt:null},{id:'job2',kind:'extract',title:'Фото.zip',state:'failed',done:0,total:0,files:0,skipped:0,result:null,error:'нет места',sources:['library/Фото.zip'],target:'library',startedAt:Date.now()-90000,finishedAt:Date.now()-80000}]:[],'fileManager.cancelJob':()=>({ok:true}),
  'fileManager.absolutePath':i=>({path:'/srv/files/'+i.path}),
  'fileManager.mkdirp':i=>({name:String(i.path).split('/').pop(),path:i.parent+'/'+i.path,kind:'dir',size:0,mtimeMs:Date.now(),mime:null}),
  'chatFiles.resolvePath':i=>/report|отч/iu.test(String(i.path))?{assetId:'a1',name:'report.md',mime:'text/markdown',size:4210}:{error:'not_found'},
  'assets.get':i=>must(assets.find(a=>a.id===i.id),'ITEM_NOT_FOUND'),
  'chatModes.list':()=>personalities,
  'chatModes.getActive':()=>personalities[0],
  'chatModes.setActive':()=>({ok:true}),'chatModes.create':i=>{const p={id:id('cm'),name:i.name,systemPrompt:i.systemPrompt};personalities.push(p);return p;},'chatModes.update':()=>({ok:true}),
  'memory.list':()=>{if(FX.memory==='error')throw new ApiError('TUNNEL_CLOSED','memory.list');return FX.memory==='empty'?[]:memories;},'memory.search':i=>memories.filter(m=>`${m.title} ${m.content}`.toLowerCase().includes(String(i.query).toLowerCase())),'memory.get':i=>must(memories.find(m=>m.id===i.id),'ITEM_NOT_FOUND'),
  'memory.upsert':i=>{const known=memories.find(m=>m.id===i.id);const m=known?Object.assign(known,{title:i.title,content:i.content,kind:i.kind??known.kind,importance:i.importance??known.importance,tags:(i.tags??[]).join(', ')}):{id:id('mem'),title:i.title,content:i.content,kind:i.kind??'note',importance:i.importance??3,tags:(i.tags??[]).join(', '),updatedAt:stamp(),edgeCount:0};if(!known)memories.push(m);return m;},'memory.delete':()=>({ok:true}),
  'memory.neighborhood':i=>({nodes:memories,edges:i.nodeId==='mem2'?[{id:'edge1',fromNodeId:'mem2',toNodeId:'mem4',relation:'mentions'},{id:'edge2',fromNodeId:'mem3',toNodeId:'mem2',relation:'supports'}]:[]}),'memory.link':()=>({ok:true}),'memory.deleteEdge':()=>({ok:true}),
  'people.list':()=>people,'people.get':i=>people.find(p=>p.id===i.id)??null,'people.getDossier':i=>({person:people[0],interactions:[],notes:[]}),'people.interactionsList':()=>[],'people.followUpsDue':()=>[],
  'goals.list':()=>goals,
  'goals.create':i=>{const g={id:id('g'),title:i.title,description:i.description??null,targetValue:i.targetValue??null,currentValue:i.currentValue??0,unit:i.unit??null,deadline:i.deadline?new Date(i.deadline).toISOString():null,status:'active',color:null,createdAt:stamp(),updatedAt:stamp()};goals.unshift(g);return g;},
  'goals.update':i=>{const g=must(goals.find(item=>item.id===i.id),'GOAL_NOT_FOUND');const {id:_ignored,deadline,...rest}=i;Object.assign(g,rest,deadline!==undefined?{deadline:deadline?new Date(deadline).toISOString():null}:{},{updatedAt:stamp()});return g;},
  'goals.delete':i=>{const at=goals.findIndex(g=>g.id===i.id);if(at>=0)goals.splice(at,1);return {ok:true};},
  'habits.list':()=>habits,'habits.getGoodStatus':()=>({today:new Date().toISOString().slice(0,10),habits}),'habits.dueToday':()=>habits.filter(h=>!h.completed).map(h=>({id:h.id})),'habits.logsList':()=>[],
  'habits.logCompletion':i=>{const h=habits.find(item=>item.id===i.habitId);if(h)h.completed=true;return {logged:true};},'habits.undoCompletion':i=>{const h=habits.find(item=>item.id===i.habitId);if(h)h.completed=false;return {logged:false};},
  'habits.create':i=>{habits.push({id:id('h'),isActive:1,completed:false,schedule:'[0,1,2,3,4,5,6]',frequency:'daily',type:'good',...i});return {ok:true};},'habits.update':()=>({ok:true}),
  'calendar.entriesList':()=>[],'calendar.eventsCreate':()=>({ok:true}),'calendar.eventsUpdate':()=>({ok:true}),'calendar.eventsDelete':()=>({ok:true}),
  'boards.list':()=>boards,
  'boards.get':i=>must(boards.find(b=>b.id===i.id),'ITEM_NOT_FOUND'),
  'boards.update':i=>Object.assign(must(boards.find(b=>b.id===i.id),'ITEM_NOT_FOUND'),i,{updatedAt:stamp()}),
  'boards.delete':i=>{const at=boards.findIndex(b=>b.id===i.id);if(at>=0)boards.splice(at,1);return {ok:true};},
  'boards.columnsUpdate':i=>Object.assign(must(columns.find(c=>c.id===i.id),'ITEM_NOT_FOUND'),i),
  'boards.columnsDelete':i=>{const at=columns.findIndex(c=>c.id===i.id);if(at>=0)columns.splice(at,1);return {ok:true};},
  'boards.columnsList':i=>columns.filter(c=>c.boardId===i.boardId).sort((a,b)=>a.position-b.position),
  'boards.tasksList':i=>btasks.filter(t=>t.boardId===i.boardId).sort((a,b)=>a.position-b.position),
  'boards.create':i=>{const b={id:id('b'),title:i.title,description:i.description??'',position:boards.length,kind:'local',revision:1,createdAt:stamp(),updatedAt:stamp()};boards.push(b);return b;},
  'boards.columnsCreate':i=>{const c={id:id('c'),boardId:i.boardId,title:i.title,position:columns.filter(item=>item.boardId===i.boardId).length,revision:1};columns.push(c);return c;},
  'boards.tasksCreate':i=>{const due=i.dueDate??i.due;const t=btask(id('bt'),i.boardId,i.columnId,i.title,btasks.filter(item=>item.columnId===i.columnId).length,null,!!i.completed,i.description??'');
    if(due){t.dueDate=new Date(due).toISOString();t.due=new Date(due).getTime();}btasks.push(t);return t;},
  'boards.tasksUpdate':i=>{const t=must(btasks.find(item=>item.id===i.id),'TASK_NOT_FOUND');const {id:_ignored,due,dueDate,...rest}=i;Object.assign(t,rest);
    const next=dueDate!==undefined?dueDate:due;if(next!==undefined){t.dueDate=next?new Date(next).toISOString():null;t.due=next?new Date(next).getTime():null;}t.updatedAt=stamp();return t;},
  'boards.tasksDelete':i=>{const at=btasks.findIndex(t=>t.id===i.id);if(at>=0)btasks.splice(at,1);return {ok:true};},
  'boards.tasksMove':i=>{const t=must(btasks.find(item=>item.id===(i.id??i.taskId??i.task?.id)),'TASK_NOT_FOUND');t.columnId=i.columnId??i.toColumnId??i.column?.id??t.columnId;
    if(typeof i.position==='number')t.position=i.position;return t;},
  'finance.accountsList':()=>accounts,
  'finance.transactionsList':i=>transactions.filter(t=>!i.accountId||t.accountId===i.accountId).sort((a,b)=>b.date.localeCompare(a.date)),
  'finance.accountsCreate':i=>{const a={id:id('a'),name:i.name,currency:i.currency??'RUB',balance:i.balance??0,createdAt:stamp(),updatedAt:stamp()};accounts.push(a);return a;},
  'finance.accountsUpdate':i=>Object.assign(must(accounts.find(a=>a.id===i.id),'ITEM_NOT_FOUND'),i),
  'finance.transactionsCreate':i=>{const t={id:id('x'),accountId:i.accountId??null,type:i.type,amount:i.amount,category:i.category??null,note:i.note??null,date:new Date(i.date??Date.now()).toISOString(),createdAt:stamp(),updatedAt:stamp()};
    transactions.push(t);const a=accounts.find(item=>item.id===t.accountId);if(a)a.balance+=t.type==='income'?t.amount:-t.amount;return t;},
  'finance.transactionsUpdate':i=>{const t=must(transactions.find(item=>item.id===i.id),'ITEM_NOT_FOUND');const {id:_ignored,date,...rest}=i;Object.assign(t,rest,date!==undefined?{date:new Date(date).toISOString()}:{});return t;},
  'finance.transactionsDelete':i=>{const at=transactions.findIndex(t=>t.id===i.id);if(at>=0)transactions.splice(at,1);return {ok:true};},
  ...gitHandlers(screenId),
  ...previewHandlers(screenId),
  ...terminalHandlers(),
};


// ---------- Сервисы, часть 3a: Досье, Напоминания, Календарь, Доски, Рост, Аналитика, Финансы (area D) ----------
const sid=screenId;
const FX3={
  people:/^people-empty/.test(sid)?'empty':/^(people-few|person-new)/.test(sid)?'few':'many',
  remindersEmpty:/^(reminders-empty|home-day-empty)/.test(sid),boardsEmpty:/^boards-empty/.test(sid),noColumns:/^board-nocolumns/.test(sid),
  growth:/^growth-empty/.test(sid)?'empty':/^growth-old/.test(sid)?'old':/^growth-error/.test(sid)?'error':/^growth-paused/.test(sid)?'paused':'full',
  analytics:/^analytics-missing/.test(sid)?'missing':/^analytics-empty/.test(sid)?'empty':/^analytics-making/.test(sid)?'making':/^analytics-error/.test(sid)?'error':/^analytics-failed/.test(sid)?'failed':'ready',
  finance:/^finance-empty/.test(sid)?'empty':'full',
};
const iso=(days:number,hours=0)=>new Date(ms(days,hours)).toISOString();
const person=(n:number,name:string,relationship:string,importance:number,title:string,company:string,lastDays:number|null,followDays:number|null,summary?:string,type='call'):Row=>({id:'pe'+n,name,relationship,email:`p${n}@example.invalid`,phone:`+7 900 000-00-0${n%10}`,notes:'',importance,
  profile:JSON.stringify({work:{title,company},birthday:'1990-03-12',geography:'Москва',bio:n===1?'Познакомились на конференции, вместе делали сайт.':''}),tags:JSON.stringify(n===1?['дизайн','сайт']:[]),
  lastContactAt:lastDays===null?null:iso(-lastDays),nextFollowUpAt:followDays===null?null:iso(followDays),lastInteraction:lastDays===null?null:{type,happenedAt:iso(-lastDays),summary:summary??''}});
const peopleMany:Row[]=[
  person(1,'Анна Смирнова','work',2,'Дизайнер','Студия Север',3,-1,'Обсудили макеты'),person(2,'Борис Лебедев','friend',1,'','',20,-4,'Позвонил','call'),person(3,'Вера Орлова','family',3,'','',1,null,'Сообщение','message'),
  person(4,'Глеб Иванов','work',1,'Разработчик','Парус',9,null),person(5,'Дарья Никитина','friend',1,'Врач','',35,null),person(6,'Егор Кузнецов','work',2,'Менеджер','Парус',2,2,'Встреча','meet'),
  person(7,'Жанна Белова','family',2,'','',60,null),person(8,'Игорь Соколов','other',1,'','',null,null),person(9,'Клара Миронова','friend',1,'Фотограф','',14,null),person(10,'Лев Попов','work',1,'Юрист','Право и дело',45,-10,'Письмо','email'),
];
const peopleRows=():Row[]=>FX3.people==='empty'?[]:FX3.people==='few'?peopleMany.slice(0,3).map(p=>FX3.people==='few'&&/^person-new/.test(sid)?{...p,lastContactAt:null,nextFollowUpAt:null,lastInteraction:null,profile:'{}'}:p):peopleMany;
const personWire=(row:Row):Row=>({...row,profile:JSON.parse(row.profile||'{}'),tags:JSON.parse(row.tags||'[]')});
const reminderFx=():Row[]=>{
  if(FX3.remindersEmpty)return [];
  const at=(d:number,h:number,m=0)=>{const x=new Date();x.setDate(x.getDate()+d);x.setHours(h,m,0,0);return x.toISOString();};
  return [{id:'rm1',title:'Позвонить в студию про макеты',notes:'',dueAt:at(0,-2),status:'open',source:'user'},{id:'rm2',title:'Оплатить хостинг',notes:'Карта заканчивается в декабре',dueAt:at(0,23,30),status:'open',source:'user'},
    {id:'rm3',title:'Принять лекарство',notes:'',dueAt:at(0,21),status:'open',source:'user',rrule:'FREQ=DAILY'},{id:'rm4',title:'Купить подарок Ане ко дню рождения',notes:'',dueAt:at(3,10),status:'open',source:'agent'},
    {id:'rm5',title:'Продлить домен',notes:'',dueAt:at(14,9),status:'open',source:'user',rrule:'FREQ=YEARLY'}];
};
const doneReminders=():Row[]=>[{id:'rm9',title:'Отправить отчёт за октябрь',notes:'',dueAt:iso(-3),completedAt:iso(-3),status:'done',source:'user'},{id:'rm10',title:'Записаться на стрижку',notes:'',dueAt:iso(-6),completedAt:iso(-6),status:'done',source:'user'}];
const atDay=(d:number,h:number,m=0)=>{const x=new Date();x.setDate(x.getDate()+d);x.setHours(h,m,0,0);return x.getTime();};
const calendarFx=():Row[]=>/^home-day-empty/.test(sid)?[]:[
  {kind:'event',id:'ev1',title:'Созвон со студией',description:'Обсуждаем макеты главной',startAt:atDay(0,14),endAt:atDay(0,15),allDay:0,recurrence:'FREQ=WEEKLY',color:'#2563EB',alertMinutes:15},
  {kind:'event',id:'ev2',title:'День рождения Веры',description:'',startAt:atDay(0,0),endAt:atDay(0,23,59),allDay:1,recurrence:'',color:null,alertMinutes:null},
  {kind:'boardTask',id:'bt3',sourceId:'bt3',boardId:'b1',title:'Превью экранов для QA',startAt:atDay(1,0),dueDate:atDay(1,0),completed:0},
  {kind:'reminder',id:'rm2',title:'Оплатить хостинг',startAt:atDay(0,23,30),completed:0},
  {kind:'event',id:'ev3',title:'Приём у врача',description:'Поликлиника, второй этаж',startAt:atDay(2,9,30),endAt:atDay(2,10,30),allDay:0,recurrence:'',color:null,alertMinutes:60},
  {kind:'event',id:'ev4',title:'Встреча с Егором',description:'',startAt:atDay(4,12),endAt:atDay(4,13),allDay:0,recurrence:'',color:'#16A34A',alertMinutes:30,source:'android',calendarId:'cal1'},
];
const members:Row[]=[{id:'m1',displayName:'Алексей',isMe:0},{id:'m2',displayName:'Мария',isMe:0}];
const growthHabit=(n:string,name:string,over:Row={}):Row=>({id:n,name,color:null,dueToday:true,doneToday:false,streak:0,week:[],month:Array.from({length:35},(_,i)=>i%3!==0),scheduleDays:[0,1,2,3,4,5,6],reminderTime:null,paused:false,sortOrder:0,...over});
const goalWire=(n:string,title:string,over:Row={}):Row=>({id:n,title,description:null,emoji:null,category:null,color:null,targetValue:null,currentValue:0,unit:null,deadline:null,status:'active',progressMode:'value',manualProgress:null,sortOrder:0,completedAt:null,progress:null,nextStep:null,daysLeft:null,steps:{done:0,total:0},milestoneCount:0,linkCounts:{habit:0,board_task:0,reminder:0},...over});
const growthData=():Row=>{
  if(FX3.growth==='empty')return {goals:[],looseHabits:[],today:{done:0,total:0}};
  const read=growthHabit('h1','Читать 30 минут',{streak:12,doneToday:true,reminderTime:'21:00',scheduleDays:[1,2,3,4,5]}),run=growthHabit('h2','Зарядка',{streak:5,color:'#16A34A'}),water=growthHabit('h3','Пить воду',{dueToday:false,scheduleDays:[1,3,5]}),sleep=growthHabit('h4','Ложиться до 23:00',{paused:FX3.growth==='paused'||false,streak:0});
  return {goals:[
    goalWire('g1','Прочитать 24 книги',{emoji:'📚',category:'Учёба',targetValue:24,currentValue:9,unit:'книг',deadline:day(40),daysLeft:40,progress:38,progressMode:'value',linkCounts:{habit:1,board_task:0,reminder:0},habits:[read]}),
    goalWire('g2','Выпустить Gora Mobile 2.0',{category:'Работа',deadline:day(12),daysLeft:12,progressMode:'steps',steps:{done:3,total:7},milestoneCount:7,progress:43,nextStep:'Проверить экраны Финансов',linkCounts:{habit:1,board_task:2,reminder:0},habits:[run]}),
    goalWire('g3','Накопить на отпуск',{status:FX3.growth==='paused'?'paused':'active',targetValue:300000,currentValue:182500,unit:'₽',progress:61,daysLeft:-3,deadline:day(-3),habits:[]}),
    goalWire('g4','Переехать на новый сервер',{status:'done',progress:100,completedAt:day(-40),habits:[]}),
  ],looseHabits:[water,sleep],today:{done:2,total:3}};
};
const badHabitsFx=():Row[]=>FX3.growth==='empty'?[]:[{id:'bh1',name:'Сладкое после 18:00',type:'bad',color:null,isActive:FX3.growth==='paused'?0:1,archivedAt:null,schedule:'[0,1,2,3,4,5,6]',goalDays:90,sortOrder:3,elapsedSeconds:12*86400,cleanDays:12,nextMilestone:30,milestones:[7,30,60,90],relapseCount:2,lastRelapse:{id:'rl1',happenedAt:iso(-12),note:'День рождения коллеги'}}];
const goodStatus=():Row=>({today:new Date().toISOString().slice(0,10),from:'',days:7,logs:[],habits:[
  {id:'h1',name:'Читать 30 минут',type:'good',color:null,isActive:1,archivedAt:null,schedule:'[1,2,3,4,5]',reminderTime:'21:00',goalDays:null,sortOrder:0,streak:12,completedToday:true},
  {id:'h2',name:'Зарядка',type:'good',color:'#16A34A',isActive:1,archivedAt:null,schedule:'[0,1,2,3,4,5,6]',reminderTime:'08:00',goalDays:null,sortOrder:1,streak:5,completedToday:false}]});
const habitLogs=(habitId:string):Row[]=>Array.from({length:30},(_,i)=>29-i).filter(i=>(i*7+habitId.length)%4!==0&&i>0).map(i=>({id:'l'+i,habitId,date:new Date(ms(-i)).toISOString().slice(0,10)}));
const goalDetail=(id:string):Row=>{const base=(growthData().goals as Row[]).find(g=>g.id===id)??goalWire(id,'Цель');
  return {...base,description:'Читать по книге в две недели и записывать главное в заметки. Книги из списка «К прочтению»: проза, история, две технические.',milestones:[
    {id:'ms1',goalId:id,title:'Составить список из 24 книг',done:1,doneAt:day(-20),dueDate:null,position:0},{id:'ms2',goalId:id,title:'Купить первые три книги',done:1,doneAt:day(-10),dueDate:null,position:1},{id:'ms3',goalId:id,title:'Прочитать первую половину',done:0,doneAt:null,dueDate:day(20),position:2}],
    links:[{id:'lk1',kind:'habit',targetId:'h1',title:'Читать 30 минут',status:null,streak:12,doneToday:true,missing:false},{id:'lk2',kind:'board_task',targetId:'bt1',title:'Экран «Финансы»: диаграмма расходов',status:'open',missing:false}],
    events:[{id:'ev1',goalId:id,kind:'created',body:null,value:null,createdAt:day(-40)},{id:'ev2',goalId:id,kind:'note',body:'Идёт хорошо, мешают поездки.',value:null,createdAt:day(-6)},{id:'ev3',goalId:id,kind:'progress',body:'value',value:9,createdAt:day(-2)}]};};
const analyticsDates=():string[]=>[0,1,2,3,5,6,8,9,12].map(i=>new Date(ms(-i)).toISOString().slice(0,10));
const analyticsReady=(date:string):Row=>({date,status:'ready',analytics:{date,generatedAt:Date.now()-3600000,indices:{mood:7,energy:6.5,stress:3,focus:8},discipline:80,summary:'Утро было спокойным: зарядка и чтение по расписанию. После обеда много встреч, но вечером получилось закрыть два дела. Завтра важно лечь раньше.',recommendations:['Лечь до 23:00','Сразу отметить чтение','Позвонить Анне про макеты'],counts:{diary:3,habitsDone:4,habitsScheduled:5,tasks:2,agents:0,people:1}}});
const liability=(id:string,kind:string,over:Row,status:Row={}):Row=>({id,kind,name:null,currency:'RUB',direction:null,personId:null,personName:null,counterparty:null,counterpartyLabel:null,note:null,amount:null,openingBalance:null,openingDate:null,dueDate:null,creditLimit:null,graceDays:null,statementDay:null,paymentDueDay:null,minPaymentPercent:null,annualRate:null,termMonths:null,startDate:null,paymentType:null,monthlyPayment:null,remindDays:[3,1],remindTime:'10:00',timeZone:null,closed:false,closedAt:null,createdAt:day(-90),updatedAt:day(-2),lastPayment:null,paymentsCount:0,
  status:{remaining:0,paid:0,interestPaid:0,nextPayment:null,monthlyObligation:0,overdue:false,...status},...over});
const ymdOf=(d:number)=>new Date(ms(d)).toISOString().slice(0,10);
const liabilities:Row[]=[
  liability('lb1','debt',{name:'Долг Саше',direction:'i_owe',personName:'Саша',counterparty:'Саша',amount:4500000,openingBalance:4500000,dueDate:ymdOf(-2)},{remaining:3000000,paid:1500000,nextPayment:{date:ymdOf(-2),amount:3000000},monthlyObligation:3000000,overdue:true}),
  liability('lb2','debt',{name:'Борис вернёт',direction:'owed_to_me',personName:'Борис',counterparty:'Борис',amount:1200000,openingBalance:1200000,dueDate:ymdOf(20)},{remaining:1200000,nextPayment:{date:ymdOf(20),amount:1200000}}),
  liability('lb3','credit_card',{name:'Т-Банк',creditLimit:30000000,statementDay:5,paymentDueDay:25,graceDays:55,minPaymentPercent:3,annualRate:29.9},{remaining:27600000,paid:0,nextPayment:{date:ymdOf(5),amount:828000},monthlyObligation:828000,card:{available:2400000,utilization:.92,lastStatement:ymdOf(-15),graceEnd:ymdOf(3),graceDaysLeft:3,nextPaymentDate:ymdOf(5),minPayment:828000}}),
  liability('lb4','loan',{name:'Ипотека',amount:520000000,annualRate:11.5,termMonths:240,startDate:ymdOf(-400),paymentType:'annuity',monthlyPayment:5540000},{remaining:498000000,paid:22000000,interestPaid:15000000,nextPayment:{date:ymdOf(8),amount:5540000},monthlyObligation:5540000,loan:{monthlyPayment:5540000,endDate:ymdOf(7000),paymentsLeft:226,totalInterest:810000000}}),
];
const scheduleFx=():Row[]=>Array.from({length:12},(_,i)=>({n:i+1,date:ymdOf(-60+i*30),payment:5540000,interest:4800000-i*9000,principal:740000+i*9000,balance:498000000-i*740000,state:i<2?'past':i===2?'next':'future'}));
const overviewFx=():Row=>FX3.finance==='empty'?{totals:[],upcoming:[],counts:{debt:0,credit_card:0,loan:0}}:{totals:[{currency:'RUB',assets:0,owedToMe:1200000,totalDebt:528600000,monthlyObligations:9908000,netWorth:-527400000,count:4}],
  upcoming:[{id:'lb1',kind:'debt',name:'Долг Саше',counterparty:'Саша',direction:'i_owe',currency:'RUB',date:ymdOf(-2),amount:3000000,daysLeft:-2,overdue:true},{id:'lb3',kind:'credit_card',name:'Т-Банк',counterparty:null,direction:null,currency:'RUB',date:ymdOf(5),amount:828000,daysLeft:5,overdue:false},{id:'lb4',kind:'loan',name:'Ипотека',counterparty:null,direction:null,currency:'RUB',date:ymdOf(8),amount:5540000,daysLeft:8,overdue:false}],
  counts:{debt:2,credit_card:1,loan:1}};
const part3a:Record<string,(i:Row,h:Hooks)=>unknown>={
  'runtime.whoami':()=>({identity:{kind:'device',deviceId:'dev-pixel-8'},serverId:'gora-srv-1',profileId:'demo',protocolVersion:2,leaseEpoch:7,...(FX.viewer?{role:{preset:'viewer'}}:FX.none?{role:{preset:'custom',areas:{chats:'full',projects:'full'}}}:FX.closed?{role:{preset:'custom',areas:{chats:'full',files:'read'}}}:{})}),
  'people.list':()=>peopleRows(),'people.get':i=>{const row=peopleRows().find(p=>p.id===i.id)??peopleMany.find(p=>p.id===i.id);return row?personWire(row):null;},
  'people.followUpsDue':()=>peopleRows().filter(p=>p.nextFollowUpAt&&new Date(p.nextFollowUpAt).getTime()<=Date.now()).map(personWire),
  'people.interactionsList':i=>FX3.people==='few'&&/^person-new/.test(sid)?[]:[{id:'in1',personId:i.personId,type:'meet',summary:'Обсудили макеты главной страницы и сроки.',happenedAt:iso(-3),createdAt:iso(-3)},{id:'in2',personId:i.personId,type:'call',summary:'Короткий звонок про договор.',happenedAt:iso(-20),createdAt:iso(-20)}],
  'people.boardList':i=>FX3.people==='few'&&/^person-new/.test(sid)?[]:[{id:'fc1',personId:i.personId,type:'fact',title:'Не ест глютен',body:'Учитывать при выборе места',pinned:0,sortOrder:0}],
  'people.linksList':i=>FX3.people==='few'&&/^person-new/.test(sid)?[]:[{id:'pl1',fromPersonId:i.personId,toPersonId:'pe2',relation:'colleague',note:'Вместе делали сайт',direction:'out',peerId:'pe2',peerName:'Борис Лебедев',peerRelationship:'friend'}],
  'people.entityLinksList':()=>[],'people.updateProfile':()=>({ok:true}),'people.interactionAdd':i=>({id:id('in'),...i}),'people.update':i=>({...i}),'people.create':i=>{const row=person(99,i.name,i.relationship??'other',1,'','',null,null);peopleMany.push(row);return personWire(row);},'people.delete':()=>({ok:true}),
  'reminders.list':i=>i.includeDone?[...reminderFx(),...doneReminders()]:reminderFx(),
  'reminders.complete':i=>({...(reminderFx().find(r=>r.id===i.id)??{id:i.id}),status:'done',completedAt:stamp()}),'reminders.reopen':i=>({id:i.id,status:'open'}),'reminders.snooze':i=>({id:i.id,status:'open',snoozedUntil:i.until}),'reminders.create':i=>({id:id('rm'),status:'open',...i}),'reminders.update':i=>({id:i.id,status:'open',...i}),'reminders.delete':()=>({ok:true}),'reminders.upcoming':()=>[],
  'calendar.entriesList':()=>calendarFx(),
  'boards.list':()=>FX3.boardsEmpty?[]:boards,'boards.summary':()=>({b1:{open:6,done:3,overdue:1,dueToday:0},b2:{open:3,done:0,overdue:1,dueToday:1}}),'boards.membersList':()=>members,
  'boards.columnsList':i=>FX3.noColumns?[]:columns.filter(c=>c.boardId===i.boardId).sort((a,b)=>a.position-b.position),'boards.reorder':()=>({ok:true}),'boards.archive':()=>({ok:true}),'boards.restore':()=>({ok:true}),
  'goals.growth':()=>{if(FX3.growth==='old')throw new ApiError('NOT_FOUND','goals.growth');if(FX3.growth==='error')throw new ApiError('TUNNEL_CLOSED','goals.growth');return growthData();},
  'goals.get':i=>goalDetail(i.id),'goals.linkHabit':i=>({habitId:i.habitId,goalId:i.goalId}),'goals.milestoneUpdate':()=>({goal:goalWire('g1','Прочитать 24 книги'),completedNow:false}),'goals.milestoneAdd':()=>({goal:goalWire('g1','Прочитать 24 книги'),completedNow:false}),'goals.noteAdd':i=>({id:id('ev'),kind:'note',body:i.body}),'goals.link':()=>({goal:goalWire('g1','Прочитать 24 книги'),completedNow:false}),
  'habits.getGoodStatus':()=>goodStatus(),'habits.getBadStats':()=>badHabitsFx(),'habits.logsList':i=>habitLogs(i.habitId),
  'habits.relapsesList':i=>[{id:'rl1',habitId:i.habitId,happenedAt:iso(-12),note:'День рождения коллеги'},{id:'rl2',habitId:i.habitId,happenedAt:iso(-40),note:null}],
  'habits.commentsList':i=>[{id:'hc1',habitId:i.habitId,body:'С утра получается легче, чем вечером.',createdAt:iso(-2)},{id:'hc2',habitId:i.habitId,body:'Начал с пяти минут.',createdAt:iso(-9)}],
  'habits.commentAdd':i=>({id:id('hc'),habitId:i.habitId,body:i.body,createdAt:stamp()}),'habits.commentDelete':()=>({ok:true}),'habits.logToggle':()=>({ok:true}),'habits.relapseAdd':i=>({id:id('rl'),habitId:i.habitId}),'habits.relapseDelete':()=>({ok:true}),'habits.setPaused':()=>({ok:true}),'habits.archive':()=>({ok:true}),'habits.delete':()=>({ok:true}),
  'analytics.dates':()=>analyticsDates(),
  'analytics.day':i=>FX3.analytics==='missing'||FX3.analytics==='making'||FX3.analytics==='failed'?{date:i.date,status:'missing'}:FX3.analytics==='empty'?{date:i.date,status:'empty'}:FX3.analytics==='error'?{date:i.date,status:'error',error:'Аналитика недоступна: модель не ответила'}:analyticsReady(i.date),
  'analytics.generate':i=>{if(FX3.analytics==='making')throw new ApiError('TUNNEL_CLOSED','analytics.generate');return FX3.analytics==='failed'?{date:i.date,status:'error',error:'Модель не ответила за две минуты'}:analyticsReady(i.date);},'analytics.regenerate':i=>analyticsReady(i.date),
  'finance.accountsList':()=>FX3.finance==='empty'?[]:[...accounts,{id:'a3',name:'Старая карта',currency:'RUB',balance:0,archivedAt:day(-30)}],
  'finance.transactionsList':i=>FX3.finance==='empty'?[]:transactions.filter(t=>!i.accountId||t.accountId===i.accountId).sort((a,b)=>b.date.localeCompare(a.date)),
  'finance.transactionsRestore':()=>({ok:true}),'finance.accountsArchive':()=>({ok:true}),'finance.accountsDelete':()=>({ok:true}),'finance.accountsRestore':()=>({ok:true}),'finance.accountsReorder':()=>({ok:true}),
  'finance.liabilities.overview':()=>overviewFx(),'finance.liabilities.list':i=>FX3.finance==='empty'?[]:liabilities.filter(l=>l.kind===i.kind&&(i.includeClosed||!l.closed)),
  'finance.liabilities.get':i=>{const base=must(liabilities.find(l=>l.id===i.id),'ITEM_NOT_FOUND');return {...base,payments:base.id==='lb1'?[{id:'pm1',liabilityId:'lb1',date:ymdOf(-30),amount:1500000,note:'Первый взнос',transactionId:null}]:[],schedule:base.kind==='loan'?scheduleFx():undefined,purchases:base.kind==='credit_card'?[{transactionId:'x2',date:ymdOf(-1),amount:184050,category:'Продукты',note:'Супермаркет'},{transactionId:'x5',date:ymdOf(-4),amount:350000,category:'Кафе',note:null}]:undefined};},
  'finance.liabilities.update':i=>({...must(liabilities.find(l=>l.id===i.id),'ITEM_NOT_FOUND'),...i}),'finance.liabilities.paymentCreate':i=>({payment:{id:id('pm'),...i},liability:{...must(liabilities.find(l=>l.id===i.liabilityId),'ITEM_NOT_FOUND')}}),'finance.liabilities.paymentDelete':()=>({deleted:true}),'finance.liabilities.delete':()=>({deleted:true}),'finance.liabilities.create':i=>({...liabilities[0],id:id('lb'),...i}),
};
Object.assign(handlers,part3a);
// ---------- Главная: «Сводка» and «На сегодня» (diary.todayOverview); `home-day-empty` is a day with nothing planned ----------
const dayEmpty=/^home-day-empty/.test(sid);
const dayHabit=(n:string,name:string,doneToday:boolean,streak:number):Row=>({id:n,name,color:null,dueToday:true,doneToday,streak,week:[],month:[]});
const dayOverviewFx=():Row=>{
  const now=new Date(),ymd=`${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`;
  const none={done:0,total:0};
  return {date:ymd,weekday:now.getDay(),isWeekend:false,ownerName:'Алексей',weather:{place:'Москва',temperatureC:3,conditions:'Облачно',minC:1,maxC:5,fetchedAt:Date.now()},
    ring:dayEmpty?{habits:none,tasks:none,reminders:none,done:0,total:0,pct:null}:{habits:{done:1,total:3},tasks:{done:1,total:3},reminders:{done:1,total:2},done:3,total:8,pct:38},
    habits:dayEmpty?[]:[dayHabit('h1','Читать 30 минут',true,12),dayHabit('h2','Зарядка',false,5),dayHabit('h3','Пить воду',false,0)],
    milestone:null,goals:[],people:{followUps:[],birthdays:[]},tips:[],recap:{habitsDone:dayEmpty?0:1,tasksDone:0,remindersDone:0,diaryWritten:false},agents:[],lastDiary:null,agentsDone:[],peopleSuggested:[],weekAhead:[],money:null};
};
Object.assign(handlers,{'diary.todayOverview':()=>dayOverviewFx(),'habits.logToggle':()=>({ok:true})});

export const data={tasks,chats};
/** Unknown procedures answer like an empty list/ok so a screen never crashes the preview. */
export function fixtureRpc(path:string,input:unknown,hooks:Hooks):unknown{
  const handler=handlers[path];
  const body=(input&&typeof input==='object'?input:{}) as Row;
  if(handler)return JSON.parse(JSON.stringify(handler(body,hooks)??null));
  console.warn('[preview] no fixture for',path);
  return /(\.list|List)$/.test(path)?[]:null;
}
