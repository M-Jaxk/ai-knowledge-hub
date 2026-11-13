export const LLM_PROVIDER = Symbol('LLM_PROVIDER');

export type LLMMessageRole = 'system' | 'user' | 'assistant';

export interface LLMMessage {
  role: LLMMessageRole;
  content: string;
}

export interface LLMRequest {
  messages: LLMMessage[];
  temperature?: number;
}

export interface LLMUsage {
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface LLMResponse {
  content: string;
  model: string;
  usage: LLMUsage;
}

export interface LLMProvider {
  generateResponse(request: LLMRequest): Promise<LLMResponse>;
}
