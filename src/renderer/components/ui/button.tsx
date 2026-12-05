import { Slot } from "@radix-ui/react-slot"
import { cva, type VariantProps } from "class-variance-authority"
import * as React from "react"

import { cn } from "../../lib/utils"

// A filled button that is unavailable turns neutral (muted surface, muted text, a hairline) instead of
// a see-through accent: the colour only appears once the action can run. Neutral variants keep the fade.
const disabledFilled =
  "disabled:bg-muted disabled:text-muted-foreground disabled:shadow-[inset_0_0_0_1px_theme(colors.hairline.DEFAULT)] dark:disabled:shadow-[inset_0_0_0_1px_theme(colors.hairline.DEFAULT)]"

const buttonVariants = cva(
  "inline-flex items-center justify-center whitespace-nowrap rounded-md text-body font-medium transition-colors disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          `bg-primary text-primary-foreground hover:bg-primary/90 ${disabledFilled}`,
        destructive:
          `bg-destructive text-destructive-foreground shadow-soft hover:bg-destructive/90 ${disabledFilled}`,
        outline:
          "border border-input bg-background shadow-soft hover:bg-accent hover:text-accent-foreground disabled:opacity-50",
        secondary:
          "bg-secondary text-secondary-foreground border border-input shadow-soft hover:bg-secondary/80 disabled:opacity-50",
        ghost: "hover:bg-accent hover:text-accent-foreground disabled:opacity-50",
        link: "text-primary underline-offset-4 hover:underline disabled:opacity-50",
      },
      size: {
        sm: "h-7 rounded-md px-3",
        // default: "h-9 px-4 py-2",
        default: "h-7 rounded-md px-3",
        lg: "h-10 rounded-md px-8",
        icon: "h-7 w-7",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
)

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button"
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
      />
    )
  },
)
Button.displayName = "Button"

export { Button, buttonVariants }
