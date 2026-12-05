"use client"

import * as SelectPrimitive from "@radix-ui/react-select"
import * as React from "react"

import { cn } from "../../lib/utils"
import { PhoneMenuChrome, usePhoneMenuProps } from "../../features/mobile-shell/phone/phone-menu"
import { CheckIcon, ChevronDownIcon, ChevronUpIcon } from "@radix-ui/react-icons"
import {
  overlayContentBase,
  overlayMaxHeight,
  overlayAnimation,
  overlaySlideIn,
  overlayItemBase,
  overlayItemHover,
  overlayItemFocus,
  overlayItemDisabled,
  overlayItemTransition,
  overlayItemIndicator,
  overlayLabel,
  overlaySeparator,
} from "../../lib/overlay-styles"

const Select = SelectPrimitive.Root

const SelectGroup = SelectPrimitive.Group

const SelectValue = SelectPrimitive.Value

const SelectTrigger = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Trigger>
>(({ className, children, ...props }, ref) => (
  <SelectPrimitive.Trigger
    ref={ref}
    className={cn(
      "flex h-9 w-full items-center justify-between gap-2 rounded-sm border border-input bg-background px-3 py-2 text-start text-body text-foreground shadow-soft disabled:cursor-not-allowed disabled:opacity-50 data-[placeholder]:text-muted-foreground [&>span]:min-w-0",
      className,
    )}
    {...props}
  >
    {children}
    <SelectPrimitive.Icon asChild>
      <ChevronDownIcon
        width={16}
        height={16}
        strokeWidth={2}
        className="shrink-0 text-muted-foreground"
      />
    </SelectPrimitive.Icon>
  </SelectPrimitive.Trigger>
))
SelectTrigger.displayName = SelectPrimitive.Trigger.displayName

const SelectScrollUpButton = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.ScrollUpButton>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.ScrollUpButton>
>(({ className, ...props }, ref) => (
  <SelectPrimitive.ScrollUpButton
    ref={ref}
    className={cn(
      "absolute top-0 left-0 right-0 z-10 flex cursor-default items-center justify-center h-6 bg-gradient-to-b from-popover via-popover/80 to-transparent animate-in fade-in-0 duration-150",
      className,
    )}
    {...props}
  >
    <ChevronUpIcon
      width={16}
      height={16}
      strokeWidth={2}
      className="shrink-0 text-muted-foreground"
    />
  </SelectPrimitive.ScrollUpButton>
))
SelectScrollUpButton.displayName = SelectPrimitive.ScrollUpButton.displayName

const SelectScrollDownButton = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.ScrollDownButton>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.ScrollDownButton>
>(({ className, ...props }, ref) => (
  <SelectPrimitive.ScrollDownButton
    ref={ref}
    className={cn(
      "absolute bottom-0 left-0 right-0 z-10 flex cursor-default items-center justify-center h-6 bg-gradient-to-t from-popover via-popover/80 to-transparent animate-in fade-in-0 duration-150",
      className,
    )}
    {...props}
  >
    <ChevronDownIcon
      width={16}
      height={16}
      strokeWidth={2}
      className="shrink-0 text-muted-foreground"
    />
  </SelectPrimitive.ScrollDownButton>
))
SelectScrollDownButton.displayName =
  SelectPrimitive.ScrollDownButton.displayName

const SelectContent = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Content>
>(({ className, children, position = "popper", ...props }, ref) => {
  // On a phone the list is a bottom sheet (always popper: the sheet CSS pins its wrapper to the bottom edge)
  const sheet = usePhoneMenuProps()
  if (sheet.phone) position = "popper"
  return (
  <SelectPrimitive.Portal>
    <SelectPrimitive.Content
      ref={ref}
      className={cn(
        overlayContentBase,
        overlayMaxHeight,
        overlayAnimation,
        overlaySlideIn,
        "relative",
        position === "popper" &&
          "min-w-[var(--radix-select-trigger-width)] data-[side=bottom]:translate-y-1 data-[side=left]:-translate-x-1 data-[side=right]:translate-x-1 data-[side=top]:-translate-y-1",
        sheet.className,
        className,
      )}
      position={position}
      {...sheet.contentProps}
      {...props}
    >
      <PhoneMenuChrome />
      <SelectScrollUpButton />
      <SelectPrimitive.Viewport
        className={cn(
          "py-1 max-h-[inherit] overflow-y-auto",
          position === "popper" && "h-[var(--radix-select-trigger-height)]",
        )}
      >
        {children}
      </SelectPrimitive.Viewport>
      <SelectScrollDownButton />
    </SelectPrimitive.Content>
  </SelectPrimitive.Portal>
  )
})
SelectContent.displayName = SelectPrimitive.Content.displayName

const SelectLabel = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Label>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Label>
>(({ className, ...props }, ref) => (
  <SelectPrimitive.Label
    ref={ref}
    className={cn(overlayLabel, className)}
    {...props}
  />
))
SelectLabel.displayName = SelectPrimitive.Label.displayName

const SelectItem = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Item>
>(({ className, children, ...props }, ref) => {
  // Check if children contains a description (has data-desc attribute)
  const hasDescription = React.Children.toArray(children).some(
    (child) =>
      React.isValidElement(child) &&
      (child.props as Record<string, unknown>)?.["data-desc"] !== undefined,
  )

  return (
    <SelectPrimitive.Item
      ref={ref}
      className={cn(
        // Use shared overlay item styles with left padding for check indicator
        overlayItemBase,
        overlayItemHover,
        overlayItemFocus,
        overlayItemDisabled,
        overlayItemTransition,
        "pl-7 pr-2",
        hasDescription ? "min-h-auto py-2 items-start" : "items-center",
        className,
      )}
      {...props}
    >
      <span className={cn(overlayItemIndicator, hasDescription && "mt-1")}>
        <SelectPrimitive.ItemIndicator>
          <CheckIcon
            width={16}
            height={16}
            strokeWidth={2}
            className="shrink-0 text-muted-foreground"
          />
        </SelectPrimitive.ItemIndicator>
      </span>

      <SelectPrimitive.ItemText className="flex flex-col gap-1">
        {children}
      </SelectPrimitive.ItemText>
    </SelectPrimitive.Item>
  )
})
SelectItem.displayName = SelectPrimitive.Item.displayName

const SelectSeparator = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Separator>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Separator>
>(({ className, ...props }, ref) => (
  <SelectPrimitive.Separator
    ref={ref}
    className={cn(overlaySeparator, className)}
    {...props}
  />
))
SelectSeparator.displayName = SelectPrimitive.Separator.displayName

export {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
}
