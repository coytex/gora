"use client"

import { useT } from "../../../lib/i18n"
import { AnimatePresence, motion } from "motion/react"
import { useEffect, useState, useRef } from "react"
import { createPortal } from "react-dom"
import { Button } from "../../../components/ui/button"
import { Input } from "../../../components/ui/input"

interface AgentsRenameSubChatDialogProps {
  isOpen: boolean
  onClose: () => void
  onSave: (name: string) => Promise<void>
  currentName: string
  isLoading?: boolean
}

const EASING_CURVE = [0.2, 0, 0, 1] as const
const INTERACTION_DELAY_MS = 250

export function AgentsRenameSubChatDialog({
  isOpen,
  onClose,
  onSave,
  currentName,
  isLoading = false,
}: AgentsRenameSubChatDialogProps) {
  const t = useT()
  const [mounted, setMounted] = useState(false)
  const [name, setName] = useState(currentName)
  const [isSaving, setIsSaving] = useState(false)
  const openAtRef = useRef<number>(0)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setMounted(true)
  }, [])

  useEffect(() => {
    if (isOpen) {
      openAtRef.current = performance.now()
      setName(currentName)
    }
  }, [isOpen, currentName])

  const handleAnimationComplete = () => {
    // Focus and select input after animation completes (only if still open)
    if (isOpen) {
      inputRef.current?.focus()
      inputRef.current?.select()
    }
  }

  useEffect(() => {
    if (!isOpen) return

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault()
        handleClose()
      }
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault()
        handleSave()
      }
    }

    document.addEventListener("keydown", handleKeyDown)
    return () => document.removeEventListener("keydown", handleKeyDown)
  }, [isOpen, name])

  const handleClose = () => {
    const canInteract = performance.now() - openAtRef.current > INTERACTION_DELAY_MS
    if (!canInteract || isSaving) return
    onClose()
  }

  const handleSave = async () => {
    const trimmedName = name.trim()
    if (!trimmedName || trimmedName === currentName) {
      handleClose()
      return
    }
    
    setIsSaving(true)
    try {
      await onSave(trimmedName)
      handleClose()
    } catch {
      // Error is already handled by parent (toast), keep dialog open
    } finally {
      setIsSaving(false)
    }
  }

  if (!mounted) return null

  const portalTarget = typeof document !== "undefined" ? document.body : null
  if (!portalTarget) return null

  return createPortal(
    <AnimatePresence mode="wait" initial={false}>
      {isOpen && (
        <>
          {/* Overlay */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{
              opacity: 1,
              transition: { duration: 0.18, ease: EASING_CURVE },
            }}
            exit={{
              opacity: 0,
              pointerEvents: "none" as const,
              transition: { duration: 0.15, ease: EASING_CURVE },
            }}
            className="fixed inset-0 z-[45] bg-black/25"
            onClick={handleClose}
            style={{ pointerEvents: "auto" }}
            data-modal="agents-rename-subchat"
          />

          {/* Main Dialog */}
          <div className="fixed top-[50%] left-[50%] translate-x-[-50%] translate-y-[-50%] z-[46] pointer-events-none">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2, ease: EASING_CURVE }}
              onAnimationComplete={handleAnimationComplete}
              className="w-[90vw] max-w-[400px] pointer-events-auto"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="bg-background rounded-xl border border-hairline shadow-float overflow-hidden" data-canvas-dialog>
                <div className="p-6">
                  <h2 className="text-title font-medium mb-4">
                    {t("chat.rename.title")}
                  </h2>

                  {/* Input */}
                  <Input
                    ref={inputRef}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={t("chat.rename.placeholder")}
                    className="w-full h-11 text-body"
                    disabled={isSaving || isLoading}
                  />
                </div>

                {/* Footer with buttons */}
                <div className="bg-muted p-4 flex justify-between border-t border-hairline rounded-b-xl">
                  <Button
                    onClick={handleClose}
                    variant="ghost"
                    disabled={isSaving || isLoading}
                    className="rounded-md"
                  >
                    {t("common.cancel")}
                  </Button>
                  <Button
                    onClick={handleSave}
                    variant="default"
                    disabled={!name.trim() || name.trim() === currentName || isSaving || isLoading}
                    className="rounded-md"
                  >
                    {isSaving || isLoading ? t("chat.rename.saving") : t("common.save")}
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

