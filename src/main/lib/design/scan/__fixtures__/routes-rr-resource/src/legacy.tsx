import { Navigate, Route, Routes } from "react-router-dom"

export function Legacy() {
  return (
    <Routes>
      <Route path="/old" element={<Navigate to="/about" replace />} />
      <Route path="*" element={<Navigate to="/" />} />
    </Routes>
  )
}
