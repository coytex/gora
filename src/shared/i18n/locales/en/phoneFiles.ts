/** English strings of the phone area «files». */
import type { Messages } from "../../index"
import type { phoneFiles as ru } from "../ru/phoneFiles"

export const phoneFiles: Messages<typeof ru> = {
  title: "Files",
  back: "Back",
  add: "Add",
  places: "Places",
  path: "Path",
  folder: "Folder",
  selected: "{count} selected",
  rowMenu: "Actions: {name}",
  viewAndSort: "View and sort",
  viewTitle: "View",
  viewList: "List",
  viewTiles: "Tiles",
  sortBy: { name: "by name", mtime: "by date", size: "by size", kind: "by type" },
  uploadFiles: "Upload files",
  uploadFolder: "Upload a folder",
  searchHere: "Search this folder",
  emptyHint: "Tap + to upload files or create a folder.",
  closeViewer: "Close",
}
