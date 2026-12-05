import type { Config } from "tailwindcss"
import plugin from "tailwindcss/plugin"

const config: Config = {
  content: ["./app/**/*.tsx"],
  theme: {
    colors: { white: "#fff", primary: { DEFAULT: "#0034ff", dark: "#0020aa" } },
    extend: {
      colors: { brand: "#123456", fromCall: require("./x"), fn: () => "#000", ref: someVar },
      fontSize: { sm: ["14px", { lineHeight: "20px" }], lg: "18px" },
      spacing: { 18: "4.5rem" },
    },
  },
  plugins: [plugin(() => {})],
}
export default config
