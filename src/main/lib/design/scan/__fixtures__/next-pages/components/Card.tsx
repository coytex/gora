import { forwardRef, memo } from "react"

type CardProps = { title: string; tone?: "plain" | "brand" | "danger"; compact?: boolean }

const Card = memo(forwardRef<HTMLDivElement, CardProps>(function Card({ title, tone = "plain" }, ref) {
  return <div ref={ref} className={tone}>{title}</div>
}))

export default Card
