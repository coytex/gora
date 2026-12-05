import type { ErrorKind } from "../../lib/kinds"

// isLoading would show a spinner here
/* hasError: nothing, and "No rows found" is only a comment */
export default function Plain() {
  const kind: ErrorKind = "none"
  return <p>{kind}</p>
}
