import { describe, expect, it } from "vitest"
import { runVaultPrivateRequest } from "../private-request"

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

describe("vault private UI response generation", () => {
  it.each(["refresh", "command", "recipient", "preview", "search"])(
    "drops a deferred %s response after purge acknowledgement",
    async () => {
      const epoch = { current: 0 },
        response = deferred<string>(),
        view: string[] = []
      const pending = runVaultPrivateRequest({
        epoch,
        request: () => response.promise,
        onValue: (value) => view.push(value),
        onSettled: () => view.push("settled"),
      })
      epoch.current++ // synchronous clearPrivate before IPC purge ACK
      response.resolve("private pre-purge canary")
      await pending
      expect(view).toEqual([])
    },
  )
  it("drops deferred failures and busy completion after purge", async () => {
    const epoch = { current: 0 },
      response = deferred<string>(),
      view: string[] = []
    const pending = runVaultPrivateRequest({
      epoch,
      request: () => response.promise,
      onValue: (value) => view.push(value),
      onError: () => view.push("old error"),
      onSettled: () => view.push("old busy state"),
    })
    epoch.current++
    response.reject(new Error("contains old private request details"))
    await pending
    expect(view).toEqual([])
  })
  it("lets current responses commit and suppresses a replaced effect", async () => {
    const epoch = { current: 4 },
      view: string[] = []
    await runVaultPrivateRequest({
      epoch,
      request: async () => "current owner response",
      onValue: (value) => view.push(value),
    })
    const response = deferred<string>()
    let active = true
    const pending = runVaultPrivateRequest({
      epoch,
      active: () => active,
      request: () => response.promise,
      onValue: (value) => view.push(value),
    })
    active = false
    response.resolve("replaced search")
    await pending
    expect(view).toEqual(["current owner response"])
  })
  it("rechecks generation if settling synchronously purges the view", async () => {
    const epoch = { current: 0 },
      view: string[] = []
    await runVaultPrivateRequest({
      epoch,
      request: async () => "private response",
      onSettled: () => {
        epoch.current++
      },
      onValue: (value) => view.push(value),
    })
    expect(view).toEqual([])
  })
})
