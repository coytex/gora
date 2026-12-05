import React,{useEffect,useState} from 'react';
import {ScrollView,StyleSheet,Text,View} from 'react-native';
import {ActionSheet,Button,Chip,ConfirmSheet,EmptyState,EnterRow,ErrorState,HairRow,Icon,LoadingState,LockedNote,NoAccess,OfflineState,RefreshFailed,Roll,Segmented,Segments,Sheet,StateView,ToastProvider,ui,useToast,setToastLift} from '../src/ui';
import {Badge,type IconName} from '../src/ui-base';
import {SectionLabel} from '../src/components/Rows';
import {AutomationsKit} from './kit-automations';
import {ResultCard, type ResultItem} from '../src/components/ResultCard';
import {AgentNoteRow} from '../src/components/AgentNoteRow';
import {RunFailure} from '../src/components/RunFailure';
import {ContextMeter} from '../src/components/ContextMeter';
import {agentNoteOf} from '../src/gora/agent-origin';
import {providerFailureOf} from '../src/gora/chat-status';
import {contextMeterOf} from '../src/gora/context-usage';
import {iconNames} from '../src/icons';
import {setRole,resetAccess,type RoleForbidden} from '../src/gora/device-access';
import {WorkingDot,__setReducedMotion,useArrivals} from '../src/motion';
import {palette,space} from '../src/theme';
import {ProjectGlyph} from '../src/components/ProjectGlyph';
import {SwitchRow} from '../src/screens/settings/kit';
import {projectRows} from '../src/gora/chat-list';
import {archiveLine,archiveTitle,daysText} from '../src/gora/auto-archive';
import type {WaitingResult} from '../src/gora/contracts';

import {HelperKit} from './helper-kit';

export {KIT_SCREENS} from './kit-screens';

const noop=()=>{};
const result:WaitingResult={kind:'result',id:'card-1',projectId:'p1',projectName:'Сайт студии',chatId:'ch-1',chatName:'Переписать шапку сайта',summary:'Поправил шапку: логотип слева, меню справа, на телефоне меню прячется в кнопку.',createdAt:Date.now()-3600000,files:3,added:42,removed:11,sizes:['phone'],shotsAt:1,shotsFailed:false,state:'waiting',madeUp:[{key:'phone',kind:'phone',value:'+7 000 000-00-00',label:'Телефон',where:'шапка, справа',source:'scanned'}],madeUpPending:1,blocks:0};

