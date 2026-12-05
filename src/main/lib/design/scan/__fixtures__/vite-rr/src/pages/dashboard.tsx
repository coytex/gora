import axios from 'axios'
import { useEffect, useState } from 'react'

export default function Dashboard() {
  const [stats, setStats] = useState(null)
  useEffect(() => { axios.get('/api/stats').then((r) => setStats(r.data)) }, [])
  if (!stats) return <p>Loading...</p>
  return <h1>Dashboard</h1>
}
