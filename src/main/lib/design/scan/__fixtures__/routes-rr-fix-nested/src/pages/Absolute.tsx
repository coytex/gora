import { Route, Routes } from "react-router-dom"
import { Stats } from "./Stats"

export function Absolute() {
  return (
    <Routes>
      <Route path="/area/one" element={<Stats />} />
      <Route path="/two" element={<Stats />} />
    </Routes>
  )
}
