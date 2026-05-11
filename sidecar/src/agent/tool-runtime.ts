import { handleToolCall } from '../mcp/mcp-server.js';
import { AgentEvent } from '../orchestrator/adapters/base.js';

export interface ToolResult {
  toolId: string;
  name: string;
  result?: any;
  error?: string;
}

/**
 * Tool Runtime Layer
 * 
 * Manages the execution of MCP and internal tools for the autonomous agent.
 * Handles validation, sandboxing, and result normalization.
 */
export class ToolRuntime {
  /**
   * Execute a single tool call and return a structured result.
   */
  async executeTool(toolId: string, name: string, args: any): Promise<ToolResult> {
    try {
      // For now, we route everything to the existing handleToolCall
      // which serves as our central tool gateway.
      const result = await handleToolCall(name, args);
      
      return {
        toolId,
        name,
        result
      };
    } catch (err: any) {
      return {
        toolId,
        name,
        error: err.message
      };
    }
  }

  /**
   * Normalize an event into an AgentEvent if it's a tool-related action.
   */
  async *processToolCall(id: string, name: string, args: any): AsyncGenerator<AgentEvent> {
    yield { type: 'tool_use', id, name, args };
    
    const outcome = await this.executeTool(id, name, args);
    
    if (outcome.error) {
      yield { type: 'tool_result', toolId: id, result: null, error: outcome.error };
    } else {
      yield { type: 'tool_result', toolId: id, result: outcome.result };
    }
  }
}
