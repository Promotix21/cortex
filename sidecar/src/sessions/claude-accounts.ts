import fs from 'fs';
import path from 'path';
import os from 'os';
import { getDb } from '../db/index.js';

/**
 * Claude account switcher.
 *
 * Each "account" is a separate Claude Code config directory, each with its own
 * `.credentials.json`. Claude Code reads its config + credentials from whatever
 * `CLAUDE_CONFIG_DIR` points at, so switching accounts = setting that env var on
 * the PTY we spawn. No credential copying, full isolation between accounts.
 *
 * Detection:
 *   - The default account lives at  ~/.claude
 *   - Extra accounts live at        ~/.claude-<name>/.claude   (e.g. ~/.claude-hiraya/.claude)
 *
 * The active account's config dir is stored in the `settings` table under
 * `claude_account_dir`. When unset (or pointing at a dir that no longer exists)
 * we fall back to the default ~/.claude.
 */

// Resolve the real login home. On POSIX both $HOME and os.homedir() honour the
// HOME env var, which a launching process can override — so prefer the /etc/passwd
// entry via os.userInfo() (immune to env), and only fall back to env/homedir.
function resolveHome(): string {
  if (process.platform === 'win32') return process.env.USERPROFILE || os.homedir();
  try {
    const h = os.userInfo().homedir;
    if (h) return h;
  } catch {
    // No passwd entry — fall through
  }
  return process.env.HOME || os.homedir();
}

const HOME = resolveHome();

const DEFAULT_DIR = path.join(HOME, '.claude');
const SETTING_KEY = 'claude_account_dir';

export interface ClaudeAccount {
  configDir: string;
  label: string;
  isDefault: boolean;
  hasCredentials: boolean;
}

function labelFromDirName(dirName: string): string {
  // ".claude-hiraya" → "Hiraya"
  const raw = dirName.replace(/^\.claude-/, '') || 'account';
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

/**
 * Discover all Claude account config dirs under the user's home.
 * Always includes the default ~/.claude, then any matching ~/.claude-NAME dir.
 */
export function listAccounts(): ClaudeAccount[] {
  const accounts: ClaudeAccount[] = [{
    configDir: DEFAULT_DIR,
    label: 'Default',
    isDefault: true,
    hasCredentials: fs.existsSync(path.join(DEFAULT_DIR, '.credentials.json')),
  }];

  try {
    for (const entry of fs.readdirSync(HOME)) {
      if (!entry.startsWith('.claude-')) continue;
      const configDir = path.join(HOME, entry, '.claude');
      if (!fs.existsSync(configDir) || !fs.statSync(configDir).isDirectory()) continue;
      accounts.push({
        configDir,
        label: labelFromDirName(entry),
        isDefault: false,
        hasCredentials: fs.existsSync(path.join(configDir, '.credentials.json')),
      });
    }
  } catch {
    // Home not readable — just return the default
  }

  return accounts;
}

/**
 * Resolve the config dir for the currently-selected account. Always returns a
 * concrete, existing directory — falls back to the default ~/.claude when the
 * stored selection is missing or stale. Used to set CLAUDE_CONFIG_DIR at spawn.
 */
export function getActiveAccountDir(): string {
  try {
    const db = getDb();
    db.exec('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)');
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(SETTING_KEY) as { value?: string } | undefined;
    const stored = row?.value;
    if (stored && fs.existsSync(stored)) return stored;
  } catch {
    // DB not ready — fall through to default
  }
  return DEFAULT_DIR;
}

/**
 * Persist the selected account. Validates the dir is one of the discovered
 * accounts so we never point CLAUDE_CONFIG_DIR at an arbitrary path.
 */
export function setActiveAccount(configDir: string): ClaudeAccount {
  const match = listAccounts().find(a => a.configDir === configDir);
  if (!match) {
    throw new Error(`Unknown account config dir: ${configDir}`);
  }
  const db = getDb();
  db.exec('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)');
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(SETTING_KEY, configDir);
  return match;
}
