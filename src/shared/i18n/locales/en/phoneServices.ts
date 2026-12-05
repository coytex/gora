/** English strings of the phone area «spaces-services-settings». */
import type { Messages } from "../../index"
import type { phoneServices as ru } from "../ru/phoneServices"

export const phoneServices: Messages<typeof ru> = {
  spaces: {
    title: "Spaces",
    search: "Find a page",
    searchPlaceholder: "Page title",
    searchClose: "Close search",
    create: "Create",
    createTitle: "Create",
    newPage: "New page",
    newSpace: "New space",
    recent: "Recent",
    list: "Spaces",
    more: "{count} more",
    empty: "No pages yet",
    nothingFound: "Nothing found",
    expand: "Expand {name}",
    collapse: "Collapse {name}",
    addPage: "New page in {name}",
    untitled: "Untitled",
    loading: "Loading",
    failed: "Could not load the list. Pull down and retry",
  },
  page: {
    close: "Close page",
    aiChat: "AI chat about this page",
    more: "Page actions",
    outline: "Outline",
    exportMd: "Download as Markdown",
  },
  services: {
    title: "Services",
    gora: "Gora",
    settings: "Settings",
    devices: "Devices and access",
    request: { one: "{count} request", other: "{count} requests" },
    working: "{count} working",
    board: "Task board",
  },
  settings: {
    title: "Settings",
    back: "Back",
    search: "Find a setting",
    noResults: "Nothing found",
    results: "Found",
    devicesCount: { one: "{count} device", other: "{count} devices" },
  },
}
