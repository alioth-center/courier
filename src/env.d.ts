declare global {
  namespace Cloudflare {
    interface Env {
      FEISHU_APP_ID: string;
      FEISHU_APP_SECRET: string;
      FEISHU_VERIFICATION_TOKEN: string;
      FEISHU_API_BASE_URL?: string;
      DEFAULT_GITEA_HOST?: string;
    }
  }
  interface Env extends Cloudflare.Env {}
}

export {};
