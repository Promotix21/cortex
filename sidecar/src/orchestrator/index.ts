import { assembleContext } from '../intelligence/context-injector.js';
import { getProjectBrain } from '../chat/chat-service.js';
import { getDb } from '../db/index.js';
import { Anthropic } from '@anthropic-ai/sdk';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { v4 as uuid } from 'uuid';
import { canSpawnSession } from '../intelligence/budget-guard.js';
import { shadowBus } from './event-bus.js';
import { analyzePrompt, buildReflection } from './plan.js';
import { computeImpactForFiles } from '../intelligence/impact-graph.js';
import { searchCodebase, formatSearchResults } from '../intelligence/search-engine.js';
import { getProjectStructureSummary } from '../intelligence/file-indexer.js';
import { getMasterpieceContext } from '../intelligence/masterpiece-context.js';
import { TOOLS_LIST, handleToolCall } from '../mcp/mcp-server.js';

// Adapters
import { ProviderAdapter, AgentContext } from './adapters/base.js';
import { ClaudeCliAdapter } from './adapters/claude-cli.js';
import { BedrockAdapter } from './adapters/bedrock.js';
import { GeminiAdapter } from './adapters/gemini.js';
import { OpenAICompatibleAdapter } from './adapters/openai-compatible.js';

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
 * Now supports multi-provider orchestration via the Provider Adapter architecture.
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

  private adapters: Map<string, ProviderAdapter> = new Map();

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

    // Re-initialize adapters
    this.adapters.clear();
    this.adapters.set('claude-cli', new ClaudeCliAdapter());
    
    if (this.bedrockClient) {
      this.adapters.set('bedrock', new BedrockAdapter(this.bedrockClient, this.bedrockModel));
      this.adapters.set('devstral', new BedrockAdapter(this.bedrockClient, DEVSTRAL_MODEL));
    }
    
    if (this.gemini) {
      this.adapters.set('gemini-native', new GeminiAdapter(this.gemini, GEMINI_MODEL));
    }
    
    if (this.nvidiaApiKey) {
      this.adapters.set('kimi', new OpenAICompatibleAdapter(
        'kimi', 
        'https://integrate.api.nvidia.com/v1', 
        this.nvidiaApiKey, 
        KIMI_MODEL, 
        false // Kimi K2 Instruct doesn't support tools yet
      ));
    }
    
    if (this.openrouterApiKey) {
       this.adapters.set('openrouter', new OpenAICompatibleAdapter(
         'openrouter',
         'https://openrouter.ai/api/v1',
         this.openrouterApiKey,
         'anthropic/claude-3.5-sonnet'
       ));
    }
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

  getAdapter(providerId: string): ProviderAdapter | undefined {
    return this.adapters.get(providerId);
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

    const adapter = this.adapters.get(route) || this.adapters.get('claude-cli')!;
    
    // File context injection logic shifted to adapter capabilities or specific overrides
    const fileInSystemPrompt = adapter.capabilities.supportsFunctionCalling;
    const userPrompt = !fileInSystemPrompt && options.fileContext ? `${options.fileContext}\n\n---\n${prompt}` : prompt;

    // 6. Execute Autonomous Tool Loop
    let chunkCount = 0;
    let totalChars = 0;
    let outcome: 'success' | 'error' | 'aborted' = 'success';
    let errorMessage: string | undefined;

    try {
      let iteration = 0;
      const maxIterations = 5;
      let currentPrompt = userPrompt;
      let toolResults: any[] = [];
      const context: AgentContext = {
        projectId: options.projectId,
        sessionId: options.sessionId,
        history: options.history || [],
        systemPrompt
      };

      while (iteration < maxIterations) {
        iteration++;
        let toolCallsFound = false;

        for await (const event of adapter.streamCompletion(currentPrompt, context, TOOLS_LIST, toolResults)) {
          if (event.type === 'chunk') {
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
          } else if (event.type === 'usage') {
            this.logUsage(route, options.model || route, event.inputTokens, event.outputTokens, 0);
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
}

export const orchestrator = AIOrchestrator.getInstance();
