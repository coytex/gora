import { createBrowserRouter, Route, Routes } from "react-router-dom"
import { RequireAuth } from "./RequireAuth"
import { Profile } from "./pages/Profile"
import { Admin } from "./pages/Admin"

export const router = createBrowserRouter([
  { path: "/profile", element: <RequireAuth><Profile /></RequireAuth> },
  { path: "/plain", element: <div><main><Profile /></main></div> },
  { path: "/guard-only", element: <RequireAuth /> },
])

export const tree = (
  <Routes>
    <Route path="/admin" element={<RequireAuth><div><Admin /></div></RequireAuth>} />
  </Routes>
)
