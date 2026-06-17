import { AIOrchestrator, ConversationTurn } from '../orchestrator/index.js';
import { AgentEvent, AgentContext } from '../orchestrator/adapters/base.js';
import { ToolRuntime } from './tool-runtime.js';
import { TOOLS_LIST } from '../mcp/mcp-server.js';
import { v4 as uuid } from 'uuid';

export interface RuntimeOptions {
  projectId: string;
  sessionId: string;
  maxIterations?: number;
  launchBrief?: string;
}

/**
 * Agent Runtime
 * 
 * The core autonomous engine that manages the Plan -> Execute -> Reflect loop.
 * Orchestrates interaction between Provider Adapters and Tool Runtime.
 */
export class AgentRuntime {
  private orchestrator = AIOrchestrator.getInstance();
  private toolRuntime = new ToolRuntime();
  private history: ConversationTurn[] = [];

  constructor(private options: RuntimeOptions) {}

  /**
   * Process a user message through the autonomous loop.
   */
  async *processMessage(input: string): AsyncGenerator<AgentEvent> {
    const { projectId, sessionId, maxIterations = 5 } = this.options;

    // Build System Prompt. No brain/memory/codebase-map injection — tool-capable
    // providers investigate via the Cortex MCP gateway on demand; others answer plainly.
    const orchestratorForPrompt = AIOrchestrator.getInstance();
    const { provider: activeProvider } = orchestratorForPrompt.getActiveProvider();
    const activeAdapter = orchestratorForPrompt.getAdapter(activeProvider) || orchestratorForPrompt.getAdapter('claude-cli')!;
    const systemPrompt = this.buildSystemPrompt(activeAdapter?.capabilities.supportsFunctionCalling ?? false, this.options.launchBrief);

    const context: AgentContext = {
      projectId,
      sessionId,
      history: this.history,
      systemPrompt
    };

    // 3. Select Provider Adapter
    const orchestrator = AIOrchestrator.getInstance();
    const { provider } = orchestrator.getActiveProvider();
    const adapter = orchestrator.getAdapter(provider) || orchestrator.getAdapter('claude-cli')!;
    const supportsTools = adapter.capabilities.supportsFunctionCalling;
    const tools = supportsTools ? TOOLS_LIST : [];

    let currentPrompt = input;
    let iteration = 0;
    // toolResults holds ONLY the results from the previous iteration — cleared each cycle
    // so we never re-send stale results on iteration 3+
    let prevToolResults: any[] = [];
    let assistantResponse = '';

    while (iteration < maxIterations) {
      iteration++;
      let toolCallsFound = false;
      const iterationResults: any[] = [];

      if (iteration > 1) {
        yield { type: 'reasoning', content: `\n[Iteration ${iteration}/${maxIterations}] Processing results...` };
      }

      for await (const event of adapter.streamCompletion(currentPrompt, context, tools, prevToolResults)) {
        if (event.type === 'chunk') {
          assistantResponse += event.content;
          yield event;
        } else if (event.type === 'tool_use') {
          toolCallsFound = true;
          yield event;
          const result = await this.toolRuntime.executeTool(event.id, event.name, event.args);
          iterationResults.push({ callId: event.id, name: event.name, result: result.result, error: result.error });
          yield { type: 'tool_result', toolId: event.id, result: result.result, error: result.error };
        } else {
          yield event;
        }
      }

      if (!toolCallsFound) break;
      prevToolResults = iterationResults;
      currentPrompt = 'Results received. Proceed with the task.';
    }

    // 4. Update History
    this.history.push({ role: 'user', content: input });
    if (assistantResponse) {
      this.history.push({ role: 'assistant', content: assistantResponse });
    }

    yield { type: 'done', content: assistantResponse };
  }

  private buildSystemPrompt(supportsTools: boolean, launchBrief?: string): string {
    const parts = [
      'You are Cortex, an autonomous AI Software Engineer.',
      ...(supportsTools
        ? ['You have access to Cortex workspace tools via the "cortex" gateway tool.', 'Use these tools to investigate the codebase, run tests, and manage the project.']
        : ['Analyse the codebase directly and answer clearly. You cannot call external tools in this session.']),
    ];

    if (launchBrief?.trim()) {
      parts.push('', launchBrief.trim());
    }

    return parts.join('\n');
  }
}
