/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./pages/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        brand: "#0034ff",
        ink: { 500: "#222222", 900: "#000000" },
        ...extraColors,
      },
      borderRadius: { card: "12px" },
      spacing: { gutter: "24px" },
      fontFamily: { display: ["Fraunces", "serif"] },
    },
  },
}
