export async function getOrders(): Promise<{ id: string; title: string }[]> {
  const res = await fetch("/api/orders")
  return res.json()
}
