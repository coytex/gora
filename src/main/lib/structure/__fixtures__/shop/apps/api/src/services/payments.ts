/** Charges the card through the payment provider. */
export async function chargeCard(orderId: string) {
  const res = await fetch('https://api.payments.example/v1/charges', {
    method: 'POST',
    body: JSON.stringify({ orderId }),
  })
  return res.json()
}