function Page({title,children,pad=true}:{title:string;children:React.ReactNode;pad?:boolean}){
  return <View style={ui.screen}><Text style={[ui.title,s.title]}>{title}</Text><ScrollView contentContainerStyle={[pad&&s.pad,s.grow]}>{children}</ScrollView></View>;
}
function Hair(){
  return <Page title="Строки" pad={false}>
    <SectionLabel title="Один глиф на строку" count={4}/>
    <HairRow first icon="server" title="Сервер Gora" line="На связи · 3 устройства" chevron onPress={noop}/>
    <HairRow icon="plug" title="MCP-серверы" line="5 серверов · 1 нужен вход" chevron onPress={noop}/>
    <HairRow icon="book" title="Навыки и команды" value="12" chevron onPress={noop}/>
    <HairRow icon="trash" title="Очистить корзину" danger onPress={noop}/>
    <SectionLabel title="Длинные названия и крупный шрифт"/>
    <HairRow first lines={2} icon="folder" title="Очень длинное название папки, которое не помещается в одну строку на узком экране" line="Изменено вчера в 14:20 · 12 МБ" lineLines={2} onPress={noop}/>
    <HairRow lines={2} icon="clock" title="Без нажатия: просто строка с подписью" line="Вторая строка пояснения"/>
    <HairRow icon="lock" title="Недоступно для этой роли" disabled onPress={noop}/>
  </Page>;
}
const FORBID_AREA:RoleForbidden={area:'settings',reason:'area',role:'viewer'};
const FORBID_PATH:RoleForbidden={area:'files',reason:'path',role:'viewer'};
function Sheets({kind}:{kind:'sheet'|'action'|'confirm'}){
  const [open,setOpen]=useState(false);
  useEffect(()=>{const timer=setTimeout(()=>setOpen(true),300);return()=>clearTimeout(timer);},[]);
  return <Page title={kind==='confirm'?'Подтверждение':'Лист'}>
    <Text style={ui.body}>Лист поднимается пружиной без отскока, а уходит за 160 мс.</Text>
    <Button title="Открыть лист" onPress={()=>setOpen(true)}/>
    {kind==='sheet'?<Sheet visible={open} onClose={()=>setOpen(false)} title="Новая беседа" subtitle="Выберите проект" footer={<Button title="Создать" size="lg" onPress={()=>setOpen(false)}/>}>
      <HairRow first icon="folder" title="Gora Mobile" line="3 задачи" onPress={noop}/><HairRow icon="globe" title="Сайт студии" line="1 ждёт вас" onPress={noop}/><HairRow icon="wallet" title="Личный бюджет" onPress={noop}/>
    </Sheet>:kind==='action'?<ActionSheet visible={open} onClose={()=>setOpen(false)} title="Задача" subtitle="Собрать превью экранов" actions={[{label:'Открыть беседу',icon:'chat',onPress:noop},{label:'Остановить',icon:'stop',onPress:noop},{label:'Скрыть',icon:'archive',onPress:noop,selected:true},{label:'Недоступно',icon:'lock',disabled:true,onPress:noop},{label:'Удалить навсегда',icon:'trash',danger:true,onPress:noop}]}/>
    :<ConfirmSheet request={open?{title:'Отключить этот телефон?',text:'Чтобы вернуться, понадобится новый код.',confirm:'Отключить телефон',danger:true,onConfirm:noop}:null} onClose={()=>setOpen(false)}/>}
  </Page>;
}
const PROJECT_SEGMENTS=[{id:'chat',icon:'chat',label:'Чат'},{id:'tasks',icon:'tasks',label:'Задачи',badge:2},{id:'preview',icon:'globe',label:'Превью'},{id:'changes',icon:'diff',label:'Изменения'},{id:'project',icon:'grid',label:'Проект',badge:true}] as const;
function SegmentsKit(){
  const [segment,setSegment]=useState<string>('tasks'),[mode,setMode]=useState('active');
  return <Page title="Сегменты">
    <Segments items={PROJECT_SEGMENTS.map(item=>({...item}))} value={segment} onChange={setSegment}/>
    <Text style={ui.body}>Подпись только у активного, линия скользит.</Text>
    <Segmented options={[{value:'active',label:'Активные',count:3},{value:'wait',label:'Ждут'},{value:'done',label:'Готово',count:12}]} value={mode} onChange={setMode}/>
    <Segmented options={[{value:'a',label:'Телефон'},{value:'b',label:'Планшет'}]} value={mode==='done'?'b':'a'} onChange={noop}/>
  </Page>;
}
function RollKit(){
  const [n,setN]=useState(7);
  return <Page title="Числа">
    <View style={s.row}><Text style={ui.body}>Ждёт вас</Text><Roll value={n} style={s.big}/></View>
    <View style={s.row}><Button title="Больше" variant="secondary" onPress={()=>setN(value=>value+1)}/><Button title="Меньше" variant="secondary" onPress={()=>setN(value=>Math.max(0,value-1))}/><Button title="9 → 10" variant="secondary" onPress={()=>setN(n===9?10:9)}/></View>
    <View style={s.row}><Badge count={n}/><Chip label="Все" count={n} selected onPress={noop}/></View>
  </Page>;
}
function EnterKit(){
  const [items,setItems]=useState(['Gora','Сайт студии','Личный бюджет','Game Studio','Исследования']);
  const arrived=useArrivals(items);
  return <Page title="Строки" pad={false}>
    <View style={s.pad}><Button title="Добавить строку" variant="secondary" onPress={()=>setItems(list=>[`Новая беседа ${list.length}`,...list])}/></View>
    {items.map((name,index)=><EnterRow key={name} scope="kit-enter" itemKey={name} index={index} fresh={arrived.has(name)}><HairRow first={index===0} icon="chat" title={name} line="Только что" onPress={noop}/></EnterRow>)}
  </Page>;
}
function ToastKit({error}:{error?:boolean}){
  const toast=useToast();
  useEffect(()=>{setToastLift(60);const timer=setTimeout(()=>{if(error)toast.show('Не удалось отправить: нет связи','error');else toast.show('Беседа в архиве','success',{label:'Отменить',onPress:noop});},300);return()=>{clearTimeout(timer);setToastLift(0);};},[error,toast]);
  return <Page title="Тосты">
    <Button title="Обычный" variant="secondary" onPress={()=>toast.show('Скопировано')}/>
    <Button title="С «Отменить»" variant="secondary" onPress={()=>toast.show('Принято','success',{label:'Отменить',onPress:()=>toast.show('Возвращено','info')})}/>
    <Button title="Ошибка" variant="secondary" onPress={()=>toast.show('Не удалось отправить: нет связи','error')}/>
    <Text style={ui.body}>Тост над панелью вкладок; смахните вниз или в сторону, чтобы убрать.</Text>
  </Page>;
}
function IconsKit(){
  return <Page title="Глифы">
    <View style={s.grid}>{iconNames.filter(name=>name!=='vortex').map(name=><View key={name} style={s.cell}><Icon name={name as IconName} size={24} color={palette.ink} strokeWidth={1.7}/><Text numberOfLines={1} style={s.cellText}>{name}</Text></View>)}</View>
  </Page>;
}
function DotsKit(){
  return <Page title="Работают">
    {['Собрать превью','Проверить ссылки','Обновить главную'].map((name,index)=><HairRow key={name} first={index===0} leading={<WorkingDot/>} title={name} line="Работает · 2 мин"/>)}
    <View style={s.row}><Text style={ui.body}>Ждёт вас</Text><View style={s.dot}/></View>
  </Page>;
}
function Narrow(){
  const [segment,setSegment]=useState('tasks');
  return <View style={s.narrow}><Page title="320 dp" pad={false}>
    <Segments items={PROJECT_SEGMENTS.map(item=>({...item}))} value={segment} onChange={setSegment}/>
    <HairRow first lines={2} icon="folder" title="Очень длинное название папки на узком экране" line="Изменено вчера" lineLines={2} onPress={noop}/>
    <NoAccess info={FORBID_AREA} section="Настройки"/>
    <View style={s.pad}><ResultCard item={result} reload={noop} confirm={noop}/></View>
  </Page></View>;
}
function Reduced(){
  useEffect(()=>{__setReducedMotion(true);return()=>__setReducedMotion(false);},[]);
  const [n,setN]=useState(3),[open,setOpen]=useState(false);
  return <Page title="Без движения">
    <Text style={ui.body}>Числа, лист и тосты приходят сразу, без движения.</Text>
    <View style={s.row}><Roll value={n} style={s.big}/><Button title="Больше" variant="secondary" onPress={()=>setN(value=>value+1)}/></View>
    <Button title="Лист" onPress={()=>setOpen(true)}/>
    <Sheet visible={open} onClose={()=>setOpen(false)} title="Лист"><Text style={ui.body}>Появляется плавным затуханием.</Text></Sheet>
    <WorkingDot/>
  </Page>;
}

