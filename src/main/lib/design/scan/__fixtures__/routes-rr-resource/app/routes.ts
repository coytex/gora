import { type RouteConfig, index, route } from "@react-router/dev/routes"

export default [
  index("routes/home.tsx"),
  route("about", "routes/about.tsx"),
  route("api/ping", "routes/api.ping.tsx"),
  route("logout", "routes/logout.tsx"),
  route("components-only", "routes/named.tsx"),
] satisfies RouteConfig
