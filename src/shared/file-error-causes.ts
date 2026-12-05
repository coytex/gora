/**
 * `error.data.cause` of a refused file call that is NOT a role refusal and NOT a session problem
 *. A client must show the message and keep its session.
 */
/** The server user has no OS permission for the file (EACCES / EPERM). */
export const FILE_PERMISSION_DENIED = "FILE_PERMISSION_DENIED"
/** The path is outside the shared Files tree or is not an ordinary shared path (a root, `.gora-*`, a symlink, `..`). */
export const FILE_PATH_UNAVAILABLE = "FILE_PATH_UNAVAILABLE"
