import { ProviderAdapter, ProviderCapabilities, AgentContext, AgentEvent } from './base.js';

export class OpenAICompatibleAdapter implements ProviderAdapter {
  readonly capabilities: ProviderCapabilities;

  // OpenAI requires: assistant(tool_calls) → tool(results).
  // Store the assistant's tool_calls message from the previous iteration so we can
  // re-inject it before tool result messages on the next call.
  private pendingAssistantMessage: any = null;

  constructor(
    readonly id: string,
    private baseUrl: string,
    private apiKey: string,
    private modelId: string,
    private enableTools = true
  ) {
    this.capabilities = {
      supportsReasoning: true,
      supportsFunctionCalling: enableTools,
      supportsStreaming: true,
      supportsImages: false,
      maxContextTokens: 32000,
    };
  }

  async *streamCompletion(
    prompt: string,
    context: AgentContext,
    tools: any[],
    toolResults: any[]
  ): AsyncGenerator<AgentEvent> {
    try {
      const messages: any[] = [{ role: 'system', content: context.systemPrompt }];

      for (const turn of context.history) {
        messages.push({ role: turn.role, content: turn.content });
      }

      if (toolResults?.length > 0 && this.pendingAssistantMessage) {
        // Re-inject the assistant's tool_calls message, then the tool results.
        // OpenAI requires: assistant(tool_calls) → tool(result) in sequence.
        messages.push(this.pendingAssistantMessage);
        for (const tr of toolResults) {
          messages.push({ role: 'tool', tool_call_id: tr.callId, content: JSON.stringify(tr.result ?? tr.error ?? '') });
        }
      }

      this.pendingAssistantMessage = null;

      messages.push({ role: 'user', content: prompt });

      const toolsPayload = this.enableTools
        ? tools.map(t => ({ 
            type: 'function', 
            function: { name: t.name, description: t.description, parameters: t.inputSchema } 
          }))
        : undefined;

      const response = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 
          'Content-Type': 'application/json', 
          'Authorization': `Bearer ${this.apiKey}` 
        },
        body: JSON.stringify({
          model: this.modelId,
          messages,
          stream: true,
          max_tokens: 4096,
          temperature: 0.5,
          ...(toolsPayload ? { tools: toolsPayload } : {}),
        })
      });

      if (!response.ok) {
        if (response.status === 429) throw new Error('Rate limit hit — NVIDIA NIM allows ~40 req/min. Wait a moment and retry.');
        if (response.status === 502 || response.status === 503) throw new Error(`${this.modelId} is temporarily unavailable on NVIDIA NIM (${response.status}). Try again in a minute or switch provider.`);
        throw new Error(`API error: ${response.status}`);
      }
      
      const reader = response.body?.getReader();
      const decoder = new TextDecoder();
      const toolCallAccum: Record<number, { id: string; name: string; args: string }> = {};

      while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        
        const chunk = decoder.decode(value);
        for (const line of chunk.split('\n').filter(l => l.startsWith('data: '))) {
          const data = line.slice(6);
          if (data === '[DONE]') break;
          
          try {
            const parsed = JSON.parse(data);
            const delta = parsed.choices[0]?.delta;
            
            if (delta?.content) {
              yield { type: 'chunk', content: delta.content };
            }
            
            if (delta?.tool_calls) {
              for (const tc of delta.tool_calls) {
                const idx: number = tc.index ?? 0;
                if (!toolCallAccum[idx]) toolCallAccum[idx] = { id: '', name: '', args: '' };
                if (tc.id) toolCallAccum[idx].id = tc.id;
                if (tc.function?.name) toolCallAccum[idx].name = tc.function.name;
                if (tc.function?.arguments) toolCallAccum[idx].args += tc.function.arguments;
              }
            }
          } catch {}
        }
      }

      const toolCallList = Object.values(toolCallAccum);
      if (toolCallList.length > 0) {
        // Store the assistant's tool_calls message for re-injection on the next call.
        this.pendingAssistantMessage = {
          role: 'assistant',
          content: null,
          tool_calls: toolCallList.map(tc => ({
            id: tc.id,
            type: 'function',
            function: { name: tc.name, arguments: tc.args }
          }))
        };

        for (const tc of toolCallList) {
          try {
            yield { type: 'tool_use', id: tc.id, name: tc.name, args: JSON.parse(tc.args || '{}') };
          } catch { /* malformed args JSON */ }
        }
      }

    } catch (err: any) {
      this.pendingAssistantMessage = null;
      yield { type: 'error', content: `${this.id} error: ${err.message}` };
    }
  }
}
