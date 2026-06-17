import { spawn } from 'child_process';
import os from 'os';
import { findAntigravityBinary } from '../../utils/binaries.js';
import { ProviderAdapter, ProviderCapabilities, AgentContext, AgentEvent } from './base.js';

const HOME = process.env.HOME || os.homedir();

export class AntigravityCliAdapter implements ProviderAdapter {
  readonly id = 'antigravity-cli';
  readonly capabilities: ProviderCapabilities = {
    supportsReasoning: true,
    supportsFunctionCalling: false,
    supportsStreaming: true,
    supportsImages: false,
    maxContextTokens: 2000000,
  };

  async *streamCompletion(
    prompt: string,
    context: AgentContext,
    _tools: any[],
    _toolResults: any[]
  ): AsyncGenerator<AgentEvent> {
    const historyLines = context.history
      .map(t => `${t.role === 'user' ? 'User' : 'Assistant'}: ${t.content}`)
      .join('\n');
    const fullPrompt = historyLines
      ? `${context.systemPrompt}\n\n## History:\n${historyLines}\n\nUser: ${prompt}`
      : `${context.systemPrompt}\n\nUser: ${prompt}`;

    const agyPath = findAntigravityBinary();
    if (!agyPath) {
      yield { type: 'error', content: 'Antigravity CLI (agy) not found. Install via: curl -fsSL https://antigravity.google/cli/install.sh | bash' };
      return;
    }

    try {
      // agy non-interactive mode: agy -p "PROMPT" — mirrors claude -p behaviour
      const agy = spawn(agyPath, ['-p', fullPrompt], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, HOME },
      });

      let fullResponse = '';
      for await (const chunk of agy.stdout) {
        const text = chunk.toString();
        fullResponse += text;
        yield { type: 'chunk', content: text };
      }

      yield { type: 'done', content: fullResponse.trim() };
    } catch (err: any) {
      yield { type: 'error', content: `Antigravity CLI error: ${err.message}` };
    }
  }
}
