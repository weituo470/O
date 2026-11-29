export const API_PROVIDERS = ['deepseek', 'openai-compatible', 'anthropic'] as const;
export type ApiProvider = typeof API_PROVIDERS[number];
export const API_NAMES: Record<ApiProvider, string> = {
  deepseek:'DeepSeek', 'openai-compatible':'OpenAI 兼容', anthropic:'Claude',
};
export const API_BASES = {
  deepseek:'https://api.deepseek.com', anthropic:'https://api.anthropic.com/v1',
} as const;
export const DEEPSEEK_EFFORTS = ['none', 'low', 'high', 'max'] as const;
export type ApiEffort = typeof DEEPSEEK_EFFORTS[number];
export type ApiRoute = 'codex' | null | string;
export type ApiConnection = {
  id:string; revision:string; provider:ApiProvider; label:string; baseUrl:string; model:string;
  vision:boolean; shareContext:boolean; effort:ApiEffort|null; hasKey:boolean;
};
export type ApiDraft = Omit<ApiConnection,'id'|'revision'|'hasKey'> & {
  id?:string; revision?:string; key?:string;
};
export type ApiSettings = { connections:ApiConnection[]; active:ApiRoute; legacy:boolean; error?:string };
export type ModelDestination = { route:ApiRoute; revision?:string };
export type ApiCommand =
  | { op:'api-save'|'api-test'; draft:ApiDraft; makeDefault?:boolean }
  | { op:'api-remove'; id:string; revision:string }
  | { op:'api-default'; id:ApiRoute; revision?:string };

export function deepseekEfforts(provider: ApiProvider, model: string): readonly ApiEffort[] {
  return provider==='deepseek' && /^(?:deepseek-flash|deepseek-v4-pro)$/.test(model) ? DEEPSEEK_EFFORTS : [];
}
