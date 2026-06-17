import { spawn } from 'child_process';
import { v4 as uuid } from 'uuid';
import { getDb } from '../db/index.js';
import { findClaudeBinary } from '../utils/binaries.js';

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  id: string;
}

/**
 * Build a minimal system prompt. Cortex no longer injects any project "brain" /
 * memory context — Claude Code manages its own context, and the project's own
 * docs + git history are the source of truth.
 */
function buildSystemPrompt(projectName: string): string {
  return [
    `You are an AI assistant embedded in Cortex, helping with the project "${projectName}".`,
    'Be concise, technical, and direct. Reference specific files and code when possible.',
  ].join('\n');
}

/**
 * Get or create the AI session for a project
 */
function getOrCreateSession(projectId: string): { id: string; history: ChatMessage[] } {
  const db = getDb();
  let row = db.prepare('SELECT * FROM ai_sessions WHERE project_id = ?').get(projectId) as any;

  if (!row) {
    const id = uuid();
    db.prepare(`
      INSERT INTO ai_sessions (id, project_id, history_json) VALUES (?, ?, '[]')
    `).run(id, projectId);
    return { id, history: [] };
  }

  let history: ChatMessage[];
  try {
    history = JSON.parse(row.history_json || '[]');
  } catch {
    history = [];
  }

  return { id: row.id, history };
}

/**
 * Save chat history to DB
 */
function saveHistory(projectId: string, history: ChatMessage[]): void {
  const db = getDb();
  db.prepare('UPDATE ai_sessions SET history_json = ?, updated_at = ? WHERE project_id = ?')
    .run(JSON.stringify(history), new Date().toISOString(), projectId);
}

/**
 * Get chat history for a project
 */
export function getChatHistory(projectId: string): ChatMessage[] {
  const session = getOrCreateSession(projectId);
  return session.history;
}

/**
 * Clear chat history for a project
 */
export function clearChatHistory(projectId: string): void {
  saveHistory(projectId, []);
}

/**
 * Send a message using Claude CLI (Max subscription) and stream the response.
 * Uses `claude -p "prompt" --output-format stream-json` for streaming.
 * Falls back to non-streaming if stream format isn't available.
 */
export async function* sendMessage(
  projectId: string,
  projectName: string,
  userMessage: string,
): AsyncGenerator<{ type: 'chunk' | 'done' | 'error'; content: string }> {
  const systemPrompt = buildSystemPrompt(projectName);
  const session = getOrCreateSession(projectId);

  // Add user message to history
  const userMsg: ChatMessage = {
    id: uuid(),
    role: 'user',
    content: userMessage,
    timestamp: new Date().toISOString(),
  };
  session.history.push(userMsg);

  // Build the full prompt with context
  const contextParts: string[] = [];
  if (systemPrompt) contextParts.push(systemPrompt);

  // Include recent chat history for continuity
  const recentHistory = session.history.slice(-10, -1); // exclude current message
  if (recentHistory.length > 0) {
    contextParts.push('\n## Recent conversation:');
    for (const msg of recentHistory) {
      contextParts.push(`${msg.role === 'user' ? 'User' : 'Assistant'}: ${msg.content}`);
    }
  }

  contextParts.push(`\nUser: ${userMessage}`);
  const fullPrompt = contextParts.join('\n');

  try {
    const claudePath = findClaudeBinary();
    if (!claudePath) {
      throw new Error('Claude CLI not found in PATH');
    }

    // Execute Claude directly
    const claude = spawn(claudePath, ['-p', fullPrompt], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { 
        ...process.env,
        HOME: process.platform === 'win32' ? process.env.USERPROFILE : process.env.HOME
      },
    });

    let fullResponse = '';
    let hasOutput = false;

    // Stream stdout
    for await (const chunk of claude.stdout) {
      const text = chunk.toString();
      fullResponse += text;
      hasOutput = true;
      yield { type: 'chunk', content: text };
    }

    // Capture stderr for errors
    let stderr = '';
    for await (const chunk of claude.stderr) {
      stderr += chunk.toString();
    }

    // Wait for process to exit
    await new Promise<void>((resolve, reject) => {
      claude.on('close', (code) => {
        if (code === 0 || hasOutput) {
          resolve();
        } else {
          reject(new Error(stderr || `Claude CLI exited with code ${code}`));
        }
      });
      claude.on('error', reject);
    });

    // Save assistant message to history
    if (fullResponse.trim()) {
      const assistantMsg: ChatMessage = {
        id: uuid(),
        role: 'assistant',
        content: fullResponse.trim(),
        timestamp: new Date().toISOString(),
      };
      session.history.push(assistantMsg);
    }

    saveHistory(projectId, session.history);
    yield { type: 'done', content: fullResponse.trim() };

  } catch (err: any) {
    // Save user message even if Claude fails
    saveHistory(projectId, session.history);

    const errorMsg = err.message || 'Unknown error';

    if (errorMsg.includes('ENOENT') || errorMsg.includes('not found')) {
      yield {
        type: 'error',
        content: 'Claude CLI not found. Install it with: npm install -g @anthropic-ai/claude-code\nThen authenticate with: claude login',
      };
    } else if (errorMsg.includes('auth') || errorMsg.includes('login') || errorMsg.includes('unauthorized')) {
      yield {
        type: 'error',
        content: 'Claude CLI not authenticated. Run: claude login\nThis will open your browser to sign in with your Claude Max account.',
      };
    } else {
      yield { type: 'error', content: `Claude error: ${errorMsg}` };
    }
  }
}
