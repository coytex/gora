/**
 * Synthetic maps for the layout tests and the screenshot harness: layout specs with the real card sizes, plus what
 * the harness needs to draw a card. No real project is in here.
 */
import { labelBox, type LayoutSpecEdge, type LayoutSpecNode } from "./layout"

export const CARD_W = 210
export const CARD_H = 46
export interface CardMeta { title: string; sub?: string; look: "leaf" | "folded" | "open" | "plan" }
export interface LayoutFixture { name: string; nodes: LayoutSpecNode[]; edges: LayoutSpecEdge[]; meta: Record<string, CardMeta>; text: Record<string, string> }

class Builder {
  nodes: LayoutSpecNode[] = []
  edges: LayoutSpecEdge[] = []
  meta: Record<string, CardMeta> = {}
  text: Record<string, string> = {}
  constructor(readonly name: string) {}
  card(id: string, title: string, sub?: string, look: CardMeta["look"] = "leaf"): string {
    this.nodes.push({ id, w: CARD_W, h: CARD_H })
    this.meta[id] = { title, sub, look }
    return id
  }
  group(id: string, title: string, members: [string, string, string?][], sub?: string, extra: LayoutSpecNode[] = []): string[] {
    this.nodes.push({ id, w: CARD_W, h: CARD_H, children: [...members.map(([m]) => ({ id: m, w: CARD_W, h: CARD_H })), ...extra] })
    this.meta[id] = { title, sub: sub ?? `${members.length} действий`, look: "open" }
    for (const [m, title, sub] of members) this.meta[m] = { title, sub, look: "leaf" }
    return members.map(([m]) => m)
  }
  edge(from: string, to: string, text?: string): void {
    const id = `${from}->${to}`
    if (this.edges.some((e) => e.id === id)) return
    const box = text ? labelBox(text) : null
    this.edges.push({ id, from, to, ...(box ? { label: { w: box.w, h: box.h, text: box.text } } : {}) })
    if (box) this.text[id] = box.text
  }
  done(): LayoutFixture { return { name: this.name, nodes: this.nodes, edges: this.edges, meta: this.meta, text: this.text } }
}

/** A handful of cards and one open group. */
export function smallMap(): LayoutFixture {
  const b = new Builder("small")
  b.card("app", "Сайт", "React", "leaf")
  const [login, logout] = b.group("g:auth", "Вход", [["ep:login", "Войти", "POST /login"], ["ep:logout", "Выйти", "POST /logout"]])
  b.card("t:users", "Пользователи", "users")
  b.card("t:sessions", "Сессии", "sessions")
  b.card("svc:mail", "Почта", "SMTP")
  b.edge("app", login!, "вызывает")
  b.edge("app", logout!, "вызывает")
  b.edge(login!, "t:users", "читает")
  b.edge(login!, "t:sessions", "меняет")
  b.edge(logout!, "t:sessions", "меняет")
  b.edge(login!, "svc:mail", "вызывает")
  return b.done()
}

/** Two apps, three open groups, a dozen tables: about 30 cards, most of them linked. */
export function mediumMap(): LayoutFixture {
  const b = new Builder("medium")
  b.card("app:web", "Сайт", "Next.js")
  b.card("app:admin", "Админка", "React")
  const groups = ["Заказы", "Товары", "Оплата"].map((title, g) =>
    b.group(`g:${g}`, title, Array.from({ length: 4 }, (_, i) => [`ep:${g}:${i}`, `${title}: действие ${i + 1}`, `POST /r${g}/${i}`] as [string, string, string])))
  for (let t = 0; t < 10; t++) b.card(`t:${t}`, `Таблица ${t + 1}`, `table_${t}`)
  b.card("svc:pay", "Платёжный шлюз", "HTTPS")
  b.card("q:events", "Очередь событий", "queue")
  groups.forEach((members, g) => members.forEach((m, i) => {
    b.edge(g === 2 ? "app:admin" : "app:web", m, "вызывает")
    b.edge(m, `t:${(g * 3 + i) % 10}`, i % 2 ? "меняет" : "читает")
    if (i === 0) b.edge(m, `t:${(g * 3 + 5) % 10}`, "читает")
  }))
  b.edge("ep:2:0", "svc:pay", "вызывает")
  b.edge("ep:2:1", "q:events", "публикует")
  b.edge("ep:0:2", "q:events", "публикует")
  b.edge("q:events", "ep:1:3", "получает")
  // an open group nothing outside is linked to, and one linked only inside
  b.group("g:alone", "Справка", [["ep:help:0", "О программе", "GET /about"], ["ep:help:1", "Лицензии", "GET /licenses"]])
  const [first, second] = b.group("g:inner", "Импорт", [["ep:imp:0", "Загрузить файл", "POST /import"], ["ep:imp:1", "Разобрать файл", "POST /import/parse"]])
  b.edge(first!, second!, "вызывает")
  return b.done()
}

