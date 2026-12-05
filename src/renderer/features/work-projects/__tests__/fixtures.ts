/** Projects as the page and the switcher read them, built through the real model from overview and chat rows. */
import type { OverviewProject } from "../../project-orchestrator/project-rows"
import type { SidebarChat } from "../../project-orchestrator/project-chat-row"
import { buildWorkProjects, type WpProject } from "../work-projects-model"

export const NOW = new Date("2026-11-26T12:00:00Z").getTime()
export const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000)

export interface FixtureChat { id: string; name: string; minutes: number; state?: "wait" | "work" }
export interface FixtureProject { id: string; name: string; chats: FixtureChat[]; visibility?: "normal" | "private" }

export function makeProjects(input: FixtureProject[]): WpProject[] {
  const overview = input.map((project) => ({
    id: project.id,
    name: project.name,
    path: `/w/${project.id}`,
    visibility: project.visibility ?? "normal",
    iconAssetId: null,
    iconPath: null,
    updatedAt: null,
    projectChatId: `${project.id}-main`,
    tasks: [],
  })) as unknown as OverviewProject[]
  const byProject = new Map<string, SidebarChat[]>(input.map((project) => [
    project.id,
    project.chats.map((chat) => ({ id: chat.id, name: chat.name, branch: null, updatedAt: minutesAgo(chat.minutes), createdAt: minutesAgo(chat.minutes), projectId: project.id })),
  ]))
  const states = new Map(input.flatMap((project) => project.chats.map((chat) => [chat.id, chat.state] as const)))
  return buildWorkProjects(overview, byProject, {
    loading: new Set([...states].filter(([, state]) => state === "work").map(([id]) => id)),
    waiting: (id) => states.get(id) === "wait",
  }, "Главный чат")
}

export const PROJECTS: FixtureProject[] = [
  { id: "idle1", name: "Contour", chats: [{ id: "d1", name: "Тарифы на главной странице", minutes: 60 * 24 * 4 }] },
  { id: "wait1", name: "Catalog", chats: [{ id: "c1", name: "Цены оптом от 10 коробок", minutes: 12, state: "wait" }, { id: "c2", name: "Форма заявки для магазинов", minutes: 60 * 48 }, { id: "c3", name: "Новогодние наборы на главную", minutes: 1, state: "work" }] },
  { id: "work1", name: "Helpdesk", chats: [{ id: "l1", name: "Шаблон договора аренды", minutes: 0, state: "work" }] },
  { id: "idle2", name: "orders", chats: [{ id: "r1", name: "Отчёт за ночной прогон", minutes: 60 * 24 * 3 }] },
]