const jobMessage=(status:string,title:string,extra:Record<string,string>={})=>({role:'assistant',text:`[Gora] Background job: ${title} (${status==='running'?'started':status==='done'?'finished':status})`,metadata:{gora:'service-job',origin:{kind:'agent',from:'Gora',status:'info'},serviceJob:{runId:'run-'+status,kind:'structure.groups',title,status,...extra}}});
function ServiceNotesKit(){
  const notes=[
    jobMessage('running','Сгруппировать структуру проекта'),
    jobMessage('done','Сгруппировать структуру проекта',{summary:'Собрал 6 групп: каталог, корзина, оформление заказа, админка, страницы, общие модули.'}),
    jobMessage('failed','Разобрать шаги действия «Оформить заказ»',{reason:'Помощник остановился: не хватило места в контексте.'}),
    jobMessage('stopped','Прочитать шаги покупки'),
  ].map(message=>agentNoteOf(message as never)!);
  const update=agentNoteOf({role:'user',text:'[Task update] "Корзина: выбор доставки" (t1, codex/x) is done.\nReport: добавил выбор доставки и пересчёт суммы.'})!;
  return <Page title="Заметки в беседе"><View style={s.col}>{[...notes,update].map((note,index)=><AgentNoteRow key={index} note={note}/>)}</View></Page>;
}
const PROVIDER_RAW=[
  '[Outrun code: 402] Insufficient credits: the minimum for this request is $0.04, currently available $0.02. Add credits at the provider.',
  'HTTP 401: Invalid API key provided.',
  'HTTP 429 Too Many Requests: rate limit reached for this model.',
  'HTTP 503 Service Unavailable: the upstream provider is overloaded.',
  'Error: model "gpt-9" does not exist',
];
function ProviderErrorsKit(){
  return <Page title="Ошибки провайдера"><View style={s.col}>{PROVIDER_RAW.map(raw=>{
    const found=providerFailureOf(raw)!;
    return <RunFailure key={raw} reason={found.failure.reason} details={found.details} onRetry={noop} retryLabel={found.failure.retryLabel} onChangeModel={found.failure.canChangeModel?noop:undefined} onOpenProviders={found.failure.openProviders?noop:undefined}/>;
  })}</View></Page>;
}
const usage=(contextTokens:number,modelContextWindow=200000)=>[{role:'assistant',metadata:{contextTokens,modelContextWindow}}];
function ContextMeterKit({open=false}:{open?:boolean}){
  const rows=[['Свободно',usage(68000)],['Заполняется',usage(168000)],['Почти полно',usage(194000)]] as const;
  return <Page title="Контекст беседы"><View style={s.col}>{rows.map(([label,messages])=>{
    const value=contextMeterOf(messages as never,'claude-code','sonnet')!;
    return <View key={label} style={s.row}><Text style={ui.body}>{label}</Text><ContextMeter value={value} initiallyOpen={open&&label==='Заполняется'}/></View>;
  })}</View></Page>;
}
function PinsKit(){
  const now=Date.now(),h=3600000;
  const task=(id:string,status:string,title:string)=>({id,taskChatId:'c'+id,status,title,updatedAt:now-2*h} as never);
  const overview=[
    {id:'shop',name:'Оптовый магазин',tasks:[task('1','running','Корзина: выбор доставки')]},
    {id:'blog',name:'Блог студии',tasks:[task('2','done','Лента статей')]},
    {id:'crm',name:'CRM для мастерской',tasks:[task('3','done','Карточка клиента')]},
    {id:'docs',name:'Документация',tasks:[]},
  ] as never[];
  const rows=projectRows(overview,new Set(),now,new Set(['project:crm','project:docs']),new Map([['blog',now-h],['crm',now-30*h],['docs',now-90*h]]));
  return <Page title="Чаты" pad={false}>
    <SectionLabel title="Проекты" count={rows.length}/>
    {rows.map((row,index)=><HairRow key={row.project.id} first={index===0} title={row.project.name} line={row.line} lineIcon={row.pinned?'pin':undefined} leading={<ProjectGlyph seed={row.project.id}/>} chevron onPress={noop}/>)}
    <Text style={[ui.body,s.title]}>Закреплённые идут первыми, в порядке закрепления: так же, как на компьютере.</Text>
  </Page>;
}
function ArchiveKit({on,days=7}:{on:boolean;days?:number}){
  const [value,setValue]=useState(on),[n,setN]=useState(days),[open,setOpen]=useState(false);
  const status={days:value?n:null,upcoming:value?{count:3,at:Date.now()+30*3600000}:null};
  return <Page title="Настройки проекта" pad={false}>
    <SectionLabel title="Агенты"/>
    <HairRow first title="Движок проекта" value="Claude · Opus" chevron onPress={noop}/>
    <SwitchRow title={archiveTitle(status.days)} line={archiveLine(status)} value={value} onChange={setValue}/>
    {value?<HairRow title="Через сколько дней" value={daysText(n)} chevron onPress={()=>setOpen(true)}/>:null}
    <ActionSheet visible={open} onClose={()=>setOpen(false)} title="Через сколько дней" actions={[1,3,7,14,30].map(d=>({label:daysText(d),selected:d===n,onPress:()=>setN(d)}))}/>
  </Page>;
}

