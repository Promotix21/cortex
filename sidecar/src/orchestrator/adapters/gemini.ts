import { GoogleGenerativeAI } from '@google/generative-ai';
import { ProviderAdapter, ProviderCapabilities, AgentContext, AgentEvent } from './base.js';
import { v4 as uuid } from 'uuid';

export class GeminiAdapter implements ProviderAdapter {
  readonly id = 'gemini-native';
  readonly capabilities: ProviderCapabilities = {
    supportsReasoning: true,
    supportsFunctionCalling: true,
    supportsStreaming: true,
    supportsImages: true,
    maxContextTokens: 1000000,
  };

  constructor(
    private client: GoogleGenerativeAI,
    private modelId: string
  ) {}

  async *streamCompletion(
    prompt: string,
    context: AgentContext,
    tools: any[],
    toolResults: any[]
  ): AsyncGenerator<AgentEvent> {
    try {
      const model = this.client.getGenerativeModel({
        model: this.modelId,
        systemInstruction: context.systemPrompt,
        tools: [{
          functionDeclarations: tools.map(t => ({
            name: t.name,
            description: t.description,
            parameters: t.inputSchema,
          }))
        }]
      });

      const history = context.history.map(t => ({
        role: t.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: t.content }]
      }));

      const chat = model.startChat({ history });

      // If there are tool results from a previous iteration, inject them as function responses
      // before sending the new prompt so the model has full context
      let result;
      if (toolResults && toolResults.length > 0) {
        const functionResponses = toolResults.map(tr => ({
          functionResponse: {
            name: tr.name,
            response: { output: tr.result ?? tr.error ?? '' }
          }
        }));
        await chat.sendMessage(functionResponses);
      }
      result = await chat.sendMessageStream(prompt);

      for await (const chunk of result.stream) {
        const text = chunk.text();
        if (text) {
          yield { type: 'chunk', content: text };
        }

        const calls = chunk.functionCalls();
        if (calls && calls.length > 0) {
          for (const c of calls) {
            yield { type: 'tool_use', id: uuid(), name: c.name, args: c.args };
          }
        }
      }

      const response = await result.response;
      if (response.usageMetadata) {
        yield {
          type: 'usage',
          inputTokens: response.usageMetadata.promptTokenCount || 0,
          outputTokens: response.usageMetadata.candidatesTokenCount || 0
        };
      }
    } catch (err: any) {
      yield { type: 'error', content: `Gemini error: ${err.message}` };
    }
  }
}
