import type { ComponentType } from "react"
import {
  Activity, AlertTriangle, BookOpen, Bug, Flame, FolderInput, GitMerge, Globe, HardDrive, ListChecks, ListTodo, Map, Moon, Plug, Receipt, Review,
  ShieldCheck, Sun, Users, Wallet,
} from "../../icons/gora"
import type { TemplateIcon } from "../../../shared/automations/templates"

/** The gallery's icons: the app's own set, one per template. */
export const TEMPLATE_ICONS: Record<TemplateIcon, ComponentType<{ className?: string; size?: number }>> = {
  ListChecks, Activity, ShieldCheck, Bug, GitMerge, Review, AlertTriangle, HardDrive, ListTodo, Plug, FolderInput,
  Sun, Globe, Wallet, Users, BookOpen, Flame, Map, Receipt, Moon,
}
