#!/usr/bin/env node
import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

// Load .env từ thư mục chứa server (không phải cwd của project đang mở)
const __dirname = dirname(fileURLToPath(import.meta.url));
const envPath = resolve(__dirname, '../.env');
try {
  const env = readFileSync(envPath, 'utf8');
  for (const line of env.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const [key, ...rest] = trimmed.split('=');
    if (key && !process.env[key]) {
      process.env[key] = rest.join('=').trim();
    }
  }
} catch {
  // .env not found — rely on system env vars
}

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

import { createJiraClient, getJiraAuthInfo, logWork, getMyWorklogs, getIssue, formatSeconds } from './jira.js';
import { getLatestCommit, getRecentCommits, secondsToJira, estimateTimeFromCommit } from './git.js';
import { getDateRange, aggregateWorklogs, formatStatsSummary } from './stats.js';

const server = new McpServer({
  name: 'wootech-jira-mcp',
  version: '1.0.0',
});

// ─── TOOL 1: log_time ──────────────────────────────────────────────────────
// Log work to a Jira issue, optionally reading from the latest git commit
server.tool(
  'log_time',
  'Log work time to a Jira issue. Auto-reads issue key from the latest git commit message (e.g. "AR-66: fix login"). IMPORTANT: always pass repo_path as the absolute path of the currently open project/workspace so git can read the correct commits. Use this when the user says things like "log time", "log 2h", "ghi nhận thời gian làm việc".',
  {
    issue_key: z.string().optional().describe('Jira issue key, e.g. AR-66. If omitted, reads from latest commit in repo_path.'),
    time_spent: z.string().describe('Time spent, e.g. "2h", "30m", "1h 30m". Always ask the user if not specified.'),
    comment: z.string().optional().describe('Work description. If omitted, uses the commit message.'),
    repo_path: z.string().optional().describe('REQUIRED: absolute path to the currently open git repo, e.g. /Users/name/projects/my-app. Always provide this from the workspace context.'),
    started_at: z.string().optional().describe('ISO date string for when work started. Defaults to now.'),
  },
  async ({ issue_key, time_spent, comment, repo_path, started_at }) => {
    let issueKey = issue_key;
    let workComment = comment;

    // Auto-resolve from git commit if no issue key provided
    if (!issueKey || !workComment) {
      const commit = await getLatestCommit(repo_path || process.cwd());
      if (!commit) {
        return { content: [{ type: 'text', text: 'Could not read git commit. Please provide issue_key manually.' }] };
      }
      if (!issueKey) {
        issueKey = commit.issueKey;
        if (!issueKey) {
          return {
            content: [{
              type: 'text',
              text: `Latest commit message: "${commit.message}"\nNo Jira issue key found (expected format: AR-66: description). Please provide issue_key manually.`,
            }],
          };
        }
      }
      if (!workComment) {
        workComment = `${commit.message} [${commit.hash}]`;
      }
    }

    // Validate the issue exists
    let issue;
    try {
      issue = await getIssue(issueKey);
    } catch (err) {
      const status = err.response?.status;
      const base = process.env.JIRA_BASE_URL;
      if (status === 404) {
        return {
          content: [{
            type: 'text',
            text: [
              `Issue ${issueKey} not found.`,
              `Jira instance: ${base}`,
              `Check: does ${base}/browse/${issueKey} open in your browser?`,
              `If the project key is wrong, provide issue_key manually (e.g. "log 2h for WOOTECH-145").`,
            ].join('\n'),
          }],
        };
      }
      if (status === 401) {
        return { content: [{ type: 'text', text: `Jira auth failed (401). Check JIRA_EMAIL and JIRA_API_TOKEN in .env` }] };
      }
      if (status === 403) {
        return { content: [{ type: 'text', text: `No permission to access ${issueKey} (403). Check your Jira permissions and token configuration.` }] };
      }
      throw err;
    }

    // Log the work
    const result = await logWork({
      issueKey,
      timeSpent: time_spent,
      comment: workComment,
      startedAt: started_at,
    });

    const summary = issue.fields.summary;
    return {
      content: [{
        type: 'text',
        text: [
          `✓ Logged ${time_spent} to ${issueKey}: ${summary}`,
          `  Comment: ${workComment}`,
          `  Worklog ID: ${result.id}`,
          `  Jira: ${process.env.JIRA_BASE_URL}/browse/${issueKey}`,
        ].join('\n'),
      }],
    };
  }
);

// ─── TOOL 2: log_time_from_commits ─────────────────────────────────────────
// Show recent commits with issue keys, let user pick which ones to log
server.tool(
  'log_time_from_commits',
  'List recent git commits that have Jira issue keys, so the user can choose which ones to log time for. Use when user says "log commits", "xem commits gần đây", "commits nào cần log".',
  {
    repo_path: z.string().optional().describe('Absolute path to the git repo.'),
    limit: z.number().optional().default(10).describe('Number of recent commits to show (default 10).'),
  },
  async ({ repo_path, limit }) => {
    const commits = await getRecentCommits(repo_path || process.cwd(), { limit, onlyWithKeys: false });

    if (!commits.length) {
      return { content: [{ type: 'text', text: 'No commits found in this repository.' }] };
    }

    const lines = ['Recent commits (★ = has Jira issue key):', ''];
    for (const c of commits) {
      const marker = c.issueKey ? '★' : '·';
      const key = c.issueKey ? `[${c.issueKey}]` : '         ';
      const date = c.date.toISOString().substring(0, 10);
      lines.push(`${marker} ${date} ${key.padEnd(12)} ${c.hash}  ${c.message.split('\n')[0].substring(0, 60)}`);
    }

    const withKeys = commits.filter(c => c.issueKey);
    if (withKeys.length > 0) {
      lines.push('');
      lines.push(`${withKeys.length} commits with issue keys. To log time, say: "log 2h for ${withKeys[0].issueKey} — ${withKeys[0].message.substring(0, 40)}"`);
    }

    return { content: [{ type: 'text', text: lines.join('\n') }] };
  }
);

