"use client"

export default function OrdersError({ error, reset }: { error: Error; reset: () => void }) {
  return <button onClick={reset}>Something went wrong: {error.message}. Retry</button>
}
