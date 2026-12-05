import React from "react"
import { SettingsInfo } from "../settings-layout"

/** A status line under a row: a dot and one short sentence (warning in amber). */
export function Note({ tone, children }: { tone?: "warning"; children: React.ReactNode }) {
  return <p className="models-note" data-tone={tone} role={tone ? "status" : undefined}><span className="settings-status-dot" aria-hidden="true" /><span className="min-w-0">{children}</span></p>
}

/** The row grid of the page: label (+ info icon) left, state or actions right, optional controls line below. */
export function ModelRow({ label, info, end, controls, notes, title }: { label: React.ReactNode; info?: string; end?: React.ReactNode; controls?: React.ReactNode; notes?: React.ReactNode; title?: boolean }) {
  return <>
    <div className="models-row" data-title={title ? "" : undefined}>
      <div className="models-row-head">
        <div className="models-row-label"><span className={title ? "models-title" : "settings-row-label"}>{label}</span>{info ? <SettingsInfo text={info} /> : null}</div>
        {end ? <div className="models-row-end">{end}</div> : null}
      </div>
      {controls}
    </div>
    {notes}
  </>
}
