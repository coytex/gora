// electron-vite: `import x from "./file?modulePath"` bundles the file on its own and yields the path of the output (used for worker threads).
declare module "*?modulePath" {
  const path: string
  export default path
}
