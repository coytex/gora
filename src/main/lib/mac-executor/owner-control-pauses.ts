type UiControl = { pause(context: { grantId: string; commandId: string }): Promise<void>; resume(context: { grantId: string; commandId: string; resumeAllowed: boolean }): Promise<void> }

/** Main-owned handoff leases survive transport/UI runtime replacement, while
 * preserving their original two-minute cap. Resuming never revives streams. */
export class OwnerControlPauses {
  readonly #leases = new Map<string, { until: number; timer: ReturnType<typeof setTimeout> }>()
  #ui?: UiControl
  async attach(ui: UiControl): Promise<void> {
    this.#ui = ui
    for (const [key, lease] of this.#leases) {
      if (lease.until > Date.now()) await ui.pause({ grantId: "owner-ui", commandId: key })
      else await this.resume(key)
    }
  }
  async pause(key: string): Promise<void> {
    const previous = this.#leases.get(key); if (previous) clearTimeout(previous.timer)
    const timer = setTimeout(() => { void this.resume(key) }, 120000); timer.unref?.()
    this.#leases.set(key, { until: Date.now() + 120000, timer })
    await this.#ui?.pause({ grantId: "owner-ui", commandId: key })
  }
  async resume(key: string): Promise<void> {
    const previous = this.#leases.get(key); if (previous) clearTimeout(previous.timer)
    this.#leases.delete(key)
    await this.#ui?.resume({ grantId: "owner-ui", commandId: key, resumeAllowed: true })
  }
  close(): void { for (const lease of this.#leases.values()) clearTimeout(lease.timer); this.#leases.clear(); this.#ui = undefined }
}
