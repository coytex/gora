import { Badge } from '../components/ui/badge'

export function Products() {
  const load = () => fetch('/api/products')
  return <div onClick={load}><Badge tone="success">Products</Badge></div>
}
