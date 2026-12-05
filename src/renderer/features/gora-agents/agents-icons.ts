import {
  Archive, ArrowLeft, Check, ChevronDown, Copy, Eye, MessageSquarePlus, Plus, RotateCcw, Search, Settings2, SkillsIcon, Sparkles, Trash2, Unarchive, Wrench, X,
} from "../../icons/gora"

/**
 * The icon of every function in «Агенты»: one function, one icon, and no icon stands for two functions on the screen.
 * The components read them from here, `agents-icons.test.ts` keeps the set distinct.
 */
export const AGENTS_ICONS = {
  search: Search,
  newAgent: Plus,
  showRemoved: Eye,
  settings: Settings2,
  newChat: MessageSquarePlus,
  back: ArrowLeft,
  save: Check,
  duplicate: Copy,
  archive: Archive,
  restore: Unarchive,
  remove: Trash2,
  retry: RotateCcw,
  draft: Sparkles,
  addSkill: SkillsIcon,
  toolsets: Wrench,
  switcher: ChevronDown,
  dismiss: X,
} as const
