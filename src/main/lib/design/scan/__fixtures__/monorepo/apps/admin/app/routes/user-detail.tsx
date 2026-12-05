export default function UserDetail() {
  const ban = (id: string) => fetch(`/api/users/${id}/ban`, { method: 'POST' })
  return <button onClick={() => ban('1')}>Ban</button>
}
