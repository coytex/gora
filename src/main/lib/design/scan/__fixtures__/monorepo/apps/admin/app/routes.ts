import { type RouteConfig, index, layout, prefix, route } from "@react-router/dev/routes"

export default [
  index("routes/home.tsx"),
  route("users", "routes/users.tsx"),
  route("users/:userId", "routes/user-detail.tsx"),
  layout("routes/settings/layout.tsx", [
    route("settings/profile", "routes/settings/profile.tsx"),
    route("settings/billing", "routes/settings/billing.tsx"),
  ]),
  ...prefix("reports", [
    index("routes/reports/index.tsx"),
    route(":reportId", "routes/reports/detail.tsx"),
  ]),
] satisfies RouteConfig
