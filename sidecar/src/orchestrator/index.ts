import { assembleContext } from '../intelligence/context-injector.js';
import { getProjectBrain } from '../chat/chat-service.js';
import { getDb } from '../db/index.js';
import { Anthropic } from '@anthropic-ai/sdk';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { BedrockRuntimeClient, ConverseStreamCommand } from '@aws-sdk/client-bedrock-runtime';
import { spawn } from 'child_process';
import { v4 as uuid } from 'uuid';
import { canSpawnSession } from '../intelligence/budget-guard.js';
import { findClaudeBinary } from '../utils/binaries.js';
import { shadowBus } from './event-bus.js';
import { analyzePrompt, buildReflection } from './plan.js';
import { computeImpactForFiles } from '../intelligence/impact-graph.js';
import { searchCodebase, formatSearchResults } from '../intelligence/search-engine.js';
import { getProjectStructureSummary } from '../intelligence/file-indexer.js';
import { getMasterpieceContext } from '../intelligence/masterpiece-context.js';
import { TOOLS_LIST, handleToolCall } from '../mcp/mcp-server.js';

export const BEDROCK_SONNET = 'us.anthropic.claude-sonnet-4-6';
export const BEDROCK_OPUS = 'us.anthropic.claude-opus-4-7';
export const DEVSTRAL_MODEL = 'mistral.devstral-2-123b';
export const KIMI_MODEL = 'moonshotai/kimi-k2-instruct';
export const GEMINI_MODEL = 'gemini-1.5-pro-latest';

export type ActiveProvider = 'claude-cli' | 'bedrock' | 'devstral' | 'kimi' | 'gemini-native';

export interface ConversationTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface InteractionOptions {
  projectId: string;
  sessionId?: string;
  stream?: boolean;
  model?: string;
  useCLI?: boolean;
  history?: ConversationTurn[];
  fileContext?: string;
  toolResults?: any[];
}

/**
 * AI Orchestrator
 *
 * The central coordination layer for all AI interactions.
 * Now supports multi-provider orchestration and autonomous tool loops.
 */
export class AIOrchestrator {
  private static instance: AIOrchestrator;
  private anthropic: Anthropic | null = null;
  private gemini: GoogleGenerativeAI | null = null;
  private openrouterApiKey: string | null = null;
  private geminiApiKey: string | null = null;
  private nvidiaApiKey: string | null = null;
  private bedrockClient: BedrockRuntimeClient | null = null;
  private activeProvider: ActiveProvider = 'claude-cli';
  private bedrockModel: string = BEDROCK_SONNET;

  private constructor() {
    this.initProviders();
  }

  static getInstance(): AIOrchestrator {
    if (!AIOrchestrator.instance) {
      AIOrchestrator.instance = new AIOrchestrator();
    }
    return AIOrchestrator.instance;
  }

  private initProviders() {
    let db: ReturnType<typeof getDb>;
    try { db = getDb(); } catch { return; }
    const settings = db.prepare(
      "SELECT key, value FROM settings WHERE key IN ('claude_api_key', 'openrouter_api_key', 'gemini_api_key', 'nvidia_api_key', 'active_provider', 'bedrock_model', 'aws_access_key_id', 'aws_secret_access_key', 'aws_region')"
    ).all() as any[];

    let awsAccessKey: string | undefined;
    let awsSecretKey: string | undefined;
    let awsRegion: string | undefined;

    for (const s of settings) {
      if (s.key === 'claude_api_key' && s.value) {
        this.anthropic = new Anthropic({ apiKey: s.value });
      }
      if (s.key === 'openrouter_api_key' && s.value) {
        this.openrouterApiKey = s.value;
      }
      if (s.key === 'gemini_api_key' && s.value) {
        this.geminiApiKey = s.value;
        this.gemini = new GoogleGenerativeAI(s.value);
      }
      if (s.key === 'nvidia_api_key' && s.value) {
        this.nvidiaApiKey = s.value;
      }
      if (s.key === 'active_provider' && s.value) {
        this.activeProvider = s.value as ActiveProvider;
      }
      if (s.key === 'bedrock_model' && s.value) {
        // Only accept known Bedrock model IDs — prevents Kimi model leaking into bedrock config
        if (s.value === BEDROCK_SONNET || s.value === BEDROCK_OPUS || s.value === DEVSTRAL_MODEL) {
          this.bedrockModel = s.value;
        }
      }
      if (s.key === 'aws_access_key_id' && s.value) {
        awsAccessKey = s.value;
      }
      if (s.key === 'aws_secret_access_key' && s.value) {
        awsSecretKey = s.value;
      }
      if (s.key === 'aws_region' && s.value) {
        awsRegion = s.value;
      }
    }

    const region = awsRegion || process.env.AWS_REGION || 'us-west-2';
    const config: any = { region };
    if (awsAccessKey && awsSecretKey) {
      config.credentials = { accessKeyId: awsAccessKey, secretAccessKey: awsSecretKey };
    }
    this.bedrockClient = new BedrockRuntimeClient(config);
  }

