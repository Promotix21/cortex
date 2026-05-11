import { AIOrchestrator, ConversationTurn } from '../orchestrator/index.js';
import { AgentEvent, ProviderAdapter, AgentContext } from '../orchestrator/adapters/base.js';
import { ToolRuntime } from './tool-runtime.js';
import { TOOLS_LIST } from '../mcp/mcp-server.js';
import { assembleContext } from '../intelligence/context-injector.js';
import { getProjectBrain } from '../chat/chat-service.js';
import { getProjectStructureSummary } from '../intelligence/file-indexer.js';
import { searchCodebase, formatSearchResults } from '../intelligence/search-engine.js';
import { getDb } from '../db/index.js';
import { shadowBus } from '../orchestrator/event-bus.js';
import { v4 as uuid } from 'uuid';

export interface RuntimeOptions {
  projectId: string;
  sessionId: string;
  maxIterations?: number;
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
    const structureSummary = getProjectStructureSummary(projectId);
    const db = getDb();
    const project = db.prepare('SELECT path FROM projects WHERE id = ?').get(projectId) as any;
    const searchResults = await searchCodebase(projectId, project?.path || '', input);
    const semanticCodeContext = formatSearchResults(searchResults);
    const brain = getProjectBrain(projectId);
    
    // 2. Build System Prompt (matches the one in AIOrchestrator for consistency)
    const systemPrompt = this.buildSystemPrompt(brain, structureSummary, semanticCodeContext, palaceContext);
    
    const context: AgentContext = {
      projectId,
      sessionId,
      history: this.history,
      systemPrompt
    };

    // 3. Select Provider Adapter
    const orchestrator = AIOrchestrator.getInstance();
    // For now we use the active provider from orchestrator. 
    // In future, the runtime could select the best model for the task.
    const { provider } = orchestrator.getActiveProvider();
    const adapter = orchestrator.getAdapter(provider) || orchestrator.getAdapter('claude-cli')!;

    let currentPrompt = input;
    let iteration = 0;
    let toolResults: any[] = [];
    let assistantResponse = '';

    while (iteration < maxIterations) {
      iteration++;
      let toolCallsFound = false;

      // Emit iteration start (could be a new event type)
      if (iteration > 1) {
        yield { type: 'reasoning', content: `\n[Iteration ${iteration}/${maxIterations}] Processing results...` };
      }

      for await (const event of adapter.streamCompletion(currentPrompt, context, TOOLS_LIST, toolResults)) {
        if (event.type === 'chunk') {
          assistantResponse += event.content;
          yield event;
        } else if (event.type === 'tool_use') {
          toolCallsFound = true;
          yield event;
          
          // Execute tool via runtime
          const result = await this.toolRuntime.executeTool(event.id, event.name, event.args);
          toolResults.push({ callId: event.id, name: event.name, result: result.result, error: result.error });
          
          yield { 
            type: 'tool_result', 
            toolId: event.id, 
            result: result.result, 
            error: result.error 
          };
        } else {
          yield event;
        }
      }

      if (!toolCallsFound) break;
      
      // Update context for next iteration
      currentPrompt = 'Results received. Proceed with the task.';
    }

    // 4. Update History
    this.history.push({ role: 'user', content: input });
    if (assistantResponse) {
      this.history.push({ role: 'assistant', content: assistantResponse });
    }

    yield { type: 'done', content: assistantResponse };
  }

  private buildSystemPrompt(brain: any, structure: string, code: string, memory: string): string {
    const parts = [
      'You are Cortex, an autonomous AI Software Engineer.',
      'You have full access to Cortex workspace tools via the "cortex" gateway tool.',
      'Use these tools to investigate the codebase, run tests, and manage the project.',
      '',
      '## CODEBASE MAP', structure || 'Unknown.',
      '',
      '## RELEVANT SNIPPETS', code || 'None.',
      '',
      '## TEMPORAL MEMORY', memory || 'None.',
    ];
    if (brain?.conventions) parts.push('', '## CONVENTIONS', brain.conventions);
    return parts.join('\n');
  }
}
