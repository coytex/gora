import { AnimatePresence, motion } from "motion/react"
import { useEffect, useState, useRef, useCallback } from "react"
import { createPortal } from "react-dom"
import { Button } from "./ui/button"
import { Checkbox } from "./ui/checkbox"
import { useT } from "../lib/i18n"

interface ConfirmArchiveDialogProps {
  isOpen: boolean
  onClose: () => void
  onConfirm: (deleteWorktree: boolean) => void
  activeProcessCount: number
  hasWorktree: boolean
  uncommittedCount: number
}

const EASING_CURVE = [0.2, 0, 0, 1] as const
const INTERACTION_DELAY_MS = 250

export function ConfirmArchiveDialog({
  isOpen,
  onClose,
  onConfirm,
  activeProcessCount,
  hasWorktree,
  uncommittedCount,
}: ConfirmArchiveDialogProps) {
  const t = useT()
  const [mounted, setMounted] = useState(false)
  const [deleteWorktree, setDeleteWorktree] = useState(false)
  const openAtRef = useRef<number>(0)
  const confirmButtonRef = useRef<HTMLButtonElement>(null)
  // Use ref to avoid re-registering keydown listener when checkbox changes
  const deleteWorktreeRef = useRef(deleteWorktree)
  deleteWorktreeRef.current = deleteWorktree

  useEffect(() => {
    setMounted(true)
  }, [])

  useEffect(() => {
    if (isOpen) {
      openAtRef.current = performance.now()
      // Reset checkbox when dialog opens
      setDeleteWorktree(false)
    }
  }, [isOpen])

  const handleAnimationComplete = useCallback(() => {
    if (isOpen) {
      confirmButtonRef.current?.focus()
    }
  }, [isOpen])

  const handleClose = useCallback(() => {
    const canInteract = performance.now() - openAtRef.current > INTERACTION_DELAY_MS
    if (!canInteract) return
    onClose()
  }, [onClose])

  const handleConfirm = useCallback(() => {
    const canInteract = performance.now() - openAtRef.current > INTERACTION_DELAY_MS
    if (!canInteract) return
    onConfirm(deleteWorktreeRef.current)
    onClose()
  }, [onConfirm, onClose])

  useEffect(() => {
    if (!isOpen) return

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault()
        handleClose()
      }
      if (event.key === "Enter") {
        event.preventDefault()
        handleConfirm()
      }
    }

    document.addEventListener("keydown", handleKeyDown)
    return () => document.removeEventListener("keydown", handleKeyDown)
  }, [isOpen, handleClose, handleConfirm])

  if (!mounted) return null

  const portalTarget = typeof document !== "undefined" ? document.body : null
  if (!portalTarget) return null

  const hasProcesses = activeProcessCount > 0
  const showWarning = deleteWorktree && uncommittedCount > 0

  return createPortal(
    <AnimatePresence mode="wait" initial={false}>
      {isOpen && (
        <>
          {/* Overlay */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{
              opacity: 1,
              transition: { duration: 0.15, ease: EASING_CURVE },
            }}
            exit={{
              opacity: 0,
              pointerEvents: "none" as const,
              transition: { duration: 0.15, ease: EASING_CURVE },
            }}
            className="fixed inset-0 z-[45] bg-black/25"
            onClick={handleClose}
            style={{ pointerEvents: "auto" }}
            data-modal="confirm-archive-dialog"
          />

          {/* Main Dialog */}
          <div className="fixed top-[50%] left-[50%] translate-x-[-50%] translate-y-[-50%] z-[46] pointer-events-none">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15, ease: EASING_CURVE }}
              onAnimationComplete={handleAnimationComplete}
              className="w-[90vw] max-w-[400px] pointer-events-auto"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="bg-background rounded-xl border border-hairline shadow-float overflow-hidden" data-canvas-dialog>
                <div className="p-6">
                  <h2 className="text-title font-medium mb-4">
                    {t("core.confirmArchive.title")}
                  </h2>

                  {/* Active processes warning */}
                  {hasProcesses && (
                    <p className="text-body text-muted-foreground mb-4">
                      {t("core.confirmArchive.processes", { count: activeProcessCount })}
                    </p>
                  )}

                  {/* Worktree checkbox */}
                  {hasWorktree && (
                    <div className="space-y-2">
                      <label className="flex items-center gap-3 cursor-pointer">
                        <Checkbox
                          checked={deleteWorktree}
                          onCheckedChange={(checked) => setDeleteWorktree(checked === true)}
                        />
                        <span className="text-body select-none">
                          {t("core.confirmArchive.deleteWorktree")}
                        </span>
                      </label>

                      {/* Uncommitted changes warning */}
                      {showWarning && (
                        <p className="text-body text-warning ml-7">
                          {t("core.confirmArchive.uncommitted", { count: uncommittedCount })}
                        </p>
                      )}
                    </div>
                  )}
                </div>

                {/* Footer with buttons */}
                <div className="bg-muted p-4 flex justify-between border-t border-hairline rounded-b-xl">
                  <Button
                    onClick={handleClose}
                    variant="ghost"
                    className="rounded-md"
                  >
                    {t("common.cancel")}
                  </Button>
                  <Button
                    ref={confirmButtonRef}
                    onClick={handleConfirm}
                    variant="default"
                    className="rounded-md"
                  >
                    {t("core.confirmArchive.archive")}
                  </Button>
                </div>
              </div>
            </motion.div>
          </div>
        </>
      )}
    </AnimatePresence>,
    portalTarget,
  )
}
