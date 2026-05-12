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
      // Bedrock Converse API requires { toolSpec: { name, description, inputSchema: { json: {...} } } }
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
      const messages: any[] = [...history, { role: 'user', content: [{ text: prompt }] }];
      
      if (toolResults && toolResults.length > 0) {
        const lastMsg = messages[messages.length - 1];
        lastMsg.content = [...lastMsg.content, ...toolResults.map(tr => ({
          toolResult: { 
            toolUseId: tr.callId, 
            content: [{ text: JSON.stringify(tr.result || tr.error) }] 
          }
        }))];
      }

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
              yield { 
                type: 'tool_use', 
                id: currentTool.id, 
                name: currentTool.name, 
                args: JSON.parse(currentTool.inputJson || '{}') 
              };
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
    } catch (e: any) {
      yield { type: 'error', content: `Bedrock error: ${e.message}` };
    }
  }
}
