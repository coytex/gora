import * as React from "react"
import * as PopoverPrimitive from "@radix-ui/react-popover"

import { cn } from "../../lib/utils"
import { PhoneMenuChrome, usePhoneMenuProps } from "../../features/mobile-shell/phone/phone-menu"
import {
  overlayContentBase,
  overlayMaxHeight,
  overlayAnimation,
  overlaySlideIn,
} from "../../lib/overlay-styles"

const Popover = PopoverPrimitive.Root

const PopoverTrigger = PopoverPrimitive.Trigger

const PopoverAnchor = PopoverPrimitive.Anchor

const PopoverContent = React.forwardRef<
  React.ElementRef<typeof PopoverPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof PopoverPrimitive.Content> & {
    forceDark?: boolean
    /** On a phone a popover is a bottom sheet; pass false for one that must stay anchored (a picker pinned to its field). */
    phoneSheet?: boolean
  }
>(
  (
    { className, align = "center", sideOffset = 4, forceDark: _legacyForceDark, phoneSheet = true, children, ...props },
    ref,
  ) => {
    const sheet = usePhoneMenuProps({ enabled: phoneSheet })
    return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        ref={ref}
        align={align}
        sideOffset={sideOffset}
        className={cn(
          overlayContentBase,
          overlayMaxHeight,
          overlayAnimation,
          overlaySlideIn,
          "min-w-[200px] py-1",
          sheet.className,
          className,
        )}
        data-popover="true"
        {...sheet.contentProps}
        {...props}
      >
        <PhoneMenuChrome enabled={phoneSheet} />
        {children}
      </PopoverPrimitive.Content>
    </PopoverPrimitive.Portal>
    )
  },
)
PopoverContent.displayName = PopoverPrimitive.Content.displayName

const PopoverClose = PopoverPrimitive.Close

export { Popover, PopoverTrigger, PopoverContent, PopoverAnchor, PopoverClose }
