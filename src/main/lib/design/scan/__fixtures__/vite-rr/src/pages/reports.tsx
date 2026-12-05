import ky from 'ky'

export function Component() {
  ky.get('api/reports')
  return <p>Reports</p>
}
