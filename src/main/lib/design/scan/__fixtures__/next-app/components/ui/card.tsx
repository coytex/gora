import * as React from "react"

export function Card({ children }: { children: React.ReactNode }) {
  return <div className="rounded-md border">{children}</div>
}

export function CardHeader({ title }: { title: string }) {
  return <header>{title}</header>
}

export const cardPadding = 16
export function useCardState() {
  return React.useState(false)
}
