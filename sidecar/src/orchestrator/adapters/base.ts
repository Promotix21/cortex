import { ConversationTurn } from '../index.js';

export interface ProviderCapabilities {
  supportsReasoning: boolean;
  supportsFunctionCalling: boolean;
  supportsStreaming: boolean;
  supportsImages: boolean;
  maxContextTokens: number;
}

export type AgentEvent =
  | { type: 'reasoning'; content: string }
  | { type: 'chunk'; content: string }
  | { type: 'tool_use'; id: string; name: string; args: any }
  | { type: 'tool_result'; toolId: string; result: any; error?: string }
  | { type: 'reflection'; content: string }
  | { type: 'warning'; content: string }
  | { type: 'usage'; inputTokens: number; outputTokens: number }
  | { type: 'error'; content: string }
  | { type: 'done'; content: string };

export interface AgentContext {
  projectId: string;
  sessionId?: string;
  history: ConversationTurn[];
  systemPrompt: string;
}

export interface ProviderAdapter {
  readonly id: string;
  readonly capabilities: ProviderCapabilities;
  
  streamCompletion(
    prompt: string,
    context: AgentContext,
    tools: any[],
    toolResults: any[]
  ): AsyncGenerator<AgentEvent>;
}

export interface UsageMetrics {
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
}
