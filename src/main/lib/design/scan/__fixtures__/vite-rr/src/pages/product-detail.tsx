import axios from 'axios'

export default function ProductDetail() {
  const remove = (id: string) => axios.delete(`/api/products/${id}`)
  const read = (id: string) => fetch(`/api/products/${id}`)
  return <button onClick={() => { remove('1'); read('1') }}>Remove</button>
}
