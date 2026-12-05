import axios from "axios"

export default function Post({ slug }: { slug: string }) {
  const remove = () => axios.delete(`/api/posts/${slug}`)
  return <button onClick={remove}>Delete {slug}</button>
}
