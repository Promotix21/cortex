import { useState, useEffect } from 'react';
import { useSettingsStore } from '@/stores/settings-store';
import { 
  Key, Save, Loader2, Zap, Cloud, Sparkles, AlertCircle
} from 'lucide-react';
import { toast } from 'sonner';

export function ModelProvidersSettings() {
  const { settings, saveSetting } = useSettingsStore();
  const [keys, setKeys] = useState({
    nvidia_api_key: '',
    gemini_api_key: '',
    openrouter_api_key: '',
    aws_access_key_id: '',
    aws_secret_access_key: '',
    aws_region: 'us-west-2'
  });
  const [saving, setSaving] = useState<string | null>(null);

  useEffect(() => {
    if (settings) {
      setKeys({
        nvidia_api_key: settings.nvidia_api_key || '',
        gemini_api_key: settings.gemini_api_key || '',
        openrouter_api_key: settings.openrouter_api_key || '',
        aws_access_key_id: settings.aws_access_key_id || '',
        aws_secret_access_key: settings.aws_secret_access_key || '',
        aws_region: settings.aws_region || 'us-west-2'
      });
    }
  }, [settings]);

  const handleSave = async (key: keyof typeof keys) => {
    setSaving(key);
    try {
      await saveSetting(key, keys[key]);
      toast.success('Setting saved');
    } catch (err) {
      toast.error('Failed to save');
    } finally {
      setSaving(null);
    }
  };

  return (
    <div className="rounded-xl" style={{ padding: 20, background: 'var(--bg-surface)', border: '1px solid var(--border)' }}>
      <div className="flex items-center" style={{ gap: 12, marginBottom: 16, paddingBottom: 12, borderBottom: '1px solid var(--border)' }}>
        <div className="rounded-lg flex items-center justify-center" style={{ width: 36, height: 36, background: 'var(--accent-dim)' }}>
          <Key size={18} style={{ color: 'var(--accent)' }} />
        </div>
        <div>
          <h2 style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}>Model Providers</h2>
          <p style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>Manage API keys for non-CLI models</p>
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {/* NVIDIA NIM */}
        <ProviderRow 
          icon={Zap} 
          label="NVIDIA NIM (Kimi K2.6)" 
          description="Required for Moonshot AI models"
          value={keys.nvidia_api_key}
          placeholder="nvapi-..."
          onChange={(v: string) => setKeys({ ...keys, nvidia_api_key: v })}
          onSave={() => handleSave('nvidia_api_key')}
          isSaving={saving === 'nvidia_api_key'}
        />

        {/* Gemini */}
        <ProviderRow 
          icon={Sparkles} 
          label="Google Gemini" 
          description="Native Gemini API integration"
          value={keys.gemini_api_key}
          placeholder="AIza..."
          onChange={(v: string) => setKeys({ ...keys, gemini_api_key: v })}
          onSave={() => handleSave('gemini_api_key')}
          isSaving={saving === 'gemini_api_key'}
        />

        {/* AWS Bedrock */}
        <div style={{ padding: '12px 14px', background: 'var(--bg-primary)', borderRadius: 12, border: '1px solid var(--border)' }}>
          <div className="flex items-center" style={{ gap: 10, marginBottom: 12 }}>
            <Cloud size={16} style={{ color: 'var(--text-tertiary)' }} />
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>AWS Bedrock (Claude / Devstral)</div>
          </div>
          
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <InputGroup 
              label="Access Key ID" 
              value={keys.aws_access_key_id} 
              onChange={(v: string) => setKeys({ ...keys, aws_access_key_id: v })} 
              placeholder="AKIA..."
            />
            <InputGroup 
              label="Secret Access Key" 
              value={keys.aws_secret_access_key} 
              type="password"
              onChange={(v: string) => setKeys({ ...keys, aws_secret_access_key: v })} 
              placeholder="••••••••"
            />
            <div className="flex items-center justify-between" style={{ gap: 10 }}>
               <div style={{ flex: 1 }}>
                 <InputGroup 
                  label="Region" 
                  value={keys.aws_region} 
                  onChange={(v: string) => setKeys({ ...keys, aws_region: v })} 
                  placeholder="us-west-2"
                />
               </div>
               <button 
                onClick={() => {
                  handleSave('aws_access_key_id');
                  handleSave('aws_secret_access_key');
                  handleSave('aws_region');
                }}
                disabled={!!saving}
                className="rounded-lg flex items-center justify-center"
                style={{ 
                  marginTop: 18,
                  width: 36, height: 36, 
                  background: 'var(--bg-hover)', 
                  border: '1px solid var(--border)',
                  color: 'var(--text-secondary)'
                }}
              >
                {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
              </button>
            </div>
          </div>
        </div>

        <div className="flex items-start gap-3 rounded-lg" style={{ padding: 12, background: 'var(--warning-dim)', border: '1px solid rgba(249,226,175,0.2)' }}>
          <AlertCircle size={16} style={{ color: 'var(--warning)', marginTop: 2, flexShrink: 0 }} />
          <p style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.4 }}>
            API keys are stored locally in your Cortex database. 
            For best security, use Environment Variables in your shell instead.
          </p>
        </div>
      </div>
    </div>
  );
}

function ProviderRow({ icon: Icon, label, description, value, placeholder, onChange, onSave, isSaving }: any) {
  return (
    <div style={{ padding: '12px 14px', background: 'var(--bg-primary)', borderRadius: 12, border: '1px solid var(--border)' }}>
      <div className="flex items-center justify-between" style={{ marginBottom: 8 }}>
        <div className="flex items-center" style={{ gap: 10 }}>
          <Icon size={16} style={{ color: 'var(--text-tertiary)' }} />
          <div>
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>{label}</div>
            <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{description}</div>
          </div>
        </div>
      </div>
      <div className="flex items-center" style={{ gap: 8 }}>
        <input 
          type="password"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="flex-1 rounded-lg bg-transparent font-mono"
          style={{ padding: '8px 12px', fontSize: 13, border: '1px solid var(--border)', color: 'var(--text-primary)' }}
        />
        <button 
          onClick={onSave}
          disabled={isSaving}
          className="rounded-lg flex items-center justify-center"
          style={{ width: 36, height: 36, background: 'var(--bg-hover)', border: '1px solid var(--border)', color: 'var(--text-secondary)' }}
        >
          {isSaving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
        </button>
      </div>
    </div>
  );
}

function InputGroup({ label, value, onChange, placeholder, type = 'text' }: any) {
  return (
    <div>
      <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-tertiary)', marginBottom: 4, marginLeft: 2 }}>{label}</div>
      <input 
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="w-full rounded-lg bg-transparent font-mono"
        style={{ padding: '8px 12px', fontSize: 12, border: '1px solid var(--border)', color: 'var(--text-primary)' }}
      />
    </div>
  );
}
