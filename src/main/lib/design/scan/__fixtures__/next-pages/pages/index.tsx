import axios from "axios"
import { useEffect, useState } from "react"
import Card from "../components/Card"

export default function Home() {
  const [posts, setPosts] = useState<unknown[]>([])
  useEffect(() => {
    axios.get("/api/posts").then((r) => setPosts(r.data))
  }, [])
  if (posts.length === 0) return <p>No posts yet</p>
  return <Card title="Latest" />
}
