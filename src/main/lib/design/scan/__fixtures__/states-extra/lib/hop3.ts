// Three hops from a page: must not count
export const hop3 = (x: string) => (x.length === 0 ? "none" : "some")