/**
 * The owner's screenshot: an open group «Настройки» of six actions, folded groups («Прочее · 24 действия»), one file
 * that nine cards change, labelled links, and plan-only cards that nothing is linked to.
 */
export function screenshotMap(): LayoutFixture {
  const b = new Builder("screenshot")
  b.card("app", "Панель управления", "Electron")
  const settings = b.group("g:settings", "Настройки", [
    ["ep:s1", "Сохранить настройки", "POST /settings"],
    ["ep:s2", "Сменить пул", "POST /settings/pool"],
    ["ep:s3", "Сменить кошелёк", "POST /settings/wallet"],
    ["ep:s4", "Разгон карт", "POST /settings/oc"],
    ["ep:s5", "Сбросить настройки", "POST /settings/reset"],
    ["ep:s6", "Импорт настроек", "POST /settings/import"],
  ], "6 действий")
  const folded: [string, string, string][] = [
    ["g:misc", "Прочее", "24 действия"], ["g:rigs", "Фермы", "9 действий"], ["g:stats", "Статистика", "7 действий"],
    ["g:auth", "Вход", "4 действия"], ["g:alerts", "Оповещения", "5 действий"], ["g:files", "Файлы сайта", "12 действий"],
    ["g:update", "Обновление", "3 действия"], ["g:logs", "Журнал", "6 действий"],
  ]
  for (const [id, title, sub] of folded) b.card(id, title, sub, "folded")
  b.card("f:gminer", "gminer.json", "файл")
  b.card("f:config", "config.yaml", "файл")
  b.card("t:rigs", "Фермы", "rigs")
  b.card("t:stats", "Замеры", "samples")
  b.card("t:users", "Пользователи", "users")
  b.card("svc:pool", "Пул", "stratum")
  b.card("svc:tg", "Telegram", "HTTPS")
  b.card("q:events", "События", "очередь")
  b.card("m:miner", "Майнер", "процесс")
  for (let i = 0; i < 5; i++) b.card(`plan:${i}`, `ПЛАН: ${["Резервная копия", "Профили разгона", "Расписание", "Отчёт за неделю", "Вход по ключу"][i]}`, "не в коде", "plan")
  for (const g of ["g:settings", "g:misc", "g:rigs", "g:stats", "g:auth"]) if (g !== "g:settings") b.edge("app", g, g === "g:misc" ? "вызывает · 4" : "вызывает")
  for (const s of settings.slice(0, 3)) b.edge("app", s, "вызывает")
  for (const s of settings) b.edge(s, "f:gminer", "меняет")
  b.edge("g:misc", "f:gminer", "меняет")
  b.edge("g:rigs", "f:gminer", "читает")
  b.edge("g:update", "f:gminer", "меняет")
  b.edge(settings[0]!, "f:config", "меняет")
  b.edge(settings[4]!, "f:config", "меняет")
  b.edge("g:rigs", "t:rigs", "меняет")
  b.edge("g:stats", "t:stats", "читает")
  b.edge("g:stats", "t:rigs", "читает")
  b.edge("g:auth", "t:users", "читает")
  b.edge("g:alerts", "svc:tg", "вызывает · 4")
  b.edge("g:alerts", "q:events", "получает")
  b.edge("g:rigs", "q:events", "публикует")
  b.edge("g:misc", "q:events", "публикует")
  b.edge(settings[1]!, "svc:pool", "вызывает")
  b.edge("f:gminer", "m:miner", "читает")
  b.edge("m:miner", "svc:pool", "вызывает")
  b.edge("g:logs", "t:stats", "читает")
  return b.done()
}

