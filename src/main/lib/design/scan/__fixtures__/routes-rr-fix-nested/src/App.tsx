import { Route, Routes } from "react-router-dom"
import { Dashboard } from "./pages/Dashboard"
import { Home } from "./pages/Home"
import { Absolute } from "./pages/Absolute"

export function App() {
  return (
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/dashboard/*" element={<Dashboard />} />
      <Route path="/area/*" element={<Absolute />} />
    </Routes>
  )
}
