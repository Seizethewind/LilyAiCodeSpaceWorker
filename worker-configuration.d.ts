interface Env {
  LLM_API_URL?: string;
  LLM_API_KEY?: string;
  LLM_MODEL?: string;
  LLM_FORMAT?: string;
  ANTHROPIC_API_KEY?: string;
  APP_URL?: string;
  WORKSPACE_SIGNING_SECRET?: string;
  WORKSPACE_CALLBACK_SECRET?: string;
  MCP_SERVER_URL?: string;
  MCP_API_KEY?: string;
  MCP_API_KEYS?: string;
  GITHUB_TOKEN?: string;
  WORKSPACE_BRIDGE?: DurableObjectNamespace;
  ASSETS?: Fetcher;
}
