import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"

const buttonVariants = cva("inline-flex items-center", {
  variants: {
    variant: { default: "bg-primary", destructive: "bg-red-500", outline: "border" },
    size: { sm: "h-8", md: "h-10", lg: "h-12" },
  },
  defaultVariants: { variant: "default", size: "md" },
})

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(({ className, variant, size, ...props }, ref) => {
  return <button ref={ref} className={buttonVariants({ variant, size, className })} {...props} />
})
Button.displayName = "Button"

export { buttonVariants }
