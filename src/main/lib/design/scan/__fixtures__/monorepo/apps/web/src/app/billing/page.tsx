import { Tag } from '@acme/ui'

export default function Billing() {
  const load = () => fetch('/api/invoices')
  return <div onClick={load}><Tag label="Paid" /></div>
}
