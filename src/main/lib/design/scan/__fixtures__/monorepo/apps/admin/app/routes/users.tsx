import { Button } from '@acme/ui'

export default function Users() {
  const load = () => fetch('/api/users')
  return <Button onClick={load as never}>Users</Button>
}
