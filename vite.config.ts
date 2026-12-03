import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// `edgeone makers dev` mengharapkan frontend di port yang ia tentukan (mis. 6699).
// Ikuti PORT bila disetel, kalau tidak pakai default Vite.
const port = Number(process.env.PORT) || undefined;

export default defineConfig({
	plugins: [react()],
	server: { port, host: true },
});
