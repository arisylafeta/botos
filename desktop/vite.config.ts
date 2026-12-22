import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// 3020 so a running deployment's app (3010) and API (3001) are untouched while the shell is
// developed against them.
export default defineConfig({
  plugins: [react()],
  // A launcher built for one self-hosted BotOS server opens it at launch (src/remoteServerUrl.ts). Only this one
  // variable is read, so no other SUPABOTS_* value from the build's environment lands in the bundle.
  define: {
    "import.meta.env.SUPABOTS_SERVER_URL": JSON.stringify(
      process.env.SUPABOTS_SERVER_URL ?? "",
    ),
  },
  clearScreen: false,
  server: { port: 3020, strictPort: true },
  build: { outDir: "dist", emptyOutDir: true },
});
