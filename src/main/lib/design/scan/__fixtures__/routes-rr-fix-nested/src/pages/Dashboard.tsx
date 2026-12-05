import { Route, Routes } from "react-router-dom"
import { Stats } from "./Stats"

export function Dashboard() {
  return (
    <Routes>
      <Route path="stats" element={<Stats />} />
    </Routes>
  )
}
