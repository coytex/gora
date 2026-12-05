import * as Pages from "../pages/all"
import Stripe from "some-external-lib"
import { cycleA } from "./cycle-a"
import { ghost } from "./ghost-a"

function Shell() {
  return <div />
}

export const routes = [
  {
    path: "/app",
    Component: Shell,
    children: [
      { index: true, element: <Pages.Home /> },
      {
        path: "lazy",
        lazy: async () => {
          const m = await import("../pages/lazy-page")
          return { Component: m.LazyPage }
        },
      },
      { path: "ext", element: <Stripe /> },
      { path: "inline", Component: () => <p>inline</p> },
      { path: "loop", children: cycleA },
      { path: "ghost", children: ghost },
    ],
  },
]
