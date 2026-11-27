import stylexVite from "@stylexjs/unplugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type PluginOption } from "vite";

// The package types its default export as CommonJS; under ESM it is the plugin factory.
const stylex = stylexVite as unknown as () => PluginOption;
const port = Number(process.env.SWARM_BOARD_PORT ?? 4517);

export default defineConfig({
  // StyleX compiles this app's own stylex.create() calls; Astryx itself comes prebuilt (astryx.css).
  plugins: [stylex(), react()],
  server: { proxy: { "/api": `http://127.0.0.1:${port}` } },
  build: { outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 1500 },
});
