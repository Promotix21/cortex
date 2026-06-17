import fs from 'fs';
import path from 'path';
import os from 'os';
import https from 'https';

export interface UsageData {
  planName: string;
  fiveHour: number | null;
  sevenDay: number | null;
  fiveHourResetAt: string | null;
  sevenDayResetAt: string | null;
  apiUnavailable?: boolean;
  apiError?: string;
  updatedAt: string;
}

interface CredentialsFile {
  claudeAiOauth?: {
    accessToken?: string;
    subscriptionType?: string;
    expiresAt?: number;
  };
}

interface UsageApiResponse {
  five_hour?: { utilization?: number; resets_at?: string };
  seven_day?: { utilization?: number; resets_at?: string };
}

let usageCache: UsageData | null = null;
let lastFetch = 0;
const CACHE_TTL = 60_000; // 1 minute

export async function getClaudeUsage(): Promise<UsageData | null> {
  const now = Date.now();
  if (usageCache && now - lastFetch < CACHE_TTL) {
    return usageCache;
  }

  const homeDir = os.homedir();
  const credPath = path.join(homeDir, '.claude', '.credentials.json');

  if (!fs.existsSync(credPath)) return null;

  try {
    const creds: CredentialsFile = JSON.parse(fs.readFileSync(credPath, 'utf-8'));
    const token = creds.claudeAiOauth?.accessToken;
    const subType = creds.claudeAiOauth?.subscriptionType || 'Pro';
    const expiresAt = creds.claudeAiOauth?.expiresAt;

    if (!token) return null;

    const planName = subType.charAt(0).toUpperCase() + subType.slice(1);

    // If expired, return info but with error
    if (expiresAt && expiresAt <= now) {
      return {
        planName,
        fiveHour: null,
        sevenDay: null,
        fiveHourResetAt: null,
        sevenDayResetAt: null,
        apiUnavailable: true,
        apiError: 'Token expired. Run any "claude" command to refresh.',
        updatedAt: new Date().toISOString()
      };
    }

    try {
      const result = await fetchUsageApi(token);
      
      const data: UsageData = {
        planName,
        fiveHour: result.five_hour?.utilization ?? null,
        sevenDay: result.seven_day?.utilization ?? null,
        fiveHourResetAt: result.five_hour?.resets_at ?? null,
        sevenDayResetAt: result.seven_day?.resets_at ?? null,
        updatedAt: new Date().toISOString()
      };

      usageCache = data;
      lastFetch = now;
      return data;
    } catch (apiErr: any) {
      return {
        planName,
        fiveHour: null,
        sevenDay: null,
        fiveHourResetAt: null,
        sevenDayResetAt: null,
        apiUnavailable: true,
        apiError: apiErr.message || 'API Error',
        updatedAt: new Date().toISOString()
      };
    }
  } catch (err) {
    console.error('[usage-service] Error fetching usage:', err);
    return null;
  }
}

function fetchUsageApi(accessToken: string): Promise<UsageApiResponse> {
  return new Promise((resolve, reject) => {
    const options = {
      hostname: 'api.anthropic.com',
      path: '/api/oauth/usage',
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'anthropic-beta': 'oauth-2025-04-20',
        'User-Agent': 'cortex-sidecar/1.0',
      },
      timeout: 5000,
    };

    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        if (res.statusCode !== 200) {
          reject(new Error(`API returned ${res.statusCode}`));
          return;
        }
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          reject(e);
        }
      });
    });

    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Timeout'));
    });
    req.end();
  });
}
