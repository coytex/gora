import { OrderTable } from "@/components/orders/order-table"
import { getOrders } from "@/lib/api"

export default async function OrdersPage() {
  const orders = await getOrders()
  if (orders.length === 0) return <p>No orders yet</p>
  return <OrderTable orders={orders} />
}
