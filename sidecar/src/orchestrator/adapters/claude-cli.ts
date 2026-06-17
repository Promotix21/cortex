import { spawn } from 'child_process';
import { findClaudeBinary } from '../../utils/binaries.js';
import { getActiveAccountDir } from '../../sessions/claude-accounts.js';
import { ProviderAdapter, ProviderCapabilities, AgentContext, AgentEvent } from './base.js';

export class ClaudeCliAdapter implements ProviderAdapter {
  readonly id = 'claude-cli';
  readonly capabilities: ProviderCapabilities = {
    supportsReasoning: true,
    supportsFunctionCalling: true,
    supportsStreaming: true,
    supportsImages: true,
    maxContextTokens: 200000,
  };

  async *streamCompletion(
    prompt: string,
    context: AgentContext,
    tools: any[],
    toolResults: any[]
  ): AsyncGenerator<AgentEvent> {
    const historyLines = context.history.map(t => `${t.role === 'user' ? 'User' : 'Assistant'}: ${t.content}`).join('\n');
    const fullPrompt = historyLines 
      ? `${context.systemPrompt}\n\n## History:\n${historyLines}\n\nUser: ${prompt}` 
      : `${context.systemPrompt}\n\nUser: ${prompt}`;

    try {
      const claudePath = findClaudeBinary() || 'claude';
      const claude = spawn(claudePath, ['-p', fullPrompt], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          HOME: process.platform === 'win32' ? process.env.USERPROFILE : process.env.HOME,
          CLAUDE_CONFIG_DIR: getActiveAccountDir(),
        },
      });

      let fullResponse = '';
      for await (const chunk of claude.stdout) {
        const text = chunk.toString();
        fullResponse += text;
        yield { type: 'chunk', content: text };
      }
      
      yield { type: 'done', content: fullResponse.trim() };
    } catch (err: any) {
      yield { type: 'error', content: `Claude CLI error: ${err.message}` };
    }
  }
}
