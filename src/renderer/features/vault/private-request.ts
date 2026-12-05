/** Every async vault UI response crosses this shared commit boundary. */
export async function runVaultPrivateRequest<T>(options: {
  epoch: { current: number }
  request: () => Promise<T>
  onValue: (value: T) => void
  onError?: (error: unknown) => void
  onSettled?: () => void
  active?: () => boolean
}): Promise<void> {
  const generation = options.epoch.current
  const current = () =>
    generation === options.epoch.current && (options.active?.() ?? true)
  try {
    const value = await options.request()
    if (current()) {
      options.onSettled?.()
      if (current()) options.onValue(value)
    }
  } catch (failure) {
    if (current()) {
      options.onSettled?.()
      if (current()) options.onError?.(failure)
    }
  }
}
