import { registerPhoneScreen, registerPhoneSheet, registerPhoneTab } from "../../phone-registry"
import { lazyScreen } from "./lazy-screen"

// Area «home-chats»: Главная, the Чаты list, the «new chat» sheet and the search screen (opened from every tab header).
registerPhoneTab("home", lazyScreen(async () => (await import("./home-screen")).HomeScreen))
registerPhoneTab("chats", lazyScreen(async () => (await import("./chats-screen")).ChatsScreen))
registerPhoneSheet("chats-new", lazyScreen(async () => (await import("./new-chat-sheet")).NewChatSheet))
registerPhoneScreen("search", { component: lazyScreen(async () => (await import("./search-screen")).SearchScreen), fullscreen: true })
