import type {Chat,MessageDetail,TranscriptMessage} from '../src/gora/contracts/types';

/**
 * Agent-log fixtures (mobile/agent-log): a 100-step answer with every kind of step (a nested subagent, a todo list, a failed and an
 * interrupted command, a cut result the sheet can load in full), long Markdown with a code block and a wide table, a question and a plan.
 */
const minutes=(n:number)=>new Date(Date.now()-n*60000).toISOString();
export const LOG_CHATS:Chat[]=[
  {id:'ch-log',name:'Журнал агента · 100 шагов',projectId:'p5',kind:'workspace',updatedAt:minutes(1),archivedAt:null},
  {id:'ch-ask',name:'Вопрос агента',projectId:'p5',kind:'workspace',updatedAt:minutes(2),archivedAt:null},
  {id:'ch-plan',name:'План агента',projectId:'p5',kind:'workspace',updatedAt:minutes(3),archivedAt:null},
  {id:'ch-approval',name:'Одобрение инструмента',projectId:'p5',kind:'workspace',updatedAt:minutes(4),archivedAt:null},
  {id:'ch-cards',name:'Несколько решений',projectId:'p5',kind:'workspace',updatedAt:minutes(5),archivedAt:null},
  {id:'ch-expired',name:'Вопрос без ответа',projectId:'p5',kind:'workspace',updatedAt:minutes(6),archivedAt:null},
];
const FULL=new Map<string,MessageDetail>();
let part=0;
type Extra={state?:string;parent?:string;error?:string;full?:unknown};
function tool(label:string,input:unknown,output?:unknown,extra:Extra={}):MessageDetail{
  const id='t'+part;
  const text=[`Вход: ${JSON.stringify(input)}`,output!==undefined?`Результат: ${JSON.stringify(output)}`:'',extra.error?`Ошибка: ${JSON.stringify(extra.error)}`:''].filter(Boolean).join('\n');
  const detail:MessageDetail={id,kind:'tool',label,text,state:extra.state??(extra.error?'output-error':output!==undefined?'output-available':'input-available'),part:part++,parent:extra.parent};
  if(extra.full!==undefined)FULL.set(id,{...detail,text:`Вход: ${JSON.stringify(input)}\nРезультат: ${JSON.stringify(extra.full)}`});
  return detail;
}
const lines=(n:number,make:(i:number)=>string)=>Array.from({length:n},(_,i)=>make(i)).join('\n');
const FILES=['src/gora/chat.ts','src/components/AnswerCard.tsx','src/screens/chat/Conversation.tsx','src/gora/projects.ts','src/ui.tsx','src/native.ts','src/gora/GoraNative.ts','src/screens/ChatsScreen.tsx','android/app/src/main/java/com/gora/mobile/live/OkHttpGoraClient.kt','android/app/src/main/java/com/gora/mobile/live/MessageDetails.kt','src/gora/contracts/types.ts','src/theme.ts'];
function buildLog():MessageDetail[]{
  part=0;FULL.clear();
  const out:MessageDetail[]=[];
  out.push({id:'r0',kind:'reasoning',label:'Рассуждение',text:'Сначала пойму, где синхронизация теряет сообщения: посмотрю, как телефон просит страницы истории и что делает с ответом.\n\nПотом проверю, что сервер отдаёт «сжатые» части, и сделаю так, чтобы телефон умел дозагрузить обрезанный результат шага.\n\n'+lines(20,i=>`Соображение ${i+1}: страницы приходят от новых к старым, поэтому граница страницы может сдвинуться, если страница урезана по размеру.`),state:'complete',part:part++});
  out.push(tool('TodoWrite',{todos:[{content:'Найти причину потери сообщений',status:'completed',activeForm:'Ищу причину'},{content:'Исправить загрузку страниц истории',status:'completed',activeForm:'Исправляю'},{content:'Добавить дозагрузку обрезанных шагов',status:'in_progress',activeForm:'Добавляю дозагрузку'},{content:'Прогнать тесты',status:'pending',activeForm:'Прогоняю тесты'},{content:'Собрать отчёт',status:'pending',activeForm:'Собираю отчёт'}]},'ok'));
  for(let i=0;i<12;i++)out.push(tool('Read',{file_path:'/srv/files/workspaces/app/'+FILES[i%FILES.length]},lines(30,n=>`${String(n+1).padStart(5)}\texport const line${n} = ${n};`)));
  for(let i=0;i<4;i++)out.push(tool('Grep',{pattern:['olderMessages','getSubChatMessagesPage','historyStart','compact'][i],path:'src'},lines(6,n=>`src/gora/chat.ts:${40+n*7}: const page = await bridge.olderMessages(sub, before, limit);`)));
  // a subagent with steps nested under it
  out.push(tool('Task',{description:'Найти все места, где читается detail.text',prompt:'Найди в проекте все места, где читается detail.text, и перечисли, какие из них зависят от формата «Вход:/Результат:». Не меняй файлы.\n'+lines(8,i=>`Условие ${i+1}: отчитайся коротко.`)},'Нашёл три места: stepsOf в chat.ts, lessonOpenIn в lesson.ts и AssistantOverlay. Формат «Вход:/Результат:» нужен всем трём, поэтому текст деталей остаётся прежним.',{state:'output-available'}));
  const taskId=out[out.length-1].id;
  out.push(tool('Grep',{pattern:'detail.text',path:'src'},'src/gora/chat.ts:161\nsrc/gora/lesson.ts:22\nsrc/assistant/AssistantOverlay.tsx:400',{parent:taskId}));
  out.push(tool('Read',{file_path:'/srv/files/workspaces/app/src/gora/lesson.ts'},lines(12,n=>`${n+1}\tconst x${n} = 1;`),{parent:taskId}));
  out.push(tool('Bash',{command:'grep -rn "Результат:" src | head',description:'Где разбирается «Результат:»'},{stdout:'src/gora/lesson.ts:23: // Результат: {...}',stderr:'',exitCode:0},{parent:taskId}));
  out.push(tool('WebSearch',{query:'react native selectable text long press parent pressable android'},'Links: [{"title":"Text selectable","url":"https://reactnative.dev/docs/text#selectable"},{"title":"Pressable","url":"https://reactnative.dev/docs/pressable"}]'));
  out.push(tool('WebFetch',{url:'https://reactnative.dev/docs/pressable',prompt:'onLongPress'},'Pressable поддерживает onLongPress с delayLongPress (по умолчанию 500 мс).'));
  // edits
  out.push(tool('Edit',{file_path:'/srv/files/workspaces/app/src/gora/chat.ts',old_string:"    ok:failed(detail.state)?false:!live||/output-available|complete|done|result/.test(detail.state)?true:undefined}));",new_string:"    // an unfinished tool of a finished answer is «interrupted», never a green check\n    status:failed(detail.state)?'error':doneState(detail.state)?'done':live?'running':'interrupted'}));"},'The file src/gora/chat.ts has been updated.'));
  out.push(tool('MultiEdit',{file_path:'/srv/files/workspaces/app/src/components/AnswerCard.tsx',edits:[{old_string:"const mainSteps = answer.steps.filter(step => !step.scope || step.scope === 'main');",new_string:'const mainSteps = tools.length ? rows : answer.steps;'},{old_string:'<Text style={s.timelineText}>',new_string:'<ToolRow step={step} onOpen={open}/>'}]},'Applied 2 edits'));
  out.push(tool('Write',{file_path:'/srv/files/workspaces/app/src/components/ToolStep.tsx',content:lines(24,n=>`export const row${n} = ${n};`)},'File created successfully'));
  out.push(tool('apply_patch',{input:"*** Begin Patch\n*** Update File: android/app/src/main/java/com/gora/mobile/live/DisplayMetadata.kt\n@@\n-.take(4096))\n+.take(limits.string))\n@@\n-return if(out.length>8192) out.take(8192)\n+return if(out.length>limits.total) out.take(limits.total)\n*** Add File: android/app/src/main/java/com/gora/mobile/live/ToolParts.kt\n+package com.gora.mobile.live\n+object ToolParts\n*** End Patch"},'Success. Updated the following files:\nM DisplayMetadata.kt\nA ToolParts.kt'));
  // commands
  out.push(tool('Bash',{command:'npm run typecheck',description:'Проверка типов'},{stdout:'> gora-mobile@2.0.0 typecheck\n> tsc --noEmit\n',stderr:'',exitCode:0}));
  out.push(tool('Bash',{command:'npm test -- --silent',description:'Тесты'},{stdout:lines(40,n=>`PASS src/gora/__tests__/suite${n}.test.ts`)+'\n\nTest Suites: 40 passed, 40 total\nTests:       212 passed, 212 total',stderr:'',exitCode:0}));
  out.push(tool('Bash',{command:'cd android && ./gradlew :app:testDebugUnitTest',description:'JVM-тесты'},{stdout:lines(14,n=>`> Task :app:compileDebugKotlin${n}`),stderr:"e: MessageDetails.kt:41:9 Unresolved reference: DisplayMetadata\nFAILURE: Build failed with an exception.\n* What went wrong:\nExecution failed for task ':app:compileDebugKotlin'.",exitCode:1}));
  // a cut result: the head is all the phone has until it fetches the whole part
  const big=lines(1800,n=>`    at frame${n} (src/gora/chat.ts:${n}:12)`);
  out.push(tool('Bash',{command:'node --stack-trace-limit=2000 scripts/repro.js 2>&1',description:'Воспроизведение со стеком'},{__goraTruncated:true,bytes:184320,head:big.slice(0,2000)},{full:{stdout:big,stderr:'',exitCode:0}}));
  out.push(tool('Bash',{command:'git status --short'},{stdout:' M src/gora/chat.ts\n M src/components/AnswerCard.tsx\n?? src/components/ToolStep.tsx',stderr:'',exitCode:0}));
  // pad to 99 steps with realistic repetition, then one that never finished
  const pad=['Read','Grep','Edit','Bash'];
  while(out.length<99){
    const k=out.length%4,n=out.length;
    if(k===0)out.push(tool('Read',{file_path:'/srv/files/workspaces/app/'+FILES[n%FILES.length]},lines(8,m=>`${m}\tline`)));
    else if(k===1)out.push(tool('Grep',{pattern:`pattern${n}`,path:'src'},`src/x${n}.ts:1: hit`));
    else if(k===2)out.push(tool('Edit',{file_path:'/srv/files/workspaces/app/'+FILES[n%FILES.length],old_string:`const a${n} = 1;`,new_string:`const a${n} = 2;`},'ok'));
    else out.push(tool('Bash',{command:`echo step ${n}`},{stdout:`step ${n}`,stderr:'',exitCode:0}));
  }
  void pad;
  out.push(tool('Bash',{command:'npm run preview:build',description:'Сборка превью'},undefined,{state:'input-available'}));
  return out;
}
const TABLE='| Слой | Что хранит | Откуда читает | Когда обновляется | Размер страницы | Комментарий |\n|---|---|---|---|---|---|\n| Телефон | кэш истории в памяти | сервер по RPC | при открытии беседы и прокрутке вверх | 40 сообщений | Страницы приходят от новых к старым |\n| Сервер | транскрипт беседы | база агентов | при каждом ответе агента | до 512 КБ на страницу | Тяжёлые части шагов заменяются заголовком |\n| Агент | временный файл запуска | диск | во время работы | — | После завершения переносится в базу |';
const LONG_ANSWER=`## Что было не так

Телефон просил страницы истории **целиком**, поэтому беседа с длинным журналом агента открывалась по минуте. Теперь сервер отдаёт страницы «сжатыми», а тяжёлые результаты шагов телефон дозагружает по нажатию.

\`\`\`ts
export async function loadToolPart(subChatId: string, messageIndex: number, step: ToolStep) {
  const result = await bridge.toolPart(subChatId, messageIndex, step.part);
  const [full] = stepsOf([{...result.detail, id: step.id}], false);
  return {step: {...full, index: step.index}, cut: result.truncated};
}
\`\`\`

### Как это устроено

${TABLE}

1. Страница истории приходит с признаком \`compact\` и не больше 512 КБ.
2. Результат шага длиннее 4 КБ заменяется заголовком; под ним кнопка «Загрузить полностью».
3. Если сервер старый, телефон просит страницы по-старому.

> Прервавшийся шаг теперь красный, а не зелёный: сразу видно, где ответ оборвался.

Подробности — в [описании контракта](https://reactnative.dev/docs/pressable).`;
function logHistory():TranscriptMessage[]{
  const details=buildLog();
  return [
    {id:'lg-1',role:'user',text:'Разберись, почему при длинных беседах телефон открывает историю по минуте, и почини.',details:[],at:minutes(60*30)},
    {id:'lg-2',role:'assistant',text:'Нашёл причину, детали ниже.',details:[{id:'x',kind:'reasoning',label:'Рассуждение',text:'Короткое размышление.',state:'complete',part:0}],at:minutes(60*30-5)},
    {id:'lg-3',role:'user',text:'Хорошо. Теперь сделай полный разбор и прогони всё.',details:[],at:minutes(40)},
    {id:'lg-4',role:'assistant',text:LONG_ANSWER,details,at:minutes(12)},
  ];
}
const askHistory=():TranscriptMessage[]=>{part=0;return [
  {id:'ak-1',role:'user',text:'Поправь формат дат в списке бесед.',details:[],at:minutes(30)},
  {id:'ak-2',role:'assistant',text:'Мне нужно ваше решение, прежде чем править.',at:minutes(28),details:[
    tool('Read',{file_path:'/srv/files/workspaces/app/src/screens/ChatsScreen.tsx'},'ok'),
    tool('AskUserQuestion',{questions:[
      {header:'Формат дат',question:'Как показывать время обновления в списке бесед?',multiSelect:false,options:[{label:'Относительно («5 мин назад»)',description:'Лучше для свежих бесед, старые превращаются в дату'},{label:'Всегда датой и временем',description:'Одинаково для всех, но длиннее'},{label:'Только время сегодня, иначе дата'}]},
      {header:'Группировка',question:'Группировать беседы по дням?',multiSelect:false,options:[{label:'Да'},{label:'Нет'}]},
      {header:'Дополнительно',question:'Что ещё показать в строке беседы?',multiSelect:true,options:[{label:'Статус задачи'},{label:'Последнее сообщение'},{label:'Модель'}]},
    ]},'Answer questions?',{error:'Нет интерфейса для вопросов'}),
  ]},
];};
const planHistory=():TranscriptMessage[]=>{part=0;return [
  {id:'pl-1',role:'user',text:'Подготовь план миграции на новый формат транскриптов.',details:[],at:minutes(30)},
  {id:'pl-2',role:'assistant',text:'План готов, жду решения.',at:minutes(28),details:[
    tool('Grep',{pattern:'getSubChatMessagesPage',path:'src'},'src/gora/chat.ts:1'),
    tool('ExitPlanMode',{plan:'## Миграция транскриптов\n\n1. Добавить `compact` в запрос страниц истории.\n2. Научить телефон показывать обрезанные результаты шагов.\n3. Подключить `getSubChatToolPart` для «Загрузить полностью».\n4. Проверить на старом сервере: телефон просит страницы по-старому.\n\nРиск: страницы меньше 40 сообщений — стык страниц нужно сшивать.'},'User has approved your plan',{error:'Нет интерфейса одобрения'}),
  ]},
];};
const approvalHistory=():TranscriptMessage[]=>{part=0;return [
  {id:'ap-1',role:'user',text:'Пересобери приложение и прогони тесты.',details:[],at:minutes(8)},
  {id:'ap-2',role:'assistant',text:'Чтобы продолжить, мне нужно запустить сборку.',at:minutes(7),details:[
    tool('Read',{file_path:'/srv/files/workspaces/app/package.json'},'ok'),
    tool('Bash',{command:'cd /srv/files/workspaces/app && npm run build && npm test -- --silent'},undefined,{state:'approval-requested'}),
  ]},
];};
const cardsHistory=():TranscriptMessage[]=>{part=0;return [
  {id:'cd-1',role:'user',text:'Подготовь релиз 2.0.0-beta.50.',details:[],at:minutes(9)},
  {id:'cd-2',role:'assistant',text:'Нужны три решения от вас.',at:minutes(8),details:[
    tool('AskUserQuestion',{questions:[{header:'Версия',question:'Какую версию выпускаем?',multiSelect:false,options:[{label:'2.0.0-beta.50'},{label:'2.0.0-rc.1'}]}]},undefined,{error:'Нет интерфейса для вопросов'}),
    tool('Bash',{command:'git tag v2.0.0-beta.50'},undefined,{state:'approval-requested'}),
    tool('Edit',{file_path:'package.json',old_string:'beta.49',new_string:'beta.50'},undefined,{state:'approval-requested'}),
  ]},
];};
const expiredHistory=():TranscriptMessage[]=>{part=0;return [
  {id:'ex-1',role:'user',text:'Поправь тему оформления.',details:[],at:minutes(70)},
  {id:'ex-2',role:'assistant',text:'Не дождался ответа и продолжил сам: оставил светлую тему.',at:minutes(60),details:[
    tool('AskUserQuestion',{questions:[{question:'Какую тему оставить?',options:[{label:'Светлую'},{label:'Тёмную'}]}]},'Timed out'),
  ]},
];};
export function logHistoryFor(chatId:string):TranscriptMessage[]|null{
  return chatId==='ch-log'?logHistory():chatId==='ch-ask'?askHistory():chatId==='ch-plan'?planHistory():chatId==='ch-approval'?approvalHistory():chatId==='ch-cards'?cardsHistory():chatId==='ch-expired'?expiredHistory():null;
}
/** What `chats.getSubChatToolPart` would answer for a cut step of the 100-step message (message index 3 of the fixture chat). */
export function fullPart(detailId:string):MessageDetail|null{return FULL.get(detailId)??null;}
