"use client"

export default function EditOrder({ params }: { params: { id: string } }) {
  const save = () => fetch(`/api/orders/${params.id}`, { method: "PATCH" })
  return <button onClick={save}>Save</button>
}
