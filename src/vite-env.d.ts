/// <reference types="vite/client" />

/** Browser-visible configuration. Everything here is PUBLIC (it ships in the bundle): never put a secret in a VITE_* variable. */
interface ImportMetaEnv {
  /** Tinker API address. Defaults to http://<current host>:8787. */
  readonly VITE_API_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
