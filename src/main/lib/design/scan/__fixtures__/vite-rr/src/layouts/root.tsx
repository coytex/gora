import { Outlet } from 'react-router-dom'
import { Sidebar } from '../components/layout/sidebar'

export default function RootLayout() {
  return <div><Sidebar /><Outlet /></div>
}
