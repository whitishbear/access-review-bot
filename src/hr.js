// The HR feed (iam-lab/hr/employees.csv): who works here, in which department,
// who their manager is and which extra roles HR approved. It is the source of
// truth: access that HR doesn't explain is a finding.
import { readFileSync } from 'node:fs';

export function readHr(path) {
  return parseHr(readFileSync(path, 'utf8'));
}

export function parseHr(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim() !== '');
  const header = lines.shift().split(',').map((h) => h.trim());
  const people = lines.map((line) => {
    const cells = line.split(',');
    const row = Object.fromEntries(header.map((h, i) => [h, (cells[i] ?? '').trim()]));
    return {
      username: row.username,
      first: row.first,
      last: row.last,
      dept: row.dept,
      title: row.title,
      manager: row.manager || null,
      roles: row.roles ? row.roles.split(';').map((r) => r.trim()).filter(Boolean) : [],
      status: row.status || 'active',
    };
  });
  return { header, people, byUsername: new Map(people.map((p) => [p.username, p])) };
}

/** The CSV again, with one person's roles changed. Keeps every other line as it was. */
export function withRoleRemoved(text, username, role) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const header = lines[0].replace(/^\uFEFF/, '').split(',').map((h) => h.trim());
  const ui = header.indexOf('username');
  const ri = header.indexOf('roles');
  let changed = false;
  const out = lines.map((line, i) => {
    if (i === 0 || !line.trim()) return line;
    const cells = line.split(',');
    if (cells[ui].trim() !== username) return line;
    const roles = cells[ri].split(';').map((r) => r.trim()).filter(Boolean);
    if (!roles.includes(role)) return line;
    cells[ri] = roles.filter((r) => r !== role).join(';');
    changed = true;
    return cells.join(',');
  });
  return { text: out.join(eol), changed };
}
