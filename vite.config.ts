import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { cloudflare } from "@cloudflare/vite-plugin";

const clientOnly = process.env.ZEROHOOK_CLIENT_ONLY === "1";

export default defineConfig({
  plugins: clientOnly
    ? [react(), tailwindcss()]
    : [react(), tailwindcss(), cloudflare()],
  ...(clientOnly ? { build: { outDir: "dist/client" } } : {}),
});
