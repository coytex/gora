import { createContext, useContext } from "react"

/** The branch the tab shows (a branch id of `projectBranches.list`); undefined is the project's main checkout. */
export const BranchContext = createContext<string | undefined>(undefined)
export const useViewBranch = (): string | undefined => useContext(BranchContext)

/** Query input with the branch added only when it is not the main checkout (so the main views ask exactly what they always asked). */
export const withBranch = <T extends object>(input: T, branch: string | undefined): T & { branch?: string } => (branch ? { ...input, branch } : input)
