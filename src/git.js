import { simpleGit } from 'simple-git';

// Parse issue key from commit message
// Supports: "AR-66: fix login", "feat(AR-66): fix", "[AR-66] fix", "AR-66 fix"
export function parseIssueKey(message) {
  if (!message) return null;
  const match = message.match(/\b([A-Z][A-Z0-9]+-\d+)\b/);
  return match ? match[1] : null;
}

// Get the latest commit from a repo path
export async function getLatestCommit(repoPath = process.cwd()) {
  const git = simpleGit(repoPath);

  const log = await git.log({ maxCount: 1 });
  if (!log.latest) return null;

  const { hash, message, date, author_name } = log.latest;
  return {
    hash: hash.substring(0, 7),
    message,
    date: new Date(date),
    author: author_name,
    issueKey: parseIssueKey(message),
  };
}

// Get recent commits (optionally filtered to those with issue keys)
export async function getRecentCommits(repoPath = process.cwd(), { limit = 10, onlyWithKeys = false } = {}) {
  const git = simpleGit(repoPath);

  const log = await git.log({ maxCount: limit });
  const commits = log.all.map(c => ({
    hash: c.hash.substring(0, 7),
    message: c.message,
    date: new Date(c.date),
    author: c.author_name,
    issueKey: parseIssueKey(c.message),
  }));

  return onlyWithKeys ? commits.filter(c => c.issueKey) : commits;
}

// Estimate time spent: diff between consecutive commits
// Returns seconds between this commit and the previous one (capped at 4h)
export async function estimateTimeFromCommit(repoPath = process.cwd(), commitHash) {
  const git = simpleGit(repoPath);
  const log = await git.log({ maxCount: 20 });
  const commits = log.all;

  const idx = commits.findIndex(c => c.hash.startsWith(commitHash));
  if (idx === -1 || idx === commits.length - 1) return null;

  const current = new Date(commits[idx].date);
  const previous = new Date(commits[idx + 1].date);
  const diffMs = current - previous;
  const diffSec = Math.floor(diffMs / 1000);

  // Cap at 4 hours to avoid unrealistic estimates (overnight gaps etc.)
  const cappedSec = Math.min(diffSec, 4 * 3600);
  return cappedSec > 0 ? cappedSec : null;
}

export function secondsToJira(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0 && m > 0) return `${h}h ${m}m`;
  if (h > 0) return `${h}h`;
  if (m > 0) return `${m}m`;
  return '1m';
}
