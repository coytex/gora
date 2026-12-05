import axios from 'axios'
import { hc } from 'hono/client'

const base = 'https://shop.example.com'
const http = axios.create({ baseURL: 'https://shop.example.com/api/v1' })
const rpc = hc<any>(base)

/** fetch with an explicit method: matches POST /api/v1/orders exactly. */
export async function submit(body: unknown) {
  return fetch(`${base}/api/v1/orders`, { method: 'POST', body: JSON.stringify(body) })
}

/** The path lacks the /api/v1 prefix of the API: matched by suffix. */
export function loadOrder(id: string) {
  return fetch(`/orders/${id}`)
}

/** axios instance with a baseURL. */
export function listProducts() {
  return http.get('/products')
}

/** Hono RPC client chain. */
export function me() {
  return rpc.api.v1.me.$get()
}

/** No such endpoint: counted as unmatched. */
export function ghost() {
  return fetch('/api/v1/ghosts', { method: 'DELETE' })
}

/** Not our API at all: ignored. */
export function weather() {
  return fetch('https://weather.example.net/v1/today')
}
