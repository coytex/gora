import { hop3 } from "./hop3"

// Two hops from a page: reads data and shows a spinner while it loads
export const hop2 = (x: string) => (x === "x" ? "<Spinner />" : hop3(x))
