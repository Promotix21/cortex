import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AgentRuntime } from '../src/agent/agent-runtime.js';
import { AIOrchestrator } from '../src/orchestrator/index.js';
import { ProviderAdapter, AgentEvent } from '../src/orchestrator/adapters/base.js';

// Mock dependencies
vi.mock('../src/db/index.js', () => ({
  getDb: () => ({
    prepare: vi.fn().mockReturnValue({
      get: vi.fn().mockReturnValue({ path: '/tmp/test' }),
      all: vi.fn().mockReturnValue([])
    })
  }),
  initDb: vi.fn()
}));

vi.mock('../src/orchestrator/index.js', () => ({
  AIOrchestrator: {
    getInstance: vi.fn()
  }
}));

vi.mock('../src/intelligence/context-injector.js', () => ({
  assembleContext: vi.fn().mockReturnValue({ content: 'test context' })
}));

vi.mock('../src/chat/chat-service.js', () => ({
  getProjectBrain: vi.fn().mockReturnValue({ summary: 'test brain' })
}));

vi.mock('../src/intelligence/file-indexer.js', () => ({
  getProjectStructureSummary: vi.fn().mockReturnValue('test structure')
}));

vi.mock('../src/intelligence/search-engine.js', () => ({
  searchCodebase: vi.fn().mockResolvedValue([]),
  formatSearchResults: vi.fn().mockReturnValue('test search results')
}));

// Mock ToolRuntime as a class
vi.mock('../src/agent/tool-runtime.js', () => {
  class ToolRuntime {
    executeTool = vi.fn().mockResolvedValue({ result: 'tool result' });
  }
  return { ToolRuntime };
});

describe('AgentRuntime', () => {
  let mockOrchestrator: any;
  let mockAdapter: ProviderAdapter;

  beforeEach(() => {
    vi.clearAllMocks();
    
    mockAdapter = {
      id: 'test-adapter',
      capabilities: {
        supportsReasoning: true,
        supportsFunctionCalling: true,
        supportsStreaming: true,
        supportsImages: false,
        maxContextTokens: 1000
      },
      streamCompletion: vi.fn()
    } as any;

    mockOrchestrator = {
      getActiveProvider: vi.fn().mockReturnValue({ provider: 'test-provider' }),
      getAdapter: vi.fn().mockReturnValue(mockAdapter)
    };

    (AIOrchestrator.getInstance as any).mockReturnValue(mockOrchestrator);
  });

  it('should stream chunks and finish the loop', async () => {
    // Mock the adapter to yield a few chunks and then stop
    (mockAdapter.streamCompletion as any).mockImplementation(async function* () {
      yield { type: 'chunk', content: 'Hello' };
      yield { type: 'chunk', content: ' world' };
    });

    const runtime = new AgentRuntime({
      projectId: 'test-proj',
      sessionId: 'test-sess'
    });

    const events: AgentEvent[] = [];
    for await (const event of runtime.processMessage('hi')) {
      events.push(event);
    }

    expect(events).toContainEqual({ type: 'chunk', content: 'Hello' });
    expect(events).toContainEqual({ type: 'chunk', content: ' world' });
    expect(events.find(e => e.type === 'done')).toBeDefined();
  });

  it('should handle tool calls and continue the loop', async () => {
    let callCount = 0;

    // Mock the adapter to call a tool on first iteration, then respond on second
    (mockAdapter.streamCompletion as any).mockImplementation(async function* () {
      if (callCount === 0) {
        callCount++;
        yield { type: 'tool_use', id: 'call-1', name: 'cortex', args: { action: 'get_context' } };
      } else {
        yield { type: 'chunk', content: 'Task finished' };
      }
    });

    const runtime = new AgentRuntime({
      projectId: 'test-proj',
      sessionId: 'test-sess',
      maxIterations: 2
    });

    const events: AgentEvent[] = [];
    for await (const event of runtime.processMessage('use tool')) {
      events.push(event);
    }

    expect(events).toContainEqual({ type: 'tool_use', id: 'call-1', name: 'cortex', args: { action: 'get_context' } });
    expect(events).toContainEqual({ type: 'tool_result', toolId: 'call-1', result: 'tool result' });
    expect(events).toContainEqual({ type: 'chunk', content: 'Task finished' });
  });
});