  setActiveProvider(provider: ActiveProvider, model?: string) {
    this.activeProvider = provider;
    // Only update bedrockModel for actual Bedrock providers — prevents Kimi model polluting Bedrock config
    const isBedrockProvider = provider === 'bedrock' || provider === 'devstral';
    if (model && isBedrockProvider) this.bedrockModel = model;
    try {
      const db = getDb();
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('active_provider', ?)").run(provider);
      if (model && isBedrockProvider) {
        db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('bedrock_model', ?)").run(model);
      }
    } catch { /* non-fatal */ }
    // Refresh all keys so newly-saved API keys are picked up immediately
    this.initProviders();
  }

  getActiveProvider() {
    return { provider: this.activeProvider, model: this.bedrockModel };
  }

  /**
   * Process a user prompt through the orchestrated pipeline.
   * Includes Plan → Search → Tool Loop → Reflect.
   */
  async *processInteraction(prompt: string, options: InteractionOptions) {
    if (!this.anthropic && !this.openrouterApiKey && !this.geminiApiKey && !this.nvidiaApiKey) {
      this.initProviders();
    }

    const db = getDb();
    const runId = uuid();
    const baseEvent = { runId, projectId: options.projectId, sessionId: options.sessionId };
    shadowBus.emitEvent({ ...baseEvent, type: 'run:start', payload: { prompt: prompt.slice(0, 200) } });

    // 1. Plan phase
    const plan = analyzePrompt(prompt, runId);
    shadowBus.emitEvent({ ...baseEvent, type: 'plan', payload: plan });

    if (plan.writeIntent && plan.mentionedFiles.length > 0) {
      try {
        const impact = computeImpactForFiles(options.projectId, plan.mentionedFiles);
        shadowBus.emitEvent({ ...baseEvent, type: 'impact', payload: impact });
      } catch (err: any) {
        console.warn('[orchestrator] impact graph failed:', err.message);
      }
    }

    // 2. Context Builder (Semantic Retrieval)
    const { content: palaceContext } = assembleContext(options.projectId);
    const structureSummary = getProjectStructureSummary(options.projectId);
    const project = db.prepare('SELECT path FROM projects WHERE id = ?').get(options.projectId) as any;
    const searchResults = await searchCodebase(options.projectId, project?.path || '', prompt);
    const semanticCodeContext = formatSearchResults(searchResults);
    
    shadowBus.emitEvent({ ...baseEvent, type: 'tool', payload: { name: 'semantic-search', status: 'ok', matches: searchResults.length } });

    // 3. Policy Check
    const policyResult = this.checkPolicy(prompt, options.projectId);
    if (policyResult.status === 'restrict') {
      shadowBus.emitEvent({ ...baseEvent, type: 'run:end', payload: { outcome: 'aborted' } });
      yield { type: 'error', content: `Action restricted: ${policyResult.reason}` };
      return;
    }

    // 4. Budget + Route selection
    const budget = canSpawnSession();
    const isClaudeLimited = !budget.allowed;
    const route = this.pickRoute(isClaudeLimited, !!options.useCLI);
    shadowBus.emitEvent({ ...baseEvent, type: 'tool', payload: { name: 'route', status: 'ok', route } });

    // 5. System Prompt
    const brain = getProjectBrain(options.projectId);
    const systemPrompt = this.buildAgenticPrompt(brain, structureSummary, semanticCodeContext, palaceContext);

    // kimi has no working tool calls so file context must travel in the user message
    const fileInSystemPrompt = route === 'bedrock' || route === 'anthropic';
    const userPrompt = !fileInSystemPrompt && options.fileContext ? `${options.fileContext}\n\n---\n${prompt}` : prompt;

    // 6. Execute Autonomous Tool Loop
    let chunkCount = 0;
    let totalChars = 0;
    let outcome: 'success' | 'error' | 'aborted' = 'success';
    let errorMessage: string | undefined;

    try {
      const router = this.getRouter(route);
      let iteration = 0;
      const maxIterations = 5;
      let currentPrompt = userPrompt;
      let toolResults: any[] = [];

      while (iteration < maxIterations) {
        iteration++;
        let toolCallsFound = false;
        let assistantContent = '';

        for await (const event of router.call(this, currentPrompt, systemPrompt, { ...options, toolResults })) {
          if (event.type === 'chunk') {
            assistantContent += event.content;
            chunkCount++;
            totalChars += event.content.length;
            yield event;
          } else if (event.type === 'tool_use') {
            toolCallsFound = true;
            shadowBus.emitEvent({ ...baseEvent, type: 'tool', payload: { name: event.name, args: event.args } });
            try {
              const result = await handleToolCall(event.name, event.args as any);
              toolResults.push({ callId: event.id, name: event.name, result });
            } catch (err: any) {
              toolResults.push({ callId: event.id, name: event.name, error: err.message });
            }
          } else if (event.type === 'error') {
            outcome = 'error';
            errorMessage = event.content;
            yield event;
          } else {
            yield event;
          }
        }

        if (!toolCallsFound) break;
        currentPrompt = 'Results received. Proceed with the task.';
      }
    } catch (err: any) {
      outcome = 'error';
      errorMessage = err.message;
      yield { type: 'error', content: err.message };
    }

    const reflection = buildReflection(runId, outcome, chunkCount, totalChars, errorMessage);
    shadowBus.emitEvent({ ...baseEvent, type: 'reflect', payload: reflection });
    shadowBus.emitEvent({ ...baseEvent, type: 'run:end', payload: { outcome } });
  }

