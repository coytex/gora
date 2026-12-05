import React,{useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {AppState,KeyboardAvoidingView,Linking,Platform,StyleSheet,View} from 'react-native';
import {SafeAreaProvider,SafeAreaView} from './src/SafeArea';
import {AccountContext,Native} from './src/native';
import {hydrateNav,navSnapshot,rememberStack,rememberTab,touchNav} from './src/gora/nav-state';
import './src/screens/chat/restorable';
import './src/screens/project/register';
import './src/screens/settings/register';
import {registerRoute} from './src/gora/cross-routes';
import {Button,StateView,ToastProvider,setToastLift,ui} from './src/ui';
import {useNav} from './src/nav';
import {TabStacks,useTabsNav} from './src/tab-shell';
import {useKeyboardVisible} from './src/keyboard';
import {FadeIn} from './src/motion';
import {TabsContext,dockInsetFor,type TabId} from './src/tabs';
import {metrics} from './src/motion';
import {recheckAccess,resetAccess} from './src/gora/device-access';
import {resetCapabilities} from './src/gora/capabilities';
import {resetAutomationsSupport} from './src/gora/automations';
import {chainFor} from './src/deeplinks';
import {WaitingShare} from './src/gora/waiting-share';
import {waitingNative} from './src/gora/waiting-native';
import {HomeScreen} from './src/screens/HomeScreen';
import {ChatsScreen} from './src/screens/ChatsScreen';
import {ensureNotifications} from './src/screens/files/FilesScreens';
import {SpacesScreen} from './src/screens/spaces/SpacesScreens';
import {MoreScreen} from './src/screens/MoreScreen';
import {SettingsScreen} from './src/screens/SettingsScreen';
import {HubScreen} from './src/screens/chat/ChatScreens';
import {RemindersScreen} from './src/screens/life/RemindersScreen';
import {CalendarScreen} from './src/screens/life/CalendarScreen';
import {resyncNotifications} from './src/gora/life';
import {notifications,type NotificationTarget} from './src/gora/device';
import {assistant} from './src/gora/assistant';
import {followSystemTheme} from './src/theme';
import {PairingScreen} from './src/screens/PairingScreen';
import {Reconnect} from './src/screens/Reconnect';
import {ErrorBoundary} from './src/components/ErrorBoundary';
import {PostPairSheet} from './src/components/PostPairSheet';
import {useAutoLock} from './src/gora/auto-lock';
import {accountKey,startSession,useSession} from './src/gora/session';
import {useChatsBadge} from './src/gora/attention';
import {useAgentsWorking} from './src/gora/agents-working';
import {approvalsOf} from './src/gora/waiting';
import {useDeviceAccess} from './src/gora/device-access';
import {useLayerOpen} from './src/gora/back';
import {useWidgetSync} from './src/gora/widgets';
import {WidgetOpener} from './src/screens/WidgetOpener';
import {useWaitingList} from './src/screens/WaitingScreen';
import {AllTasksScreen} from './src/screens/AllTasksScreen';
import {TaskChatScreen} from './src/screens/chat/ChatScreens';
import {ChatScreen} from './src/screens/chat/ChatScreens';
import {TabBar} from './src/components/TabBar';
import {useBarForced} from './src/gora/bar-hide';
import {AiDock} from './src/components/AiDock';
import {AgentsSheet} from './src/components/AgentsSheet';
import {UpdatedToast} from './src/components/UpdateBanner';
import type {AgentRow} from './src/gora/agents-working';
import {TAB_LIST} from './src/tabs';
import {hydrateModules,useModulesSync} from './src/gora/modules';
import {MiniPlayer} from './src/components/Player';
import {projectOfRequest,setHandoffOpener} from './src/gora/handoff';


function AppContent(){
  const session=useSession();
  useEffect(()=>startSession(),[]);
  // Home-screen widgets: publish the local snapshot while connected, clear it when unpaired (src/gora/widgets.ts).
  useWidgetSync(session.phase,session.enrollmentsCount);
  // Modules the owner turned off on the desktop: followed on connect, on return to the app and by a slow poll (src/gora/modules.ts).
  useModulesSync(session.phase==='connected');
  // Following the system theme: when Android switches light/dark, rebuild the UI with the matching palette.
  useEffect(()=>followSystemTheme(()=>Native.reloadUi()),[]);
  const enrolled=session.enrollmentsCount>0;
  const connected=session.phase==='connected'||(session.phase==='connecting'&&!!session.identity);
  // 2.0.0-beta.41: the last screen of this account is read (cold start) before the tabs mount, so they open where the owner was.
  const account=connected?accountKey(session):'';
  const [navFor,setNavFor]=useState('');
  useEffect(()=>{if(!account)return;let live=true;void Promise.all([hydrateNav(account),hydrateModules(account)]).finally(()=>{if(live)setNavFor(account);});return()=>{live=false;};},[account]);
  const navReady=!connected||navFor===account;
  return <SafeAreaView style={ui.screen} edges={['top','bottom']}>
    <KeyboardAvoidingView style={s.fill} behavior={Platform.OS==='ios'?'padding':undefined}>
    {session.phase==='boot'||!navReady?<View style={s.boot}><StateView icon="shield" title="Открываем Gora" loading/></View>
      :connected?<AccountContext.Provider value={accountKey(session)}><ToastProvider><FadeIn key={accountKey(session)}><Tabs/></FadeIn></ToastProvider></AccountContext.Provider>
      :enrolled?<ToastProvider><FadeIn><Reconnect/></FadeIn></ToastProvider>
      :<ToastProvider><FadeIn><PairingScreen/></FadeIn></ToastProvider>}
    </KeyboardAvoidingView>
  </SafeAreaView>;
}

function Tabs(){
  const session=useSession();
  const restored=useRef(navSnapshot()).current;
  // The names the project screen shows until it has its own title: what the overview (read for the pill) already knows.
  const names=useRef(new Map<string,string>());
  const projectName=useCallback((projectId:string)=>names.current.get(projectId)??null,[]);
  const nav=useTabsNav(restored,projectName);
  const {tab,go,nested,openProfile,openProject,openChain}=nav;
  const allTabs=useMemo(()=>TAB_LIST.filter(item=>nav.tabs.includes(item.id)),[nav.tabs]);
  const typing=useKeyboardVisible(),access=useDeviceAccess();
  // D43: five minutes in the background and Gora locks itself (the same screen as «Заблокировать сейчас»).
  useAutoLock();
  useEffect(()=>rememberTab(tab),[tab]);
  useEffect(()=>{const sub=AppState.addEventListener('change',state=>{if(state==='active')touchNav();});return()=>sub.remove();},[]);
  // The floating «Агенты в работе · N» (A30): one number for the tasks, helpers and answers at work; its sheet is A05.
  const [agentsOpen,setAgentsOpen]=useState(false),[dock,setDock]=useState(0),[barHeight,setBarHeight]=useState<number>(metrics.tabBar),[miniHeight,setMiniHeight]=useState(0);
  const agents=useAgentsWorking({watching:agentsOpen});
  useEffect(()=>{names.current=new Map(agents.raw.projects.map(project=>[project.id,project.name]));},[agents.raw.projects]);
  const forced=useBarForced();
  const barHidden=!!nested[tab]||typing||forced.hidden;
  // The pill steps aside for any open sheet (this one and every other), the keyboard and a pushed page.
  const sheetOpen=useLayerOpen('sheet');
  const pillOn=!barHidden&&!agentsOpen&&!sheetOpen&&agents.count>0;
  const dockInset=pillOn?dockInsetFor(dock):0;
  const tabsValue=useMemo(()=>({tab,go,openProfile,openProject,openChain,setDock,dockInset}),[tab,go,openProfile,openProject,openChain,dockInset]);
  // Toasts sit above the bar and the pill, whichever are showing.
  useEffect(()=>{setToastLift(forced.hidden?forced.lift:barHidden?0:barHeight+miniHeight+dockInset);return()=>setToastLift(0);},[barHidden,barHeight,miniHeight,dockInset,forced.hidden,forced.lift]);
  // The role of this phone is read once per account (runtime.whoami, SD1); a refusal later is the safety net (gora/device-access.ts).
  const account=accountKey(session);
  useEffect(()=>{resetAccess();resetCapabilities();resetAutomationsSupport();void recheckAccess();},[account]);
  // A server upgraded while the app is open is noticed: what was learned about its procedures is dropped on every (re)connect.
  useEffect(()=>{if(session.phase==='connected'){resetCapabilities();resetAutomationsSupport();}},[session.phase]);
  // The badge on Чаты is one number (area A §0.6): questions and plans, stalled and failed tasks of two days, and the approvals an agent stopped on.
  const decisions=useWaitingList(access.canRead('projects'));
  const badge=useChatsBadge(approvalsOf(decisions.data).length,access.canRead('projects'));
  // gora-mobile://hub — «Открыть в Горе» from the assistant overlay opens the hub chat on top of Главная, through the synthetic stack of deeplinks.tsx.
  useEffect(()=>{
    const handle=(url?:string|null)=>{if(url&&/^gora-mobile:\/\/hub/.test(url)){const chain=chainFor({kind:'hub'});openChain(chain.tab,chain.build);}};
    // `spaces` (D45 «Сохранено… Открыть») and `project/<id>` (D46 «В проект…») come the same way.
    const pending=()=>void assistant.takeOpenRequest().then(target=>{const project=projectOfRequest(target);if(target==='hub')handle('gora-mobile://hub');else if(target==='spaces')go('spaces');else if(project)openProject(project,'chat');}).catch(()=>{});
    pending();
    const sub=Linking.addEventListener('url',()=>pending());
    const resume=AppState.addEventListener('change',state=>{if(state==='active')pending();});
    return()=>{sub.remove();resume.remove();};
  },[openChain,go,openProject]);
  // A `localhost:N` link in a chat: the project's preview takes the port (the route opens the project itself, nothing is pushed).
  useEffect(()=>{registerRoute('preview-port',params=>{if(params.projectId&&params.port)openProject(params.projectId,'preview',{port:params.port});return null;});},[openProject]);
  // D24 «Спросить Gora об этом файле»: a hand-off made inside the app opens its conversation on the current tab.
  useEffect(()=>setHandoffOpener(target=>{if(target.kind==='gora'){const chain=chainFor({kind:'hub'});openChain(chain.tab,chain.build);}else openProject(target.projectId,'chat',{name:target.name});}),[openChain,openProject]);
  // A tapped «Ждёт вас» notification (native/waiting) opens the page on Главная with Главная underneath it, so Back lands there and not out of the app.
  useEffect(()=>{
    let last=0;
    const open=(yes:boolean)=>{if(!yes||Date.now()-last<3000)return;last=Date.now();const chain=chainFor({kind:'decisions'});openChain(chain.tab,chain.build);};
    const take=()=>{void waitingNative.takeOpen().then(open);};
    take();
    const off=waitingNative.onOpen(()=>open(true));
    const resume=AppState.addEventListener('change',state=>{if(state==='active')take();});
    return()=>{off();resume.remove();};
  },[openChain]);
  // 2.0.0-beta.5: local reminder/calendar notifications follow the server's upcoming feed while the app is connected.
  const connected=session.phase==='connected';
  useEffect(()=>{
    if(!connected)return;
    const sync=()=>{void notifications.flushQueue().then(()=>resyncNotifications());};
    // Reminders and calendar alerts are notifications: ask for the Android 13+ permission once the phone is connected.
    void ensureNotifications();
    sync();
    const timer=setInterval(sync,60*60*1000);
    const resume=AppState.addEventListener('change',state=>{if(state==='active')sync();});
    return()=>{clearInterval(timer);resume.remove();};
  },[connected]);
  // A tapped notification opens the reminders list or the calendar: Сервисы is its parent (architecture §5).
  const [noteOpen,setNoteOpen]=useState<{target:NotificationTarget;n:number}|null>(null);
  useEffect(()=>{
    const open=(target:NotificationTarget|null)=>{if(target)setNoteOpen(previous=>({target,n:(previous?.n??0)+1}));};
    void notifications.takeOpen().then(open);
    const off=notifications.onOpen(open);
    const resume=AppState.addEventListener('change',state=>{if(state==='active')void notifications.takeOpen().then(open);});
    return()=>{off();resume.remove();};
  },[]);
  useEffect(()=>{if(noteOpen)openChain('more',()=>[noteOpen.target==='calendar'?<CalendarScreen/>:<RemindersScreen/>]);},[noteOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  const settingsScreen=useMemo(()=><SettingsScreen/>,[]);
  const roots:Record<TabId,React.ReactNode>={home:<><HomeScreen/><WidgetOpener/></>,chats:<ChatsScreen/>,spaces:<SpacesScreen/>,more:<MoreScreen/>};
  // A row of the sheet opens its task or conversation on the stack of the tab the owner is on; the sheet is never a deep link's target.
  const openRow=(row:AgentRow)=>{
    if(row.kind==='task'&&row.task){const project=agents.raw.projects.find(item=>item.id===row.task!.projectId);openChain(tab,()=>[<TaskChatScreen task={row.task!} project={project?.name??''}/>]);return;}
    if(row.chatKey==='hub')openChain(tab,()=>[<HubScreen/>]);
    else if(row.chatKey)openChain(tab,()=>[<ChatScreen chatId={row.chatKey!} subChatId={row.subChatId} title={row.title}/>]);
    else go('chats');
  };
  return <TabsContext.Provider value={tabsValue}><WaitingShare.Provider value={decisions}><View style={s.fill}>
    <View style={s.fill}><TabStacks nav={nav} roots={roots} settings={settingsScreen} restored={restored} onScreens={rememberStack}/></View>
    <MiniPlayer onHeight={setMiniHeight}/>
    <TabBar tabs={allTabs} tab={tab} go={go} badges={{chats:badge}} gap={pillOn?dock:0} hidden={barHidden} onHeight={setBarHeight}/>
    <AiDock count={agents.count} visible={!barHidden&&!agentsOpen&&!sheetOpen} bottom={barHeight+miniHeight} onOpen={()=>setAgentsOpen(true)} onWidth={setDock}/>
    <AgentsSheet visible={agentsOpen} onClose={()=>setAgentsOpen(false)} projects={agents.raw.projects} runs={agents.raw.runs} headless={agents.raw.headless} helpers={agents.raw.helpers} canStop={agents.canStop}
      onOpenRow={openRow} onOpenProject={projectId=>openProject(projectId,'tasks')} onAllTasks={()=>openChain(tab,()=>[<AllTasksScreen/>])}/>
    <UpdatedToast/>
    <PostPairSheet/>
  </View></WaitingShare.Provider></TabsContext.Provider>;
}

export default function App(){return <SafeAreaProvider><ErrorBoundary scope="app"><AppContent/></ErrorBoundary></SafeAreaProvider>;}

const s=StyleSheet.create({
  fill:{flex:1},boot:{flex:1,justifyContent:'center'},
});
