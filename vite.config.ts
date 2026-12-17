import { defineConfig } from "vite"
import { gui } from "@opencode/plugin/gui/vite"

export default defineConfig({
  plugins: [gui({ entry: "src/gui.tsx", outFile: "dist/gui-experimental.cjs" })],
  esbuild: {
    // Keep component names in the shipped bundle, so the picker is identifiable
    // in the built file (and in a host stack trace).
    keepNames: true,
  },
})
