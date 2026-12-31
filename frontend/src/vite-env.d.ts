interface ViteTypeOptions {
  strictImportMetaEnv: true;
}

interface ImportMetaEnv {
  readonly KANSODO_API_URL: string;
  readonly KANSODO_AUTH_URL: string;
  readonly KANSODO_WEB_CLIENT_ID: string;
}