/** About 120 cards: folded groups, two open ones, a data group, files, services, and loose plan cards. */
export function largeMap(count = 120): LayoutFixture {
  const b = new Builder(`large${count}`)
  const apps = ["app:web", "app:mobile"]
  b.card(apps[0]!, "Сайт", "Next.js")
  b.card(apps[1]!, "Приложение", "Android")
  const open = [0, 1].map((g) => b.group(`g:open${g}`, g ? "Отчёты" : "Заказы", Array.from({ length: g ? 8 : 12 }, (_, i) => [`ep:${g}:${i}`, `${g ? "Отчёт" : "Заказ"}: шаг ${i + 1}`, `GET /o${g}/${i}`] as [string, string, string])))
  const used = 2 + 2 + 20
  const tables = Math.max(6, Math.round((count - used) * 0.25))
  const plans = Math.max(4, Math.round((count - used) * 0.12))
  const services = 5
  const folded = Math.max(8, count - used - tables - plans - services)
  for (let i = 0; i < folded; i++) b.card(`g:${i}`, `Раздел ${i + 1}`, `${3 + (i * 7) % 20} действий`, "folded")
  for (let i = 0; i < tables; i++) b.card(`t:${i}`, `Таблица ${i + 1}`, `table_${i}`)
  for (let i = 0; i < services; i++) b.card(`svc:${i}`, `Сервис ${i + 1}`, "HTTPS")
  for (let i = 0; i < plans; i++) b.card(`plan:${i}`, `ПЛАН: задумка ${i + 1}`, "не в коде", "plan")
  for (let i = 0; i < folded; i++) {
    if (i % 3 !== 2) b.edge(apps[i % 2]!, `g:${i}`, i % 4 === 0 ? "вызывает · 4" : "вызывает")
    b.edge(`g:${i}`, `t:${(i * 5) % tables}`, i % 2 ? "меняет" : "читает")
    if (i % 4 === 0) b.edge(`g:${i}`, `t:${(i * 3 + 1) % tables}`, "читает")
    if (i % 6 === 0) b.edge(`g:${i}`, `svc:${i % services}`, "вызывает")
  }
  open.forEach((members, g) => members.forEach((m, i) => {
    if (i % 2 === 0) b.edge(apps[g]!, m, "вызывает")
    b.edge(m, `t:${g}`, "меняет")
    if (i % 5 === 0) b.edge(m, `svc:${(g + i) % services}`, "публикует")
  }))
  // a busy table: a dozen folded groups write to it
  for (let i = 0; i < Math.min(12, folded); i++) b.edge(`g:${i}`, "t:0", "меняет")
  return b.done()
}

/** A folded big project: forty groups, every one linked to the single data group (two layers, one tall column). */
export function foldedMap(groups = 40): LayoutFixture {
  const b = new Builder("folded")
  for (let i = 0; i < groups; i++) b.card(`g:${i}`, `Раздел ${i + 1}`, `${4 + (i * 5) % 17} действий`, "folded")
  b.card("data", "Данные", "80 таблиц", "folded")
  for (let i = 0; i < groups; i++) b.edge(`g:${i}`, "data", `связей: ${1 + (i * 3) % 9}`)
  return b.done()
}