  private buildAgenticPrompt(brain: any, structure: string, code: string, memory: string): string {
    const db = getDb();
    const masterpieceSetting = db.prepare("SELECT value FROM settings WHERE key = 'masterpiece_mode'").get() as any;
    const parts = [
      'You are Cortex, an autonomous AI Software Engineer. You are at par with Cursor and better than GitHub Copilot.',
      'You have full access to Cortex workspace tools. Use them to investigate, test, and manage the project.',
      '',
      '## CODEBASE MAP', structure || 'Unknown.',
      '',
      '## RELEVANT SNIPPETS', code || 'None.',
      '',
      '## TEMPORAL MEMORY', memory || 'None.',
    ];
    if (brain?.conventions) parts.push('', '## CONVENTIONS', brain.conventions);
    if (masterpieceSetting?.value === 'true') parts.push('\n' + getMasterpieceContext());
    return parts.join('\n');
  }

  private pickRoute(isClaudeLimited: boolean, useCLI: boolean): string {
    if (this.activeProvider !== 'claude-cli') return this.activeProvider;
    if (isClaudeLimited) {
      if (this.bedrockClient) return 'bedrock';
      if (this.geminiApiKey) return 'gemini-native';
      if (this.openrouterApiKey) return 'openrouter';
      return 'claude-cli';
    }
    return (useCLI || !this.anthropic) ? 'claude-cli' : 'anthropic';
  }

  private getRouter(route: string) {
    switch (route) {
      case 'claude-cli': return this.routeToClaudeCLI;
      case 'anthropic': return this.routeToAnthropic;
      case 'bedrock': return this.routeToBedrock;
      case 'devstral': return this.routeToDevstral;
      case 'kimi': return this.routeToKimi;
      case 'gemini-native': return this.routeToGeminiNative;
      case 'openrouter': return this.routeToOpenRouter;
      default: return this.routeToClaudeCLI;
    }
  }

  private async *routeToBedrock(prompt: string, system: string, options: InteractionOptions) {
    const modelId = options.model === 'opus' ? BEDROCK_OPUS : this.bedrockModel;
    yield* this.routeToBedrockModel(modelId, 'bedrock', prompt, system, options);
  }

  private async *routeToDevstral(prompt: string, system: string, options: InteractionOptions) {
    yield* this.routeToBedrockModel(DEVSTRAL_MODEL, 'devstral', prompt, system, options);
  }

