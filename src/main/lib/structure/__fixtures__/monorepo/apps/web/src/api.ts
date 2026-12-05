export function loadOrder(id: string) {
  return fetch(`/orders/${id}`)
}

export function placeOrder(body: unknown) {
  return fetch('/orders', { method: 'POST', body: JSON.stringify(body) })
}

/** Two services have /health: not matched to one of them. */
export function ping() {
  return fetch('/health')
}
