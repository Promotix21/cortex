import { Router } from 'express';
import { listAccounts, getActiveAccountDir, setActiveAccount } from '../sessions/claude-accounts.js';

export const accountsRouter: ReturnType<typeof Router> = Router();

// GET /api/accounts — list discovered Claude accounts + which one is active
accountsRouter.get('/', (_req, res) => {
  const activeDir = getActiveAccountDir();
  const accounts = listAccounts().map(a => ({ ...a, isActive: a.configDir === activeDir }));
  res.json({ accounts, activeDir });
});

// POST /api/accounts/switch — { configDir }
accountsRouter.post('/switch', (req, res) => {
  const { configDir } = req.body ?? {};
  if (!configDir || typeof configDir !== 'string') {
    res.status(400).json({ error: 'configDir is required' });
    return;
  }
  try {
    const account = setActiveAccount(configDir);
    res.json({ success: true, activeDir: account.configDir, label: account.label });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to switch account' });
  }
});