  private async *routeToKimi(prompt: string, system: string, options: InteractionOptions) {
    const apiKey = this.nvidiaApiKey || process.env.NVIDIA_API_KEY;
    if (!apiKey) { yield { type: 'error', content: 'NVIDIA_API_KEY missing. Please add it in Settings.' }; return; }
    const history = (options.history ?? []).map(t => ({ role: t.role, content: t.content }));
    // Kimi K2 Instruct doesn't support OpenAI function calling — send no tools, rely on system prompt context
    yield* this.routeToOpenAICompatible('https://integrate.api.nvidia.com/v1', apiKey, KIMI_MODEL, 'kimi', prompt, system, history, options.toolResults, false);
  }

  private async *routeToBedrockModel(modelId: string, providerType: string, prompt: string, system: string, options: InteractionOptions) {
    const start = Date.now();
    try {
      const history = (options.history ?? []).map(t => ({ role: t.role, content: [{ text: t.content }] }));
      const toolConfig = { tools: TOOLS_LIST, toolChoice: { auto: {} } };
      const messages: any[] = [...history, { role: 'user', content: [{ text: prompt }] }];
      
      // Inject previous tool results if any
      if (options.toolResults && options.toolResults.length > 0) {
        const lastMsg = messages[messages.length - 1];
        lastMsg.content = [...lastMsg.content, ...options.toolResults.map(tr => ({
          toolResult: { toolUseId: tr.callId, content: [{ text: JSON.stringify(tr.result || tr.error) }] }
        }))];
      }

      const command = new ConverseStreamCommand({
        modelId, messages, system: [{ text: system }],
        toolConfig,
        inferenceConfig: { maxTokens: 4096, temperature: 0.5 },
      });

      const response = await this.bedrockClient!.send(command);
      let inputTokens = 0, outputTokens = 0;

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
          // Tool input arrives as JSON fragments in contentBlockDelta, not in contentBlockStart
          if (chunk.contentBlockDelta?.delta?.toolUse?.input) {
            if (currentTool) currentTool.inputJson += chunk.contentBlockDelta.delta.toolUse.input;
          }
          if (chunk.contentBlockStop != null && currentTool) {
            try {
              yield { type: 'tool_use', id: currentTool.id, name: currentTool.name, args: JSON.parse(currentTool.inputJson || '{}') };
            } catch { /* malformed tool input JSON */ }
            currentTool = null;
          }
          if (chunk.metadata?.usage) { inputTokens = chunk.metadata.usage.inputTokens; outputTokens = chunk.metadata.usage.outputTokens; }
        }
      }
      this.logUsage(providerType, modelId, inputTokens, outputTokens, Date.now() - start);
    } catch (e: any) { yield { type: 'error', content: `Bedrock error: ${e.message}` }; }
  }

  private async *routeToClaudeCLI(prompt: string, system: string, options: InteractionOptions) {
    const historyLines = (options.history ?? []).map(t => `${t.role === 'user' ? 'User' : 'Assistant'}: ${t.content}`).join('\n');
    const fullPrompt = historyLines ? `${system}\n\n## History:\n${historyLines}\n\nUser: ${prompt}` : `${system}\n\nUser: ${prompt}`;
    try {
      const claudePath = findClaudeBinary() || 'claude';
      const claude = spawn(claudePath, ['-p', fullPrompt], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, HOME: process.platform === 'win32' ? process.env.USERPROFILE : process.env.HOME },
      });
      let fullResponse = '';
      for await (const chunk of claude.stdout) {
        const text = chunk.toString();
        fullResponse += text;
        yield { type: 'chunk', content: text };
      }
      yield { type: 'done', content: fullResponse.trim() };
    } catch (err: any) { yield { type: 'error', content: `Claude CLI error: ${err.message}` }; }
  }

  private async *routeToOpenAICompatible(baseUrl: string, apiKey: string, model: string, provider: string, prompt: string, system: string, history: any[], toolResults?: any[], enableTools = true) {
    const start = Date.now();
    try {
      const messages: any[] = [{ role: 'system', content: system }, ...history, { role: 'user', content: prompt }];
      // Inject tool results in proper OpenAI format (role: 'tool'), not as a system message
      if (toolResults && toolResults.length > 0) {
        for (const tr of toolResults) {
          messages.push({ role: 'tool', tool_call_id: tr.callId, content: JSON.stringify(tr.result ?? tr.error ?? '') });
        }
      }
      const toolsPayload = enableTools
        ? TOOLS_LIST.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } }))
        : undefined;
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
        body: JSON.stringify({
          model, messages, stream: true, max_tokens: 4096, temperature: 0.5,
          ...(toolsPayload ? { tools: toolsPayload } : {}),
        })
      });
      if (!response.ok) throw new Error(`API error: ${response.status}`);
      const reader = response.body?.getReader();
      const decoder = new TextDecoder();
      // Tool call args arrive as fragments across multiple SSE events — accumulate by index
      const toolCallAccum: Record<number, { id: string; name: string; args: string }> = {};
      while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value);
        for (const line of chunk.split('\n').filter(l => l.startsWith('data: '))) {
          const data = line.slice(6);
          if (data === '[DONE]') break;
          try {
            const delta = JSON.parse(data).choices[0]?.delta;
            if (delta?.content) yield { type: 'chunk', content: delta.content };
            if (delta?.tool_calls) {
              for (const tc of delta.tool_calls) {
                const idx: number = tc.index ?? 0;
                if (!toolCallAccum[idx]) toolCallAccum[idx] = { id: '', name: '', args: '' };
                if (tc.id) toolCallAccum[idx].id = tc.id;
                if (tc.function?.name) toolCallAccum[idx].name = tc.function.name;
                if (tc.function?.arguments) toolCallAccum[idx].args += tc.function.arguments;
              }
            }
          } catch {}
        }
      }
      // Yield fully-assembled tool calls after stream completes
      for (const tc of Object.values(toolCallAccum)) {
        try {
          yield { type: 'tool_use', id: tc.id, name: tc.name, args: JSON.parse(tc.args || '{}') };
        } catch { /* malformed args JSON */ }
      }
      this.logUsage(provider, model, 0, 0, Date.now() - start);
    } catch (err: any) { yield { type: 'error', content: `${provider} error: ${err.message}` }; }
  }

  private checkPolicy(prompt: string, projectId: string) {
    const db = getDb();
    const restricted = db.prepare("SELECT action_pattern, reason FROM execution_policies WHERE (project_id = ? OR project_id IS NULL) AND policy = 'restrict'").all(projectId) as any[];
    for (const rule of restricted) {
      if (prompt.toLowerCase().includes(rule.action_pattern.toLowerCase())) return { status: 'restrict', reason: rule.reason || 'Restricted pattern' };
    }
    return { status: 'allow' };
  }

  private logUsage(provider: string, model: string, input: number, output: number, latency: number) {
    try {
      const db = getDb();
      db.prepare('INSERT INTO provider_usage (id, provider_type, model_id, input_tokens, output_tokens, latency_ms) VALUES (?, ?, ?, ?, ?, ?)')
        .run(uuid(), provider, model, input, output, latency);
    } catch {}
  }

  private async *routeToAnthropic(p: string, s: string, o: InteractionOptions) { yield { type: 'error', content: 'Anthropic SDK routing not implemented.' }; }
  private async *routeToGeminiNative(prompt: string, system: string, options: InteractionOptions) {
    if (!this.gemini) { yield { type: 'error', content: 'Gemini API key missing. Please add it in Settings.' }; return; }
    const start = Date.now();

    try {
      const model = this.gemini.getGenerativeModel({
        model: options.model || GEMINI_MODEL,
        systemInstruction: system,
        tools: [{
          functionDeclarations: TOOLS_LIST.map(t => ({
            name: t.name,
            description: t.description,
            parameters: t.inputSchema as any,
          }))
        }]
      });

      const history = (options.history ?? []).map(t => ({
        role: t.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: t.content }]
      }));

      const chat = model.startChat({ history });
      const result = await chat.sendMessageStream(prompt);

      let fullResponse = '';
      for await (const chunk of result.stream) {
        const text = chunk.text();
        if (text) {
          fullResponse += text;
          yield { type: 'chunk', content: text };
        }

        const call = chunk.functionCalls();
        if (call && call.length > 0) {
          for (const c of call) {
            yield { type: 'tool_use', id: uuid(), name: c.name, args: c.args };
          }
        }
      }

      const metadata = await result.response;
      this.logUsage('gemini-native', options.model || GEMINI_MODEL, 
        metadata.usageMetadata?.promptTokenCount || 0, 
        metadata.usageMetadata?.candidatesTokenCount || 0, 
        Date.now() - start);

    } catch (err: any) {
      yield { type: 'error', content: `Gemini error: ${err.message}` };
    }
  }

  private async *routeToOpenRouter(p: string, s: string, o: InteractionOptions) { yield { type: 'error', content: 'OpenRouter routing not implemented.' }; }
}

export const orchestrator = AIOrchestrator.getInstance();
