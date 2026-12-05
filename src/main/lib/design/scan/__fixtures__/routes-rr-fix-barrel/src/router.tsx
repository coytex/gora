import { createBrowserRouter } from "react-router-dom"
import { Dashboard, Settings, Star } from "./pages"
import { Ghost } from "./broken"

export const router = createBrowserRouter([
  { path: "/", element: <Dashboard /> },
  { path: "/settings", element: <Settings /> },
  { path: "/star", element: <Star /> },
  { path: "/ghost", element: <Ghost /> },
])
