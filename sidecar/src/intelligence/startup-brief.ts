import { getDb } from '../db/index.js';
import { getProjectBrain } from '../chat/chat-service.js';
import { compress } from './aaak-service.js';
import { getRoomContext, detectRoomsFromCwd } from './room-detector.js';

export interface BriefSection {
  id: string;
  title: string;
  content: string;
  tokens: number;
  available: boolean;
}

export interface ProjectBriefData {
  projectName: string;
  projectPath: string;
  sections: BriefSection[];
}

function est(text: string) { return Math.ceil(text.length / 4); }

function buildActiveTasks(projectId: string): string {
  const db = getDb();
  try {
    const tasks = db.prepare(`
      SELECT title, status FROM tasks
      WHERE project_id = ? AND status != 'done'
      ORDER BY CASE status WHEN 'in_progress' THEN 0 WHEN 'todo' THEN 1 ELSE 2 END, created_at DESC
      LIMIT 8
    `).all(projectId) as { title: string; status: string }[];
    if (tasks.length === 0) return '';
    return tasks.map(t => `- [${t.status}] ${t.title}`).join('\n');
  } catch { return ''; }
}

function buildRecentErrors(projectId: string): string {
  const db = getDb();
  try {
    const errors = db.prepare(`
      SELECT error_type, message FROM captured_errors
      WHERE project_id = ? ORDER BY timestamp DESC LIMIT 5
    `).all(projectId) as { error_type: string; message: string }[];
    if (errors.length === 0) return '';
    return errors.map(e => `- [${e.error_type}] ${e.message}`).join('\n');
  } catch { return ''; }
}

function buildRoomContext(projectId: string, projectPath: string): string {
  try {
    const rooms = detectRoomsFromCwd(projectId, projectPath);
    if (rooms.length === 0) return '';
    const room = rooms[0];
    const ctx = getRoomContext(projectId, room);
    if (ctx.factCount === 0) return '';

    const parts: string[] = [`Room: ${room}`];
    ctx.patterns.slice(0, 4).forEach(p => parts.push(`- ${p.title}: ${p.description}`));
    ctx.debugSolutions.slice(0, 3).forEach(d => parts.push(`- ${d.problem} → ${d.solution}`));
    ctx.facts.slice(0, 6).forEach(f => parts.push(`- ${f.subject} ${f.predicate} ${f.object}`));
    return parts.join('\n');
  } catch { return ''; }
}

export function getProjectBriefData(projectId: string): ProjectBriefData {
  const db = getDb();
  const project = db.prepare('SELECT name, path FROM projects WHERE id = ?').get(projectId) as
    { name: string; path: string } | undefined;
  const projectName = project?.name ?? 'Unknown Project';
  const projectPath = project?.path ?? '';
  const brain = getProjectBrain(projectId);

  const sections: BriefSection[] = [];

  // Project Brain — summary + architecture
  const brainParts: string[] = [];
  if (brain?.summary) brainParts.push(`Summary: ${compress(brain.summary).compressed}`);
  if (brain?.architectureNotes) brainParts.push(`Architecture: ${compress(brain.architectureNotes).compressed}`);
  const brainContent = brainParts.join('\n');
  sections.push({ id: 'project_brain', title: 'Project Brain', content: brainContent, tokens: est(brainContent), available: brainContent.length > 0 });

  // Active Tasks
  const tasks = buildActiveTasks(projectId);
  sections.push({ id: 'active_tasks', title: 'Active Tasks', content: tasks, tokens: est(tasks), available: tasks.length > 0 });

  // Known Issues
  const issues = brain?.knownIssues ? compress(brain.knownIssues).compressed : '';
  sections.push({ id: 'known_issues', title: 'Known Issues', content: issues, tokens: est(issues), available: issues.length > 0 });

  // Coding Conventions
  const conventions = brain?.conventions ? compress(brain.conventions).compressed : '';
  sections.push({ id: 'conventions', title: 'Coding Conventions', content: conventions, tokens: est(conventions), available: conventions.length > 0 });

  // Room Context
  const room = buildRoomContext(projectId, projectPath);
  sections.push({ id: 'room_context', title: 'Room Context', content: room, tokens: est(room), available: room.length > 0 });

  // Recent Errors
  const errors = buildRecentErrors(projectId);
  sections.push({ id: 'recent_errors', title: 'Recent Errors', content: errors, tokens: est(errors), available: errors.length > 0 });

  return { projectName, projectPath, sections };
}

export function buildBriefString(
  sections: BriefSection[],
  selectedIds: Set<string>,
  objective?: string
): string {
  const parts: string[] = ['# Cortex Session Brief'];

  if (objective?.trim()) {
    parts.push('', '## Session Objective', objective.trim());
  }

  for (const section of sections) {
    if (!selectedIds.has(section.id) || !section.available || !section.content) continue;
    parts.push('', `## ${section.title}`, section.content);
  }

  if (parts.length === 1) return ''; // nothing selected
  return parts.join('\n');
}
