import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react-swc";
import path from "path";

/** As funções do servidor (Deno) importam por endereço; nos testes, usa o pacote local. */
const denoImports = {
  name: "deno-imports",
  enforce: "pre" as const,
  transform(code: string, id: string) {
    if (!id.replace(/\\/g, "/").includes("/supabase/functions/")) return;
    return code
      .replace(/"https:\/\/esm\.sh\/@supabase\/supabase-js@2[^"]*"/g, '"@supabase/supabase-js"')
      .replace(/"npm:web-push@[^"]*"/g, '"@/test/stubs/web-push"');
  },
};

export default defineConfig({
  plugins: [denoImports, react()],
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
  },
  resolve: {
    alias: { "@": path.resolve(__dirname, "./src") },
  },
});
