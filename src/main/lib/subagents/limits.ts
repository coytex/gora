/** Children of one parent execution that run at once; further Task calls wait for a free place (or are refused when they cannot wait). */
export const MAX_CHILDREN_PER_PARENT = 8

/**
 * Task children alive at once on the whole server, across all parents and
 * projects. Eight tasks that each fan out eight children would be 64 agent
 * processes beside the owner's own work and the peer's builds; past this the
 * next Task waits for a place (it is queued, not refused, where it may wait).
 */
export const MAX_CHILDREN_GLOBAL = 24
