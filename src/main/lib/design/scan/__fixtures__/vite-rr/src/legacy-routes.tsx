import { Route, Routes } from "react-router-dom"
import Legacy from "./pages/legacy"
import HelpLayout from "./pages/help/layout"
import HelpHome from "./pages/help/home"
import Faq from "./pages/help/faq"

export function LegacyRoutes() {
  return (
    <Routes>
      <Route path="/legacy" element={<Legacy />} />
      <Route path="/help" element={<HelpLayout />}>
        <Route index element={<HelpHome />} />
        <Route path="faq" element={<Faq />} />
      </Route>
    </Routes>
  )
}
