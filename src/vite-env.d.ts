/// <reference types="vite/client" />

declare global {
  /**
   * True for `pnpm dev:web` (Vite `--mode bridge`), which runs the renderer in a
   * browser against the Rust dev bridge. Always false in production builds.
   */
  const __TAURI_BRIDGE__: boolean;
}

export {};
