import { expect, it } from "vitest"
import { resolveNewWorkspaceProject, selectedProjectFrom } from "./project-selection"

const home = { id: "service-home", name: "Home" }
const real = { id: "real-project", name: "App" }

it("preserves bootstrap selection but never submits a hidden service project", () => {
  expect(resolveNewWorkspaceProject(home, [real], [home, real])).toEqual({ project: null, clearSelection: false })
})
it("waits for a selectable project before allowing creation, without clearing during loading", () => {
  expect(resolveNewWorkspaceProject(home, undefined, undefined)).toEqual({ project: null, clearSelection: false })
  expect(resolveNewWorkspaceProject(real, undefined, [home, real])).toEqual({ project: null, clearSelection: false })
})
it("allows a visible project and clears only a project proven absent from the complete registry", () => {
  expect(resolveNewWorkspaceProject(real, [real], [home, real])).toEqual({ project: real, clearSelection: false })
  expect(resolveNewWorkspaceProject(home, [real], [real])).toEqual({ project: null, clearSelection: true })
  expect(resolveNewWorkspaceProject(null, [real], [real])).toEqual({ project: null, clearSelection: false })
})
it("keeps a just-opened project when its selectable cache is newer than the bootstrap registry", () => {
  expect(resolveNewWorkspaceProject(real, [real], [home])).toEqual({ project: real, clearSelection: false })
})

it("remembers a project picked from the list the way the folder dialog does", () => {
  expect(selectedProjectFrom({ id: "p1", name: "Demo Project", path: "/srv/maple", gitRemoteUrl: null, gitProvider: null, gitOwner: null, gitRepo: null, extra: "dropped" } as never)).toEqual({
    id: "p1", name: "Demo Project", path: "/srv/maple", gitRemoteUrl: null, gitProvider: null, gitOwner: null, gitRepo: null,
  })
  expect(selectedProjectFrom({ id: "p2", name: "B", path: "/b" })).toMatchObject({ id: "p2", path: "/b" })
})
