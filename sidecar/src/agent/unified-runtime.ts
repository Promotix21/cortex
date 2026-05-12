import 'dotenv/config';
import * as readline from 'readline';
import * as fs from 'fs';
import { initDb, getDb } from '../db/index.js';
import { AgentRuntime } from './agent-runtime.js';
import { AIOrchestrator } from '../orchestrator/index.js';
import { v4 as uuid } from 'uuid';

// CLI Argument Parsing
const args = process.argv.slice(2);
let projectId = '';
let sessionId = '';
let name = '';
let briefFile = '';

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--project' && args[i+1]) projectId = args[i+1];
  if (args[i] === '--session' && args[i+1]) sessionId = args[i+1];
  if (args[i] === '--name' && args[i+1]) name = args[i+1];
  if (args[i] === '--brief' && args[i+1]) briefFile = args[i+1];
}

// Load brief from temp file if provided (written by sessions.ts at spawn time)
let launchBrief = '';
if (briefFile) {
  try {
    launchBrief = fs.readFileSync(briefFile, 'utf-8');
    fs.unlinkSync(briefFile); // clean up immediately
  } catch { /* brief is optional — non-fatal */ }
}

if (!projectId || !sessionId) {
  console.error("\x1b[31mUsage: node unified-runtime.js --project <id> --session <id> [--name <name>]\x1b[0m");
  process.exit(1);
}

// 1. Initialize DB & Environment
// Must call initDb() BEFORE touching AIOrchestrator — the singleton is created at module
// import time (module-level export), so its initProviders() ran before the DB was open
// and returned early. Reload here now that the DB is ready.
initDb();
AIOrchestrator.getInstance().reloadProviders();

// 2. Initialize Agent Runtime
const runtime = new AgentRuntime({
  projectId,
  sessionId,
  maxIterations: 10,
  launchBrief,
});

const orchestrator = AIOrchestrator.getInstance();
const providerInfo = orchestrator.getActiveProvider();

// 3. Setup CLI Interface
const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  prompt: '\x1b[36mCortex>\x1b[0m '
});

// 4. Welcome Header
console.log(`\x1b[1m\x1b[35m=== Cortex Unified Agent Runtime ===\x1b[0m`);
console.log(`Provider: \x1b[32m${providerInfo.provider}\x1b[0m | Model: \x1b[32m${providerInfo.model || 'default'}\x1b[0m`);
console.log(`Session: ${name || sessionId}`);
if (launchBrief) {
  console.log(`\x1b[2m\x1b[33m─── Session Context ──────────────────────\x1b[0m`);
  // Show just the first 6 lines of the brief as a compact header
  const briefPreview = launchBrief.split('\n').filter(l => l.trim()).slice(0, 6).join('\n');
  console.log(`\x1b[2m${briefPreview}\x1b[0m`);
  console.log(`\x1b[2m\x1b[33m──────────────────────────────────────────\x1b[0m`);
}
console.log(`Type /exit to quit. Type /tasks to see current objectives.\n`);

rl.prompt();

rl.on('line', async (line) => {
  const input = line.trim();
  
  if (!input) {
    rl.prompt();
    return;
  }

  if (input.toLowerCase() === '/exit' || input.toLowerCase() === '/quit') {
    process.exit(0);
  }

  if (input.toLowerCase() === '/tasks') {
    const db = getDb();
    const tasks = db.prepare('SELECT title, status FROM tasks WHERE project_id = ? AND status != "done"').all(projectId) as any[];
    console.log(`\n\x1b[1mCurrent Objectives:\x1b[0m`);
    if (tasks.length === 0) console.log("No pending tasks.");
    tasks.forEach(t => console.log(`- [${t.status.toUpperCase()}] ${t.title}`));
    console.log();
    rl.prompt();
    return;
  }

  try {
    const generator = runtime.processMessage(input);

    for await (const event of generator) {
      switch (event.type) {
        case 'reasoning':
          process.stdout.write(`\x1b[2m${event.content}\x1b[0m`);
          break;
        case 'chunk':
          process.stdout.write(event.content);
          break;
        case 'tool_use':
          process.stdout.write(`\n\x1b[33m[Running Tool: ${event.name}]\x1b[0m\n`);
          break;
        case 'tool_result':
          if (event.error) {
            process.stdout.write(`\x1b[31m[Tool Error: ${event.error}]\x1b[0m\n`);
          } else {
            process.stdout.write(`\x1b[32m[Tool Success]\x1b[0m\n`);
          }
          break;
        case 'error':
          process.stdout.write(`\n\x1b[31m[Agent Error: ${event.content}]\x1b[0m\n`);
          break;
        case 'usage':
          // Silently logged to DB by orchestrator, but could display here
          break;
      }
    }
    
    process.stdout.write('\n');

    // Persist session active timestamp
    const db = getDb();
    db.prepare("UPDATE claude_sessions SET last_active = datetime('now') WHERE id = ?").run(sessionId);

  } catch (err: any) {
    console.error(`\x1b[31mFatal Runtime Error: ${err.message}\x1b[0m`);
  }

  rl.prompt();
});

rl.on('close', () => {
  process.exit(0);
});
