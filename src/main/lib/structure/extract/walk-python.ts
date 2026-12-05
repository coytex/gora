/** Which files of a Python backend the extractor reads: .py (routes, SQLAlchemy) and .sql (tables). */
export const PY_EXT = /\.py$/
export const SQL_EXT = /\.sql$/

/** Directories that hold libraries or build output and never the project's own code. */
export const PY_SKIPPED_DIRS = new Set(["venv", ".venv", "site-packages", "__pycache__", ".local", ".tox", ".mypy_cache", ".pytest_cache", ".ruff_cache", ".eggs", ".ipynb_checkpoints"])
/** Skipped only for Python and SQL files (a TypeScript folder with these names is fine). */
const PY_ONLY_SKIPPED = new Set(["env", "tests", "test", "testing", "alembic_versions"])

export const isPythonFile = (rel: string) => PY_EXT.test(rel) && !/(^|\/)(test_[^/]*|[^/]*_test|conftest)\.py$/.test(rel)
export const isSqlFile = (rel: string) => SQL_EXT.test(rel)

/** True when a .py/.sql file lies under a directory that is not project code (test folders, alembic versions, virtualenvs). */
export function isPyIgnoredRel(rel: string): boolean {
  const segs = rel.split("/").filter(Boolean)
  const dirs = segs.slice(0, -1)
  if (dirs.some((s) => PY_SKIPPED_DIRS.has(s) || PY_ONLY_SKIPPED.has(s) || s.endsWith(".egg-info") || s.endsWith(".dist-info"))) return true
  for (let i = 0; i + 1 < dirs.length; i++) if (dirs[i] === "migrations" && dirs[i + 1] === "versions") return true
  return false
}
