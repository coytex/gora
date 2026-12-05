import { Button } from "@/components/ui/button"

export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const order = await fetch(`/api/orders/${id}`).then((r) => r.json())
  const hint = await fetch("/api/unknown-thing").then((r) => r.json())
  await fetch("https://api.stripe.com/v1/charges")
  return (
    <section className="p-[13px]">
      <h1>{order.title}</h1>
      <p>{hint.text}</p>
      <Button size="lg">Back</Button>
    </section>
  )
}
