import { createBrowserRouter, createRoutesFromElements, Route } from "react-router-dom"
import { routes } from "./routes/table"
import Layout from "./pages/layout"
import Home from "./pages/home"
import About from "./pages/about"
import Contact from "./pages/contact"

export const elementRouter = createBrowserRouter(
  createRoutesFromElements(
    <Route path="/" element={<Layout />}>
      <Route index element={<Home />} />
      <Route path="about" element={<About />}>
        <Route path="/contact-us" element={<Contact />} />
      </Route>
    </Route>,
  ),
)

export const appRouter = createBrowserRouter(routes)
