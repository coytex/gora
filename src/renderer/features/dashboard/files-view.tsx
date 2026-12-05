"use client"

import { FilesWorkspace } from "../files/files-workspace"

/** The «Файлы» section page. On a phone it only hands over to the phone's own `files` screen (see FilesWorkspace). */
export function FilesView() {
  return <FilesWorkspace mount="legacy" />
}
