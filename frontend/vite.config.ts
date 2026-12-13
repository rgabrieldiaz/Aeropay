import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // Load .env / .env.local from the repository root so `DEMETER_API_KEY` /
  // `VITE_DEMETER_API_KEY` / `VITE_CARDANO_NETWORK` work from one place.
  envDir: "..",
  server: {
    port: 5173,
    host: "0.0.0.0",
  },
});
