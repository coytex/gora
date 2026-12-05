import { type ClassValue, clsx } from "clsx"
import { extendTailwindMerge } from "tailwind-merge"

// The type scale keys in tailwind.config.js are font sizes; without this, tailwind-merge
// reads text-meta and the like as text colours and drops them next to text-foreground.
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      "font-size": [{ text: ["meta", "caption", "body", "lead", "title", "display", "masthead"] }],
      // shadow-soft / shadow-float are shadow sizes, not colours, so shadow-none can replace them
      shadow: [{ shadow: ["soft", "float"] }],
    },
  },
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

// Re-export platform utilities
export { isMacOS as isMac } from "./utils/platform"