/** A schema: tables of different heights linked by foreign keys, no labels. */
export function schemaMap(tables = 40): LayoutFixture {
  const b = new Builder("schema")
  for (let i = 0; i < tables; i++) {
    b.nodes.push({ id: `t:${i}`, w: 220, h: 46 + (i % 5 === 0 ? 20 * (3 + (i % 7)) : 0) })
    b.meta[`t:${i}`] = { title: `Таблица ${i + 1}`, sub: `table_${i}`, look: "leaf" }
  }
  for (let i = 1; i < tables; i++) {
    if (i % 7 === 6) continue
    b.edge(`t:${i}`, `t:${Math.floor(i / 3)}`)
    if (i % 4 === 0) b.edge(`t:${i}`, `t:${(i * 5) % tables}`)
  }
  return b.done()
}

/**
 * A shop: three apps, four open groups that call each other in a circle, long relation names, eight tables. With
 * `nested` two of the groups hold a sub-group (three levels).
 */
export function shopMap(nested = false): LayoutFixture {
  const b = new Builder(nested ? "shop3" : "shop")
  b.card("app:web", "Личный кабинет покупателя", "Next.js")
  b.card("app:adm", "Админка", "React")
  b.card("app:bot", "Бот поддержки", "Telegram")
  const groups: [string, string, number][] = [["ord", "Заказы", 5], ["pay", "Оплата", 4], ["cat", "Каталог", 5], ["dlv", "Доставка", 4]]
  for (const [g, title, n] of groups) {
    const extra: LayoutSpecNode[] = []
    if (nested && (g === "ord" || g === "dlv")) {
      const subs: [string, string, string][] = [[`ep:${g}:s0`, "Оформить возврат", `POST /${g}/refund`], [`ep:${g}:s1`, "Отменить возврат", `DELETE /${g}/refund`], [`ep:${g}:s2`, "Статус возврата", `GET /${g}/refund`]]
      extra.push({ id: `g:${g}:sub`, w: CARD_W, h: CARD_H, children: subs.map(([id]) => ({ id, w: CARD_W, h: CARD_H })) })
      b.meta[`g:${g}:sub`] = { title: `${title} · возвраты`, sub: "3 действия", look: "open" }
      for (const [id, t, sub] of subs) b.meta[id] = { title: t, sub, look: "leaf" }
    }
    b.group(`g:${g}`, title, Array.from({ length: n }, (_, i) => [`ep:${g}:${i}`, `${title}: действие ${i + 1}`, `POST /${g}/${i}`] as [string, string, string]), undefined, extra)
  }
  const tables = ["Заказы", "Позиции заказа", "Платежи", "Товары", "Остатки на складах", "Курьеры", "Покупатели", "Журнал аудита"]
  tables.forEach((title, t) => b.card(`t:${t}`, title, `table_${t}`))
  b.card("svc:bank", "Банк-эквайер", "HTTPS")
  b.card("svc:sms", "СМС-шлюз", "HTTPS")
  b.card("q:ev", "Очередь событий", "queue")
  b.card("f:cfg", "config.yaml", "файл")
  b.card("fold:1", "Прочее", "24 действия", "folded")
  b.card("fold:2", "Отчёты", "11 действий", "folded")
  for (let i = 0; i < 3; i++) b.card(`plan:${i}`, `ПЛАН: ${["Бонусная программа", "Экспорт в 1С", "Вход по ключу"][i]}`, "не в коде", "plan")
  for (const [g, , n] of groups) for (let i = 0; i < n; i++) if ((i + g.length) % 2 === 0 || g === "ord") b.edge(g === "cat" ? "app:adm" : "app:web", `ep:${g}:${i}`, i % 3 === 0 ? "вызывает · 4" : "вызывает")
  b.edge("app:bot", "ep:ord:2", "вызывает при обращении покупателя")
  b.edge("app:adm", "fold:1", "вызывает · 12")
  b.edge("app:adm", "fold:2", "вызывает")
  b.edge("ep:ord:0", "ep:pay:0", "вызывает после подтверждения")
  b.edge("ep:ord:1", "ep:pay:1", "вызывает")
  b.edge("ep:ord:0", "ep:cat:2", "проверяет остаток")
  b.edge("ep:ord:3", "ep:dlv:0", "назначает курьера")
  b.edge("ep:pay:0", "ep:dlv:1", "вызывает")
  b.edge("ep:pay:2", "ep:ord:4", "подтверждает оплату и меняет статус")
  b.edge("ep:cat:0", "ep:dlv:2", "вызывает")
  b.edge("ep:dlv:3", "ep:ord:2", "вызывает")
  b.edge("ep:cat:3", "ep:pay:3", "вызывает")
  b.edge("ep:pay:1", "ep:cat:4", "читает")
  if (nested) {
    b.edge("ep:ord:s0", "ep:pay:2", "возвращает деньги")
    b.edge("ep:ord:s0", "ep:dlv:s0", "вызывает")
    b.edge("ep:dlv:s1", "ep:ord:s1", "вызывает")
    b.edge("ep:ord:4", "ep:ord:s2", "читает")
    b.edge("ep:ord:s1", "t:2", "меняет")
    b.edge("ep:dlv:s2", "t:5", "читает")
    b.edge("ep:dlv:s0", "q:ev", "публикует")
  }
  for (let i = 0; i < 5; i++) {
    b.edge(`ep:ord:${i}`, "t:0", "меняет")
    if (i % 2) b.edge(`ep:ord:${i}`, "t:1", "меняет")
    b.edge(`ep:cat:${i}`, "t:3", i % 2 ? "меняет" : "читает")
  }
  for (let i = 0; i < 4; i++) {
    b.edge(`ep:pay:${i}`, "t:2", "меняет")
    b.edge(`ep:dlv:${i}`, "t:5", i ? "читает" : "меняет")
    b.edge(`ep:dlv:${i}`, "t:0", "читает")
  }
  b.edge("ep:cat:1", "t:4", "меняет")
  b.edge("ep:ord:0", "t:4", "читает")
  b.edge("ep:ord:0", "t:6", "читает")
  b.edge("ep:pay:0", "t:6", "читает")
  b.edge("ep:pay:0", "svc:bank", "вызывает · 4")
  b.edge("ep:pay:3", "svc:bank", "вызывает")
  b.edge("ep:dlv:0", "svc:sms", "отправляет код подтверждения")
  b.edge("ep:ord:2", "q:ev", "публикует")
  b.edge("ep:pay:1", "q:ev", "публикует")
  b.edge("q:ev", "ep:dlv:2", "получает")
  b.edge("q:ev", "fold:2", "получает")
  b.edge("fold:1", "t:7", "меняет")
  b.edge("fold:1", "f:cfg", "меняет")
  b.edge("fold:2", "t:0", "читает")
  b.edge("fold:2", "t:2", "читает")
  b.edge("ep:cat:4", "f:cfg", "читает")
  return b.done()
}

/** One open group of many members: it has to stand in several columns. */
export function wideGroupMap(members = 26): LayoutFixture {
  const b = new Builder("widegroup")
  b.card("app", "Сайт", "React")
  const ids = b.group("g:api", "Все действия", Array.from({ length: members }, (_, i) => [`ep:${i}`, `Действие ${i + 1}`, `POST /a/${i}`] as [string, string, string]))
  for (let t = 0; t < 4; t++) b.card(`t:${t}`, `Таблица ${t + 1}`, `table_${t}`)
  ids.forEach((id, i) => {
    if (i % 3 === 0) b.edge("app", id, "вызывает")
    b.edge(id, `t:${i % 4}`, i % 2 ? "меняет" : "читает")
    if (i % 9 === 4) b.edge(id, ids[(i + 5) % members]!, "вызывает")
  })
  return b.done()
}

export const ALL_FIXTURES = (): LayoutFixture[] => [smallMap(), mediumMap(), screenshotMap(), largeMap(120), foldedMap(), schemaMap(), shopMap(), shopMap(true), wideGroupMap()]
