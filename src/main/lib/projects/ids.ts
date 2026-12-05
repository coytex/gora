/**
 * Import-free identity of a project archive uploaded from the Mac
 * («Новый проект» → «С этого Mac»): the desktop half stages the .tar.gz with
 * this kind/owner type through the resumable upload API, and
 * `projects.createNew {source: upload}` accepts only an asset of this kind.
 * Each import uses a fresh owner id so the upload API never "reuses" an
 * archive that an earlier import already consumed.
 */
export const PROJECT_IMPORT_KIND = "project-import"
export const PROJECT_IMPORT_OWNER = "project-import"
