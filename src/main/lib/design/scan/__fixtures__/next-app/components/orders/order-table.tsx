"use client"

import { Button } from "@/components/ui/button"

type Order = { id: string; title: string }

export function OrderTable({ orders, onSelect }: { orders: Order[]; onSelect?: (id: string) => void }) {
  const cancel = (id: string) => fetch(`/api/orders/${id}/cancel`, { method: "POST" })
  return (
    <table className="bg-[#ff0000]">
      <tbody>
        {orders.map((o) => (
          <tr key={o.id} onClick={() => onSelect?.(o.id)}>
            <td>{o.title}</td>
            <td><Button variant="destructive" onClick={() => cancel(o.id)}>Cancel</Button></td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
