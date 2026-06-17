import { BedrockRuntimeClient, ConverseStreamCommand } from '@aws-sdk/client-bedrock-runtime';
import { ProviderAdapter, ProviderCapabilities, AgentContext, AgentEvent } from './base.js';
import { v4 as uuid } from 'uuid';

export class BedrockAdapter implements ProviderAdapter {
  readonly id = 'bedrock';
  readonly capabilities: ProviderCapabilities = {
    supportsReasoning: true,
    supportsFunctionCalling: true,
    supportsStreaming: true,
    supportsImages: true,
    maxContextTokens: 200000,
  };

  // Bedrock requires: user → assistant(toolUse) → user(toolResult).
  // We store the assistant's toolUse blocks from the previous iteration so we can
  // re-inject them on the next call before the toolResult user message.
  private pendingAssistantContent: any[] | null = null;

  constructor(
    private client: BedrockRuntimeClient,
    private modelId: string
  ) {}

  async *streamCompletion(
    prompt: string,
    context: AgentContext,
    tools: any[],
    toolResults: any[]
  ): AsyncGenerator<AgentEvent> {
    try {
      const history = context.history.map(t => ({ role: t.role, content: [{ text: t.content }] }));
      const toolConfig = {
        tools: tools.map((t: any) => ({
          toolSpec: {
            name: t.name,
            description: t.description,
            inputSchema: { json: t.inputSchema },
          }
        })),
        toolChoice: { auto: {} }
      };

      const messages: any[] = [...history];

      if (toolResults?.length > 0 && this.pendingAssistantContent) {
        // Re-inject the assistant's toolUse message, then the user's toolResult message.
        // This satisfies Bedrock's required: user → assistant(toolUse) → user(toolResult).
        messages.push({ role: 'assistant', content: this.pendingAssistantContent });
        messages.push({
          role: 'user',
          content: toolResults.map(tr => ({
            toolResult: {
              toolUseId: tr.callId,
              content: [{ text: JSON.stringify(tr.result ?? tr.error ?? 'error') }],
              status: tr.error ? 'error' : 'success',
            }
          }))
        });
      } else {
        messages.push({ role: 'user', content: [{ text: prompt }] });
      }

      this.pendingAssistantContent = null;
      const collectedToolUseBlocks: any[] = [];

      const command = new ConverseStreamCommand({
        modelId: this.modelId,
        messages,
        system: [{ text: context.systemPrompt }],
        toolConfig,
        inferenceConfig: { maxTokens: 4096, temperature: 0.5 },
      });

      const response = await this.client.send(command);

      if (response.stream) {
        let currentTool: { id: string; name: string; inputJson: string } | null = null;
        for await (const chunk of response.stream) {
          if (chunk.contentBlockDelta?.delta?.text) {
            yield { type: 'chunk', content: chunk.contentBlockDelta.delta.text };
          }
          if (chunk.contentBlockStart?.start?.toolUse) {
            const tu = chunk.contentBlockStart.start.toolUse;
            currentTool = { id: tu.toolUseId!, name: tu.name!, inputJson: '' };
          }
          if (chunk.contentBlockDelta?.delta?.toolUse?.input) {
            if (currentTool) currentTool.inputJson += chunk.contentBlockDelta.delta.toolUse.input;
          }
          if (chunk.contentBlockStop != null && currentTool) {
            try {
              const parsedInput = JSON.parse(currentTool.inputJson || '{}');
              collectedToolUseBlocks.push({
                toolUse: { toolUseId: currentTool.id, name: currentTool.name, input: parsedInput }
              });
              yield { type: 'tool_use', id: currentTool.id, name: currentTool.name, args: parsedInput };
            } catch { /* malformed tool input JSON */ }
            currentTool = null;
          }
          if (chunk.metadata?.usage) {
            yield {
              type: 'usage',
              inputTokens: chunk.metadata.usage.inputTokens || 0,
              outputTokens: chunk.metadata.usage.outputTokens || 0
            };
          }
        }
      }

      if (collectedToolUseBlocks.length > 0) {
        this.pendingAssistantContent = collectedToolUseBlocks;
      }
    } catch (e: any) {
      this.pendingAssistantContent = null;
      yield { type: 'error', content: `Bedrock error: ${e.message}` };
    }
  }
}
