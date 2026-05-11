import axios from 'axios';

const CLOUD_ID =
  process.env.JIRA_CLOUD_ID || 'ad278a2b-8d7d-4811-a0a5-45ea581f2623';
const JIRA_BASE_URL = (
  process.env.JIRA_BASE_URL || 'https://wootech.atlassian.net'
).replace(/\/$/, '');

function getApiBaseURL({ preferSiteUrl = false } = {}) {
  if (!preferSiteUrl && CLOUD_ID) {
    return `https://api.atlassian.com/ex/jira/${CLOUD_ID}/rest/api/3`;
  }

  return `${JIRA_BASE_URL}/rest/api/3`;
}

export function createJiraClient() {
  const token = process.env.JIRA_API_TOKEN?.trim();
  if (!token) throw new Error('Missing JIRA_API_TOKEN in .env');

  const email = process.env.JIRA_EMAIL?.trim();
  if (email) {
    const basicAuth = Buffer.from(`${email}:${token}`).toString('base64');
    return axios.create({
      baseURL: getApiBaseURL(),
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Basic ${basicAuth}`,
      },
    });
  }

  return axios.create({
    baseURL: getApiBaseURL(),
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
  });
}

export function getJiraAuthInfo() {
  const token = process.env.JIRA_API_TOKEN?.trim();
  const email = process.env.JIRA_EMAIL?.trim();
  return {
    mode: !token ? 'missing' : email ? 'basic' : 'bearer',
    baseURL: getApiBaseURL(),
    hasEmail: Boolean(email),
    hasToken: Boolean(token),
    hasCloudId: Boolean(CLOUD_ID),
    cloudId: CLOUD_ID,
  };
}

export async function logWork({ issueKey, timeSpent, comment, startedAt }) {
  const api = createJiraClient();
  const started = startedAt ? new Date(startedAt) : new Date();

  const pad = (n) => String(n).padStart(2, '0');
  const d = started;
  const offset = -d.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const absOffset = Math.abs(offset);
  const startedStr = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:00.000${sign}${pad(Math.floor(absOffset / 60))}${pad(absOffset % 60)}`;

  const res = await api.post(`/issue/${issueKey}/worklog`, {
    timeSpent,
    started: startedStr,
    comment: {
      type: 'doc',
      version: 1,
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: comment || 'Logged via Cursor MCP' }],
        },
      ],
    },
  });
  return res.data;
}

export async function getIssueWorklogs(issueKey) {
  const api = createJiraClient();

  const worklogs = [];
  let startAt = 0;
  const maxResults = 100;

  while (true) {
    const res = await api.get(`/issue/${issueKey}/worklog`, {
      params: {
        startAt,
        maxResults,
      },
    });

    worklogs.push(...(res.data.worklogs || []));

    const total = res.data.total || 0;
    startAt += maxResults;

    if (startAt >= total) break;
  }

  return worklogs;
}

export async function getIssue(issueKey) {
  const api = createJiraClient();
  const res = await api.get(
    `/issue/${issueKey}?fields=summary,status,assignee,project,timetracking`,
  );
  return res.data;
}

export async function searchIssues(
  jql,
  fields = ['summary', 'status', 'timetracking', 'project'],
) {
  const api = createJiraClient();

  const issues = [];
  let nextPageToken;

  do {
    const res = await api.get('/search/jql', {
      params: {
        jql,
        maxResults: 100,
        fields: fields.join(','),
        ...(nextPageToken ? { nextPageToken } : {}),
      },
    });

    issues.push(...(res.data.issues || []));
    nextPageToken = res.data.nextPageToken;
  } while (nextPageToken);

  return issues;
}

export async function getMyWorklogs({ from, to, projectKey }) {
  const api = createJiraClient();

  const meRes = await api.get('/myself');
  const accountId = meRes.data.accountId;
  const displayName = meRes.data.displayName;

  let jql = `worklogDate >= "${from}" AND worklogDate <= "${to}" AND worklogAuthor = currentUser()`;
  if (projectKey) jql += ` AND project = "${projectKey}"`;
  jql += ' ORDER BY updated DESC';

  const issues = await searchIssues(jql, ['summary', 'project', 'status']);

  const fromTs = new Date(`${from}T00:00:00`).getTime();
  const toTs = new Date(`${to}T23:59:59`).getTime();

  const results = [];

  for (const issue of issues) {
    const worklogs = await getIssueWorklogs(issue.key);
    for (const wl of worklogs) {
      if (wl.author?.accountId !== accountId) continue;
      const wlTs = new Date(wl.started).getTime();
      if (wlTs < fromTs || wlTs > toTs) continue;
      results.push({
        issueKey: issue.key,
        issueSummary: issue.fields.summary,
        project: issue.fields.project?.key,
        projectName: issue.fields.project?.name,
        timeSpentSeconds: wl.timeSpentSeconds,
        timeSpent: wl.timeSpent,
        comment: extractComment(wl.comment),
        started: wl.started,
        id: wl.id,
      });
    }
  }

  return { accountId, displayName, worklogs: results };
}

function extractComment(commentDoc) {
  try {
    if (!commentDoc?.content) return '';
    return commentDoc.content
      .flatMap((b) => b.content || [])
      .filter((n) => n.type === 'text')
      .map((n) => n.text)
      .join(' ');
  } catch {
    return '';
  }
}

export function formatSeconds(s) {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0 && m > 0) return `${h}h ${m}m`;
  if (h > 0) return `${h}h`;
  return `${m}m`;
}

export { JIRA_BASE_URL };
