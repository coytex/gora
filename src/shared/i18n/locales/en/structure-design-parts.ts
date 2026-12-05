import { structureDesignBrand } from "./design-brand"
import { structureDesignScreens } from "./design-screens"
import { structureDesignCanvas } from "./design-canvas"
import { structureDesignCanvasLinks } from "./design-canvas-links"
import { structureDesignCanvasEditor } from "./design-canvas-editor"
import { structureDesignLinks } from "./design-links"
import { structureDesignBuild } from "./design-build"
import { structureDesignFinal } from "./design-final"
import { structureDesignGen } from "./design-gen"

/**
 * The strings of the design views, one file each (design-brand, design-screens, design-links, design-build). A new file is
 * one import and one spread here; structure.ts does not change.
 */
export const structureDesignParts = {
  ...structureDesignBrand,
  ...structureDesignScreens,
  ...structureDesignCanvas,
  ...structureDesignCanvasLinks,
  ...structureDesignCanvasEditor,
  ...structureDesignLinks,
  ...structureDesignBuild,
  ...structureDesignFinal,
  ...structureDesignGen,
}
