import { useState, useEffect } from 'react';
import { api } from '@/lib/api';
import { Loader2, Play, X, ChevronDown, ChevronUp, Zap } from 'lucide-react';

interface BriefSection {
  id: string;
  title: string;
  content: string;
  tokens: number;
  available: boolean;
}

interface Props {
  projectId: string;
  onLaunch: (brief: string) => void;
  onCancel: () => void;
}

export function StartingContextPanel({ projectId, onLaunch, onCancel }: Props) {
  const [sections, setSections] = useState<BriefSection[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [objective, setObjective] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [launching, setLaunching] = useState(false);

  useEffect(() => {
    api.getStartupBrief(projectId).then(data => {
      setSections(data.sections);
      // Pre-select all sections that have content
      setSelected(new Set(data.sections.filter(s => s.available).map(s => s.id)));
    }).catch(() => {
      setSections([]);
    }).finally(() => setLoading(false));
  }, [projectId]);

  const totalTokens = sections
    .filter(s => selected.has(s.id) && s.available)
    .reduce((sum, s) => sum + s.tokens, 0)
    + Math.ceil(objective.length / 4);

  const toggleSection = (id: string) => {
    setSelected(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const toggleExpand = (id: string) => {
    setExpanded(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const handleLaunch = () => {
    setLaunching(true);
    const parts: string[] = ['# Cortex Session Brief'];
    if (objective.trim()) parts.push('', '## Session Objective', objective.trim());
    for (const s of sections) {
      if (selected.has(s.id) && s.available && s.content) {
        parts.push('', `## ${s.title}`, s.content);
      }
    }
    const brief = parts.length > 1 ? parts.join('\n') : '';
    onLaunch(brief);
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center" style={{ padding: 32 }}>
        <Loader2 size={20} className="animate-spin" style={{ color: 'var(--text-tertiary)' }} />
      </div>
    );
  }

  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 200,
      background: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(4px)',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
    }}>
      <div style={{
        width: 520, maxHeight: '80vh', overflow: 'hidden',
        background: 'var(--bg-surface)', border: '1px solid var(--border)',
        borderRadius: 16, display: 'flex', flexDirection: 'column',
        boxShadow: '0 24px 64px rgba(0,0,0,0.5)',
      }}>
        {/* Header */}
        <div className="flex items-center justify-between" style={{
          padding: '16px 20px', borderBottom: '1px solid var(--border)', flexShrink: 0,
        }}>
          <div className="flex items-center" style={{ gap: 10 }}>
            <div className="rounded-lg flex items-center justify-center" style={{
              width: 32, height: 32, background: 'var(--accent-dim)',
            }}>
              <Zap size={15} style={{ color: 'var(--accent)' }} />
            </div>
            <div>
              <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-primary)' }}>
                Session Launch Context
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                Choose what Cortex injects into this session
              </div>
            </div>
          </div>
          <button onClick={onCancel} style={{
            background: 'none', border: 'none', cursor: 'pointer',
            color: 'var(--text-tertiary)', padding: 4,
          }}>
            <X size={16} />
          </button>
        </div>

        {/* Scrollable body */}
        <div style={{ overflow: 'auto', flex: 1, padding: '16px 20px' }}>
          {/* Objective */}
          <div style={{ marginBottom: 14 }}>
            <label style={{
              display: 'block', fontSize: 11, fontWeight: 700,
              textTransform: 'uppercase', letterSpacing: '0.05em',
              color: 'var(--text-tertiary)', marginBottom: 6,
            }}>
              Session Objective (optional)
            </label>
            <textarea
              value={objective}
              onChange={e => setObjective(e.target.value)}
              placeholder="What are you working on this session?"
              rows={2}
              style={{
                width: '100%', resize: 'none', boxSizing: 'border-box',
                padding: '8px 12px', fontSize: 13, borderRadius: 8,
                background: 'var(--bg-primary)', border: '1px solid var(--border)',
                color: 'var(--text-primary)', fontFamily: 'inherit', outline: 'none',
              }}
            />
          </div>

          {/* Section toggles */}
          <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-tertiary)', marginBottom: 8 }}>
            Context Sections
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {sections.map(section => {
              const isOn = selected.has(section.id) && section.available;
              const isExpanded = expanded.has(section.id);
              return (
                <div key={section.id} style={{
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  background: isOn ? 'var(--bg-hover)' : 'var(--bg-primary)',
                  opacity: section.available ? 1 : 0.4,
                }}>
                  <div className="flex items-center" style={{ padding: '8px 12px', gap: 10 }}>
                    <input
                      type="checkbox"
                      checked={isOn}
                      disabled={!section.available}
                      onChange={() => toggleSection(section.id)}
                      style={{ accentColor: 'var(--accent)', cursor: 'pointer', width: 14, height: 14, flexShrink: 0 }}
                    />
                    <span style={{ flex: 1, fontSize: 13, fontWeight: 500, color: 'var(--text-primary)' }}>
                      {section.title}
                    </span>
                    <span style={{ fontSize: 11, color: 'var(--text-tertiary)', flexShrink: 0 }}>
                      {section.available ? `~${section.tokens} tok` : 'empty'}
                    </span>
                    {section.available && section.content && (
                      <button
                        onClick={() => toggleExpand(section.id)}
                        style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-tertiary)', padding: 2, flexShrink: 0 }}
                      >
                        {isExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                      </button>
                    )}
                  </div>
                  {isExpanded && section.content && (
                    <div style={{
                      padding: '0 12px 10px',
                      fontSize: 11, color: 'var(--text-secondary)',
                      fontFamily: 'monospace', whiteSpace: 'pre-wrap',
                      borderTop: '1px solid var(--border)', paddingTop: 8,
                      maxHeight: 120, overflow: 'auto',
                    }}>
                      {section.content}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between" style={{
          padding: '12px 20px', borderTop: '1px solid var(--border)',
          flexShrink: 0, background: 'var(--bg-primary)',
        }}>
          <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
            ~{totalTokens} tokens injected
          </span>
          <div className="flex items-center" style={{ gap: 8 }}>
            <button onClick={onCancel} style={{
              padding: '8px 16px', fontSize: 13, borderRadius: 8,
              background: 'var(--bg-hover)', border: '1px solid var(--border)',
              color: 'var(--text-secondary)', cursor: 'pointer', fontWeight: 500,
            }}>
              Skip
            </button>
            <button
              onClick={handleLaunch}
              disabled={launching}
              className="flex items-center"
              style={{
                gap: 6, padding: '8px 18px', fontSize: 13, fontWeight: 700,
                borderRadius: 8, background: 'var(--accent)', color: 'var(--bg-primary)',
                border: 'none', cursor: 'pointer', opacity: launching ? 0.6 : 1,
              }}
            >
              {launching ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}
              Launch Session
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
