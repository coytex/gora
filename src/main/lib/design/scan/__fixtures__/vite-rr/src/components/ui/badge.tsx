import { cva, type VariantProps } from "class-variance-authority"

const badge = cva("rounded-lg px-2", {
  variants: { tone: { neutral: "bg-gray-100", success: "bg-green-100", danger: "bg-red-100" } },
})

export function Badge({ tone, children }: VariantProps<typeof badge> & { children: React.ReactNode }) {
  return <span className={badge({ tone })}>{children}</span>
}
