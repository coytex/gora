"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { trpc } from "../../lib/trpc"
import type { GoraTransferRow, GoraTransferSnapshot, GoraUploadConflict } from "../../../preload/files"

export type TransferRow = GoraTransferRow
export type TransferSnapshot = GoraTransferSnapshot
export interface UploadRequest { localPath: string; dir: string; onConflict?: GoraUploadConflict; as?: string }

const EMPTY: TransferSnapshot = { rows: [], totals: { items: 0, finished: 0, failed: 0, active: 0, size: 0, received: 0 }, completed: 0 }

/** Bytes per second over the last few seconds of a growing counter. */
function useSpeed(received: number, active: boolean): number {
  const samples = useRef<Array<{ at: number; bytes: number }>>([])
  const [speed, setSpeed] = useState(0)
  useEffect(() => {
    if (!active) { samples.current = []; setSpeed(0); return }
    const now = Date.now()
    samples.current = [...samples.current.filter((s) => now - s.at < 6000 && s.bytes <= received), { at: now, bytes: received }]
    const first = samples.current[0]!
    setSpeed(now - first.at > 800 ? ((received - first.bytes) * 1000) / (now - first.at) : 0)
  }, [received, active])
  return speed
}

/**
 * The transfer tray's data. In the desktop app the queue lives in the main
 * process (survives a reload and a restart: `window.goraFiles`); without
 * the bridge, uploads go one by one through `fileManager.upload`.
 */
export function useFilesTransfers(onCompleted: () => void) {
  const api = typeof window === "undefined" ? undefined : window.goraFiles
  const [snapshot, setSnapshot] = useState<TransferSnapshot>(EMPTY)
  const legacy = useLegacyUploads(!api)
  const completed = useRef<number | null>(null)
  const notify = useRef(onCompleted); notify.current = onCompleted

  useEffect(() => {
    if (!api) return
    let alive = true
    void api.transfers().then((next) => { if (alive) setSnapshot(next) }).catch(() => {})
    const off = api.onTransfers((next) => { if (alive) setSnapshot(next) })
    return () => { alive = false; off() }
  }, [api])

  const current = api ? snapshot : legacy.snapshot
  useEffect(() => {
    if (completed.current !== null && current.completed !== completed.current) notify.current()
    completed.current = current.completed
  }, [current.completed])

  const speed = useSpeed(current.totals.received, current.totals.active > 0)

  const enqueue = useCallback(async (requests: UploadRequest[]) => {
    if (!requests.length) return { rows: [], files: 0 }
    if (api) return api.enqueue(requests)
    return legacy.enqueue(requests)
  }, [api, legacy.enqueue])

  return useMemo(() => ({
    native: Boolean(api),
    snapshot: current,
    speed,
    enqueue,
    cancel: (ids: string[] | "all") => { if (api) void api.cancel(ids) },
    retry: (ids: string[]) => { if (api) void api.retry(ids); else legacy.retry(ids) },
    clear: () => { if (api) void api.clear(); else legacy.clear() },
    reveal: (id: string) => api ? api.revealDownload(id) : Promise.resolve({ revealed: false }),
  }), [api, current, speed, enqueue, legacy])
}

/** Without the desktop bridge: one file at a time through the tRPC split procedure. */
function useLegacyUploads(enabled: boolean) {
  const upload = trpc.fileManager.upload.useMutation()
  const [rows, setRows] = useState<TransferRow[]>([])
  const [completed, setCompleted] = useState(0)
  const queue = useRef<Array<{ id: string; request: UploadRequest }>>([])
  const busy = useRef(false)
  const counter = useRef(0)
  const requestsById = useRef(new Map<string, UploadRequest>())

  const patch = (id: string, change: Partial<TransferRow>) => setRows((list) => list.map((row) => (row.id === id ? { ...row, ...change } : row)))
  const drain = useCallback(async () => {
    if (busy.current) return
    busy.current = true
    try {
      for (let next = queue.current.shift(); next; next = queue.current.shift()) {
        patch(next.id, { state: "uploading" })
        try {
          await upload.mutateAsync({ dir: next.request.dir, localPath: next.request.localPath, key: next.id })
          patch(next.id, { state: "done", filesDone: 1 })
          setCompleted((n) => n + 1)
        } catch (error) { patch(next.id, { state: "failed", filesFailed: 1, error: error instanceof Error ? error.message : String(error) }) }
      }
    } finally { busy.current = false }
  }, [upload])

  const enqueue = useCallback(async (requests: UploadRequest[]) => {
    if (!enabled) return { rows: [], files: 0 }
    const added = requests.map((request) => ({ id: `u${Date.now().toString(36)}-${counter.current++}`, request }))
    setRows((list) => [...list, ...added.map(({ id, request }): TransferRow => ({
      id, kind: "upload", name: request.as ?? request.localPath.split("/").pop() ?? request.localPath, dir: request.dir, folder: false,
      files: 1, filesDone: 0, filesFailed: 0, size: 0, received: 0, state: "queued", error: null, savedAs: null, localPath: null,
    }))])
    for (const item of added) requestsById.current.set(item.id, item.request)
    queue.current.push(...added)
    void drain()
    return { rows: added.map((a) => a.id), files: added.length }
  }, [enabled, drain])

  const snapshot = useMemo<TransferSnapshot>(() => ({
    rows,
    totals: {
      items: rows.length, finished: rows.filter((r) => r.state === "done" || r.state === "failed").length, failed: rows.filter((r) => r.state === "failed").length,
      active: rows.filter((r) => r.state === "uploading").length, size: 0, received: 0,
    },
    completed,
  }), [rows, completed])

  return {
    snapshot, enqueue,
    retry: (ids: string[]) => {
      for (const row of rows) {
        const request = requestsById.current.get(row.id)
        if (!ids.includes(row.id) || row.state !== "failed" || !request) continue
        patch(row.id, { state: "queued", error: null, filesFailed: 0 })
        queue.current.push({ id: row.id, request })
      }
      void drain()
    },
    clear: () => setRows((list) => list.filter((row) => row.state === "queued" || row.state === "uploading")),
  }
}