export function Kit({id,role}:{id:string;role:string|null}){
  useEffect(()=>{resetAccess();if(role==='viewer'||id==='kit-result-viewer')setRole({preset:'viewer',areas:{chats:'read',projects:'read',terminal:'none',files:'read',hub:'read',settings:'none',devices:'none',mac:'none',vault:'none'}});},[id,role]);
  let body:React.ReactNode;
  switch(id){
    case 'kit-hairrows':body=<Hair/>;break;
    case 'kit-state-loading':body=<Page title="Загрузка" pad={false}><LoadingState rows={6}/></Page>;break;
    case 'kit-state-empty':body=<Page title="Пусто"><EmptyState icon="bell" title="Напоминаний пока нет" hint="Добавьте первое — или попросите ассистента." actionLabel="Новое напоминание" onAction={noop}/></Page>;break;
    case 'kit-state-error':body=<Page title="Ошибка"><ErrorState what="чаты" detail="Связь с сервером прервалась. Нажмите «Повторить»." onRetry={noop}/></Page>;break;
    case 'kit-state-offline':body=<Page title="Нет связи"><OfflineState onRetry={noop}/></Page>;break;
    case 'kit-state-noaccess':body=<Page title="Настройки"><NoAccess info={FORBID_AREA} section="Настройки" onBack={noop}/></Page>;break;
    case 'kit-state-noaccess-path':body=<Page title="Файлы"><NoAccess info={FORBID_PATH} section="Файлы"/></Page>;break;
    case 'kit-state-refresh':body=<Page title="Чаты" pad={false}><RefreshFailed onRetry={noop}/><HairRow first icon="chat" title="Gora" line="Только что" onPress={noop}/><HairRow icon="folder" title="Сайт студии" line="3 задачи"/><StateView title="Данные остаются на экране" icon="info"/></Page>;break;
    case 'kit-sheet':body=<Sheets kind="sheet"/>;break;
    case 'kit-actionsheet':body=<Sheets kind="action"/>;break;
    case 'kit-confirm':body=<Sheets kind="confirm"/>;break;
    case 'kit-segments':body=<SegmentsKit/>;break;
    case 'kit-roll':body=<RollKit/>;break;
    case 'kit-enter':body=<EnterKit/>;break;
    case 'kit-toast':body=<ToastKit/>;break;
    case 'kit-toast-error':body=<ToastKit error/>;break;
    case 'kit-result-auto':{
      const base={...result,autoApply:true,madeUp:[],madeUpPending:0,sizes:[]} as ResultItem;
      const items:ResultItem[]=[
        {...base,id:'a1',chatName:'Оптовый магазин: сведение',summary:'Магазин собран: лендинг с hero, каталог, корзина, оформление заказа.',state:'accepted',applied:{at:Date.now()-600000,auto:true},includes:Array.from({length:19},(_,i)=>({chatId:'t'+i,chatName:'Задача '+i}))} as unknown as ResultItem,
        {...base,id:'a2',chatName:'Корзина: выбор доставки',summary:'Добавлен выбор доставки и пересчёт суммы.'} as ResultItem,
        {...base,id:'a3',chatName:'Админка: ступени цен',summary:'Ступени цен в карточке товара.',applyError:{code:'conflict',conflicts:['apps/web/src/App.tsx','apps/web/src/api/hooks.ts'],at:Date.now(),agentAsked:true}} as ResultItem,
        {...base,id:'a4',chatName:'Инфостраницы',summary:'Страницы «Доставка» и «Оплата».',applyError:{code:'main-dirty',conflicts:[],at:Date.now(),agentAsked:false}} as ResultItem,
        {...base,id:'a5',chatName:'Новая иконка проекта',summary:'Иконка в шапке.',state:'rejected',undoneAt:Date.now()-7200000} as unknown as ResultItem,
      ];
      body=<Page title="Результаты">{items.map(item=><View key={item.id} style={{marginBottom:12}}><ResultCard item={item} reload={noop} confirm={noop} variant="project"/></View>)}</Page>;break;
    }
    case 'kit-result':case 'kit-result-viewer':body=<Page title="Ждёт вас"><ResultCard item={result} reload={noop} confirm={noop}/><LockedNote text="Решения принимает владелец"/></Page>;break;
    case 'kit-service-notes':body=<ServiceNotesKit/>;break;
    case 'kit-provider-errors':body=<ProviderErrorsKit/>;break;
    case 'kit-context-meter':body=<ContextMeterKit/>;break;
    case 'kit-context-sheet':body=<ContextMeterKit open/>;break;
    case 'kit-helper-steps':case 'kit-helper-steps-done':case 'kit-helper-steps-gone':case 'kit-background-helper':case 'kit-background-helper-done':case 'kit-agents-helpers':case 'kit-task-step':body=<HelperKit id={id}/>;break;
    case 'kit-pins':body=<PinsKit/>;break;
    case 'kit-archive-switch':body=<ArchiveKit on/>;break;
    case 'kit-archive-off':body=<ArchiveKit on={false}/>;break;
    case 'kit-icons':body=<IconsKit/>;break;
    case 'kit-dots':body=<DotsKit/>;break;
    case 'kit-narrow':body=<Narrow/>;break;
    case 'kit-reduced':body=<Reduced/>;break;
    default:if(id.startsWith('kit-automations')){body=<AutomationsKit id={id}/>;break;}
      body=<Page title="Набор"><Text style={ui.body}>Нет такого примера.</Text></Page>;
  }
  return <ToastProvider>{body}</ToastProvider>;
}
const s=StyleSheet.create({
  title:{paddingHorizontal:space.lg,paddingTop:12},pad:{paddingHorizontal:space.lg,paddingVertical:space.md,gap:space.md},grow:{flexGrow:1},col:{gap:space.md},
  row:{flexDirection:'row',alignItems:'center',gap:space.md,flexWrap:'wrap'},big:{fontSize:28,lineHeight:34,fontWeight:'700',color:palette.ink},
  grid:{flexDirection:'row',flexWrap:'wrap'},cell:{width:'25%',alignItems:'center',gap:4,paddingVertical:10},cellText:{fontSize:10,color:palette.muted},
  dot:{width:8,height:8,borderRadius:4,backgroundColor:palette.accent},narrow:{width:320,alignSelf:'center',flex:1,borderLeftWidth:1,borderRightWidth:1,borderColor:palette.line},
});
