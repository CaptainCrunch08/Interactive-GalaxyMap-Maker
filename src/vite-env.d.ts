/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_DEV_AUTH_EMAIL?: string;
  /** When "1", send X-Dev-Email (forces one shared identity — avoid for multiplayer). */
  readonly VITE_FORCE_DEV_EMAIL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
