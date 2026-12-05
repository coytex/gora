import { lazy } from "react"
import { createBrowserRouter, RouterProvider } from "react-router-dom"
import RootLayout from "./layouts/root"
import Dashboard from "./pages/dashboard"
import { Products } from "./pages/products"
import SettingsLayout from "./pages/settings/layout"
import SettingsHome from "./pages/settings/home"
import Profile from "./pages/settings/profile"
import NotFound from "./pages/not-found"
import Login from "./pages/login"

const ProductDetail = lazy(() => import("./pages/product-detail"))

const router = createBrowserRouter([
  {
    path: "/",
    element: <RootLayout />,
    children: [
      { index: true, element: <Dashboard /> },
      { path: "products", element: <Products /> },
      { path: "products/:productId", element: <ProductDetail /> },
      { path: "reports", lazy: () => import("./pages/reports") },
      {
        path: "settings",
        Component: SettingsLayout,
        children: [
          { index: true, Component: SettingsHome },
          { path: "profile", element: <Profile /> },
        ],
      },
      { path: "*", element: <NotFound /> },
    ],
  },
  { path: "/login", element: <Login /> },
])

export function App() {
  return <RouterProvider router={router} />
}