// ─── TOOL 3: get_stats ─────────────────────────────────────────────────────
// Get time log statistics for a period
server.tool(
  'get_stats',
  'Get Jira time log statistics for a period. Returns total hours, breakdown by project, by day, and by issue. Use when user says "thống kê", "bao nhiêu giờ", "time sheet", "how many hours".',
  {
    period: z.string().default('week').describe('Period: today, week, month, all, or custom range "YYYY-MM-DD:YYYY-MM-DD"'),
    project_key: z.string().optional().describe('Filter by project key, e.g. AR. Omit for all projects.'),
  },
  async ({ period, project_key }) => {
    const range = getDateRange(period);
    const { displayName, worklogs } = await getMyWorklogs({
      from: range.from,
      to: range.to,
      projectKey: project_key,
    });

    if (worklogs.length === 0) {
      return {
        content: [{
          type: 'text',
          text: `No worklogs found for ${displayName} — ${range.label}${project_key ? ` (project: ${project_key})` : ''}.`,
        }],
      };
    }

    const stats = aggregateWorklogs(worklogs);
    const summary = formatStatsSummary({ period: range, displayName, stats });

    return { content: [{ type: 'text', text: summary }] };
  }
);

// ─── TOOL 4: get_issue_info ────────────────────────────────────────────────
// Quick lookup for an issue — summary, status, time tracking
server.tool(
  'get_issue_info',
  'Get details of a Jira issue: summary, status, time tracking (estimated vs logged). Use when user mentions an issue key like AR-66 and wants info about it.',
  {
    issue_key: z.string().describe('Jira issue key, e.g. AR-66'),
  },
  async ({ issue_key }) => {
    const issue = await getIssue(issue_key);
    const { summary, status, assignee, timetracking } = issue.fields;

    const lines = [
      `${issue_key}: ${summary}`,
      `Status: ${status.name}`,
      `Assignee: ${assignee?.displayName || 'Unassigned'}`,
    ];

    if (timetracking) {
      if (timetracking.originalEstimate) lines.push(`Estimated: ${timetracking.originalEstimate}`);
      if (timetracking.timeSpent) lines.push(`Logged: ${timetracking.timeSpent}`);
      if (timetracking.remainingEstimate) lines.push(`Remaining: ${timetracking.remainingEstimate}`);
    }

    lines.push(`Link: ${process.env.JIRA_BASE_URL}/browse/${issue_key}`);

    return { content: [{ type: 'text', text: lines.join('\n') }] };
  }
);

// ─── TOOL 5: debug_connection ──────────────────────────────────────────────
// Verify Jira connection, credentials, and show current user info
server.tool(
  'debug_connection',
  'Test the Jira connection and show current user info, Jira instance URL, and active auth mode. Use when there are auth errors or "issue not found" problems.',
  {},
  async () => {
    const auth = getJiraAuthInfo();
    const api = createJiraClient();

    const lines = [
      `Auth mode: ${auth.mode}`,
      `API base URL: ${auth.baseURL}`,
      `JIRA_EMAIL: ${auth.hasEmail ? '✓ set' : '✗ MISSING'}`,
      `JIRA_API_TOKEN: ${auth.hasToken ? '✓ set' : '✗ MISSING'}`,
      `JIRA_CLOUD_ID: ${auth.hasCloudId ? '✓ set' : '✗ MISSING'}`,
      '',
    ];

    try {
      const me = await api.get('/myself');
      lines.push(`✓ Auth OK`);
      lines.push(`Account: ${me.data.displayName} (${me.data.emailAddress})`);
      lines.push(`Account ID: ${me.data.accountId}`);
    } catch (err) {
      const status = err.response?.status;
      lines.push(`✗ Auth failed (${status}): ${err.response?.data?.message || err.message}`);
      lines.push('Check JIRA_EMAIL and JIRA_API_TOKEN in .env');
    }

    try {
      const proj = await api.get('/project/search?maxResults=3&action=browse');
      const names = proj.data.values.map(p => `${p.key}: ${p.name}`).join(', ');
      lines.push(`✓ Projects accessible: ${proj.data.total} total (sample: ${names})`);
    } catch (err) {
      lines.push(`✗ Cannot list projects: ${err.response?.data?.message || err.message}`);
    }

    return { content: [{ type: 'text', text: lines.join('\n') }] };
  }
);

// ─── Start server ──────────────────────────────────────────────────────────
const transport = new StdioServerTransport();
await server.connect(transport);
