import {
  startOfDay, endOfDay,
  startOfWeek, endOfWeek,
  startOfMonth, endOfMonth,
  format,
} from 'date-fns';

// Returns { from, to } date strings for a given period
export function getDateRange(period, referenceDate = new Date()) {
  const ref = new Date(referenceDate);

  switch (period) {
    case 'today':
    case 'day':
      return {
        from: format(startOfDay(ref), 'yyyy-MM-dd'),
        to: format(endOfDay(ref), 'yyyy-MM-dd'),
        label: `Today (${format(ref, 'dd MMM yyyy')})`,
      };

    case 'week':
    case 'this_week':
      return {
        from: format(startOfWeek(ref, { weekStartsOn: 1 }), 'yyyy-MM-dd'),
        to: format(endOfWeek(ref, { weekStartsOn: 1 }), 'yyyy-MM-dd'),
        label: `This week (${format(startOfWeek(ref, { weekStartsOn: 1 }), 'dd MMM')} – ${format(endOfWeek(ref, { weekStartsOn: 1 }), 'dd MMM yyyy')})`,
      };

    case 'month':
    case 'this_month':
      return {
        from: format(startOfMonth(ref), 'yyyy-MM-dd'),
        to: format(endOfMonth(ref), 'yyyy-MM-dd'),
        label: `This month (${format(ref, 'MMMM yyyy')})`,
      };

    case 'all':
      return {
        from: '2020-01-01',
        to: format(endOfDay(ref), 'yyyy-MM-dd'),
        label: 'All time',
      };

    default:
      // Allow explicit range: "2024-01-01:2024-01-31"
      if (period.includes(':')) {
        const [from, to] = period.split(':');
        return { from, to, label: `${from} to ${to}` };
      }
      throw new Error(`Unknown period: "${period}". Use: today, week, month, all, or "YYYY-MM-DD:YYYY-MM-DD"`);
  }
}

// Aggregate worklogs into summary
export function aggregateWorklogs(worklogs) {
  const totalSeconds = worklogs.reduce((sum, w) => sum + w.timeSpentSeconds, 0);

  // Group by project
  const byProject = {};
  for (const wl of worklogs) {
    const key = wl.project || 'Unknown';
    if (!byProject[key]) {
      byProject[key] = { project: key, projectName: wl.projectName || key, seconds: 0, entries: 0 };
    }
    byProject[key].seconds += wl.timeSpentSeconds;
    byProject[key].entries += 1;
  }

  // Group by day
  const byDay = {};
  for (const wl of worklogs) {
    const day = wl.started.substring(0, 10);
    if (!byDay[day]) byDay[day] = 0;
    byDay[day] += wl.timeSpentSeconds;
  }

  // Group by issue
  const byIssue = {};
  for (const wl of worklogs) {
    if (!byIssue[wl.issueKey]) {
      byIssue[wl.issueKey] = { issueKey: wl.issueKey, summary: wl.issueSummary, seconds: 0, entries: 0 };
    }
    byIssue[wl.issueKey].seconds += wl.timeSpentSeconds;
    byIssue[wl.issueKey].entries += 1;
  }

  return {
    totalSeconds,
    totalFormatted: formatSeconds(totalSeconds),
    totalEntries: worklogs.length,
    byProject: Object.values(byProject).sort((a, b) => b.seconds - a.seconds),
    byDay: Object.entries(byDay)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, seconds]) => ({ date, seconds, formatted: formatSeconds(seconds) })),
    byIssue: Object.values(byIssue).sort((a, b) => b.seconds - a.seconds),
  };
}

export function formatSeconds(s) {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0 && m > 0) return `${h}h ${m}m`;
  if (h > 0) return `${h}h`;
  return `${m}m`;
}

// Format a stats summary as readable text for the agent to present
export function formatStatsSummary({ period, displayName, stats }) {
  const lines = [];
  lines.push(`Time log stats for ${displayName} — ${period.label}`);
  lines.push(`Total: ${stats.totalFormatted} across ${stats.totalEntries} entries`);
  lines.push('');

  if (stats.byProject.length > 0) {
    lines.push('By project:');
    for (const p of stats.byProject) {
      lines.push(`  ${p.project} (${p.projectName}): ${formatSeconds(p.seconds)} — ${p.entries} entries`);
    }
    lines.push('');
  }

  if (stats.byDay.length > 0) {
    lines.push('By day:');
    for (const d of stats.byDay) {
      lines.push(`  ${d.date}: ${d.formatted}`);
    }
    lines.push('');
  }

  if (stats.byIssue.length > 0) {
    lines.push('By issue:');
    for (const i of stats.byIssue) {
      lines.push(`  ${i.issueKey}: ${formatSeconds(i.seconds)} — ${i.summary}`);
    }
  }

  return lines.join('\n');
}
