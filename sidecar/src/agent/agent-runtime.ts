import { AIOrchestrator, ConversationTurn } from '../orchestrator/index.js';
import { AgentEvent, AgentContext } from '../orchestrator/adapters/base.js';
import { ToolRuntime } from './tool-runtime.js';
import { TOOLS_LIST } from '../mcp/mcp-server.js';
import { assembleContext } from '../intelligence/context-injector.js';
import { getProjectBrain } from '../chat/chat-service.js';
import { getProjectStructureSummary } from '../intelligence/file-indexer.js';
import { searchCodebase, formatSearchResults } from '../intelligence/search-engine.js';
import { getDb } from '../db/index.js';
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
    const runId = uuid();
    
    // 1. Context Assembly
    const { content: palaceContext } = assembleContext(projectId);
    const db = getDb();
    const project = db.prepare('SELECT path FROM projects WHERE id = ?').get(projectId) as any;
    const brain = getProjectBrain(projectId);

    // For tool-capable providers (Mistral, Bedrock) skip pre-injecting file tree and
    // semantic search — the model fetches what it needs via Cortex MCP tools on demand.
    // For non-tool providers (Kimi) inject upfront since they can't request context.
    const orchestratorForCaps = AIOrchestrator.getInstance();
    const { provider: capProvider } = orchestratorForCaps.getActiveProvider();
    const capAdapter = orchestratorForCaps.getAdapter(capProvider) || orchestratorForCaps.getAdapter('claude-cli')!;
    const hasTools = capAdapter?.capabilities.supportsFunctionCalling ?? false;

    let structureSummary = '';
    let semanticCodeContext = '';
    if (!hasTools) {
      structureSummary = getProjectStructureSummary(projectId);
      const searchResults = await searchCodebase(projectId, project?.path || '', input);
      semanticCodeContext = formatSearchResults(searchResults);
    }
    
    // 2. Build System Prompt
    const orchestratorForPrompt = AIOrchestrator.getInstance();
    const { provider: activeProvider } = orchestratorForPrompt.getActiveProvider();
    const activeAdapter = orchestratorForPrompt.getAdapter(activeProvider) || orchestratorForPrompt.getAdapter('claude-cli')!;
    const systemPrompt = this.buildSystemPrompt(brain, structureSummary, semanticCodeContext, palaceContext, activeAdapter?.capabilities.supportsFunctionCalling ?? false, this.options.launchBrief);
    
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

  private buildSystemPrompt(brain: any, structure: string, code: string, memory: string, supportsTools: boolean, launchBrief?: string): string {
    const parts = [
      'You are Cortex, an autonomous AI Software Engineer.',
      ...(supportsTools
        ? ['You have full access to Cortex workspace tools via the "cortex" gateway tool.', 'Use these tools to investigate the codebase, run tests, and manage the project.']
        : ['Analyse the codebase context below and answer clearly. You cannot call external tools in this session.']),
    ];

    if (launchBrief?.trim()) {
      parts.push('', launchBrief.trim());
    }

    if (!supportsTools) {
      parts.push('', '## CODEBASE MAP', structure || 'Unknown.');
      parts.push('', '## RELEVANT SNIPPETS', code || 'None.');
    }

    parts.push('', '## TEMPORAL MEMORY', memory || 'None.');
    if (brain?.conventions) parts.push('', '## CONVENTIONS', brain.conventions);
    return parts.join('\n');
  }
}
