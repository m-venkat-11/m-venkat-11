#!/usr/bin/env node
/**
 * Dynamically generates GitHub profile SVGs and tracks contribution map sync state
 * using live GitHub GraphQL and REST APIs without requiring external third-party cards
 * or multi-repo PAT secrets.
 */

import fs from "node:fs";
import path from "node:path";

const USERNAME =
  process.env.GITHUB_REPOSITORY_OWNER ||
  process.env.GITHUB_USER ||
  "m-venkat-11";
const REPO_FULL =
  process.env.GITHUB_REPOSITORY || `${USERNAME}/${USERNAME}`;
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";

const LANG_COLORS = {
  TypeScript: "#3178c6",
  JavaScript: "#f1e05a",
  CSS: "#663399",
  HTML: "#e34c26",
  Kotlin: "#A97BFF",
  Python: "#3572A5",
  PowerShell: "#3b82f6",
  "C#": "#178600",
  C: "#555555",
  "C++": "#f34b7d",
  Java: "#b07219",
  Go: "#00ADD8",
  Rust: "#dea584",
  Shell: "#89e051",
  Dockerfile: "#384d54",
  Batchfile: "#C1F12E",
  VBScript: "#15dcdc",
};

const MONTHS_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function escapeXml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function truncateText(text, maxLen) {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, Math.max(1, maxLen - 1))}…`;
}

function formatDateLabel(isoDate, currentYear, includeYearIfDiff = true) {
  const [yStr, mStr, dStr] = isoDate.split("-");
  const y = Number(yStr);
  const m = MONTHS_SHORT[Number(mStr) - 1] || "Jan";
  const d = Number(dStr);
  if (includeYearIfDiff && y !== currentYear) {
    return `${d} ${m} ${y}`;
  }
  return `${d} ${m}`;
}

function formatDateRange(startIso, endIso, currentYear) {
  if (!startIso || !endIso || startIso === endIso) {
    return formatDateLabel(endIso || startIso, currentYear, true);
  }
  const sYear = Number(startIso.slice(0, 4));
  const eYear = Number(endIso.slice(0, 4));
  const includeStartYear = sYear !== currentYear || sYear !== eYear;
  const includeEndYear = eYear !== currentYear;
  return `${formatDateLabel(startIso, currentYear, includeStartYear)} - ${formatDateLabel(endIso, currentYear, includeEndYear)}`;
}

function getHeaders(isJson = true) {
  const headers = {
    "User-Agent": "m-venkat-11-profile-updater",
    Accept: isJson
      ? "application/vnd.github+json"
      : "application/vnd.github.raw+json",
  };
  if (TOKEN) {
    headers.Authorization = `Bearer ${TOKEN}`;
  }
  return headers;
}

async function fetchJson(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: { ...getHeaders(true), ...(options.headers || {}) },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status} for ${url}: ${body.slice(0, 300)}`);
  }
  return res.json();
}

async function fetchGraphQL(query) {
  const data = await fetchJson("https://api.github.com/graphql", {
    method: "POST",
    body: JSON.stringify({ query }),
  });
  if (data.errors?.length) {
    throw new Error(`GraphQL errors: ${JSON.stringify(data.errors)}`);
  }
  return data.data;
}

async function fetchContributionData(username) {
  const now = new Date();
  const todayUtc = now.toISOString().slice(0, 10);
  const currentYear = now.getUTCFullYear();

  const baseQuery = `
    query {
      user(login: "${username}") {
        createdAt
        contributionsCollection {
          totalCommitContributions
          totalIssueContributions
          totalPullRequestContributions
          totalPullRequestReviewContributions
          contributionCalendar {
            totalContributions
            weeks {
              contributionDays {
                date
                contributionCount
              }
            }
          }
        }
      }
    }
  `;

  const baseData = await fetchGraphQL(baseQuery);
  const user = baseData.user;
  if (!user) throw new Error(`User "${username}" not found via GraphQL`);

  const createdYear = new Date(user.createdAt).getUTCFullYear();
  const yearAliases = [];
  for (let yr = createdYear; yr <= currentYear; yr++) {
    yearAliases.push(`
      y${yr}: contributionsCollection(
        from: "${yr}-01-01T00:00:00Z",
        to: "${yr}-12-31T23:59:59Z"
      ) {
        contributionCalendar {
          totalContributions
          weeks {
            contributionDays {
              date
              contributionCount
            }
          }
        }
      }
    `);
  }

  const allYearsData = await fetchGraphQL(
    `query { user(login: "${username}") { ${yearAliases.join("\n")} } }`
  );

  // Deduplicate days cleanly across year boundaries (e.g., Dec 31 -> Jan 1).
  const dayMap = new Map();
  for (let yr = createdYear; yr <= currentYear; yr++) {
    const col = allYearsData.user[`y${yr}`];
    if (!col?.contributionCalendar?.weeks) continue;
    for (const week of col.contributionCalendar.weeks) {
      for (const day of week.contributionDays) {
        if (day.date <= todayUtc) {
          const prev = dayMap.get(day.date) || 0;
          dayMap.set(day.date, Math.max(prev, day.contributionCount));
        }
      }
    }
  }

  const sortedDates = Array.from(dayMap.keys()).sort();
  let allTimeContribs = 0;
  let firstActiveDate = null;

  for (const dt of sortedDates) {
    const count = dayMap.get(dt) || 0;
    allTimeContribs += count;
    if (!firstActiveDate && count > 0) {
      firstActiveDate = dt;
    }
  }

  // Longest streak across all history up to todayUtc
  let longestStreak = 0;
  let longestStart = null;
  let longestEnd = null;
  let runLen = 0;
  let runStart = null;

  for (const dt of sortedDates) {
    const count = dayMap.get(dt) || 0;
    if (count > 0) {
      if (runLen === 0) runStart = dt;
      runLen += 1;
      if (runLen >= longestStreak) {
        longestStreak = runLen;
        longestStart = runStart;
        longestEnd = dt;
      }
    } else {
      runLen = 0;
      runStart = null;
    }
  }

  // Current streak: alive if committed today OR committed yesterday (pending today)
  const yesterdayDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1));
  const yesterdayUtc = yesterdayDate.toISOString().slice(0, 10);

  let currentStreak = 0;
  let currentStart = todayUtc;
  let currentEnd = todayUtc;

  const todayCount = dayMap.get(todayUtc) || 0;
  const yesterdayCount = dayMap.get(yesterdayUtc) || 0;

  if (todayCount > 0 || yesterdayCount > 0) {
    let cursor = new Date(
      todayCount > 0
        ? Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
        : Date.UTC(
            yesterdayDate.getUTCFullYear(),
            yesterdayDate.getUTCMonth(),
            yesterdayDate.getUTCDate()
          )
    );
    currentEnd = cursor.toISOString().slice(0, 10);
    while (true) {
      const iso = cursor.toISOString().slice(0, 10);
      if ((dayMap.get(iso) || 0) > 0) {
        currentStreak += 1;
        currentStart = iso;
        cursor = new Date(cursor.getTime() - 86400000);
      } else {
        break;
      }
    }
  }

  // Rolling 12-month calendar metrics + current month + last 30 days
  const rollingDays = [];
  for (const week of user.contributionsCollection.contributionCalendar.weeks) {
    for (const day of week.contributionDays) {
      if (day.date <= todayUtc) {
        rollingDays.push(day);
      }
    }
  }
  const activeDaysLastYear = rollingDays.filter((d) => d.contributionCount > 0).length;
  const currentMonthPrefix = todayUtc.slice(0, 7);
  let currentMonthContribs = 0;
  for (const [dt, c] of dayMap.entries()) {
    if (dt.startsWith(currentMonthPrefix)) {
      currentMonthContribs += c;
    }
  }

  const last30Days = [];
  for (let i = 29; i >= 0; i--) {
    const dt = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    last30Days.push({ date: dt, count: dayMap.get(dt) || 0 });
  }

  return {
    todayUtc,
    currentYear,
    createdYear,
    firstActiveDate: firstActiveDate || user.createdAt.slice(0, 10),
    allTimeContribs,
    rollingYearContribs:
      user.contributionsCollection.contributionCalendar.totalContributions,
    rollingCommitContribs:
      user.contributionsCollection.totalCommitContributions,
    activeDaysLastYear,
    currentMonthLabel: MONTHS_SHORT[Number(todayUtc.slice(5, 7)) - 1],
    currentMonthContribs,
    currentStreak,
    currentStart,
    currentEnd,
    longestStreak,
    longestStart: longestStart || todayUtc,
    longestEnd: longestEnd || todayUtc,
    last30Days,
    rollingDays,
  };
}

async function fetchPublicReposAndLanguages(username) {
  // Fetch all pages of owned public repositories via REST API (works with GITHUB_TOKEN without multi-repo PAT)
  const allRepos = [];
  let page = 1;
  while (true) {
    const batch = await fetchJson(
      `https://api.github.com/users/${username}/repos?type=owner&per_page=100&sort=pushed&page=${page}`
    );
    if (!Array.isArray(batch) || batch.length === 0) break;
    allRepos.push(...batch);
    if (batch.length < 100) break;
    page += 1;
  }

  const ownedPublicRepos = allRepos.filter((r) => !r.fork && !r.private);
  const langTotals = new Map();
  let langRepoCount = 0;

  await Promise.all(
    ownedPublicRepos.map(async (repo) => {
      try {
        const langs = await fetchJson(repo.languages_url);
        const entries = Object.entries(langs || {});
        if (entries.length > 0) langRepoCount += 1;
        for (const [lang, bytes] of entries) {
          langTotals.set(lang, (langTotals.get(lang) || 0) + Number(bytes || 0));
        }
      } catch {
        // Fallback to primary language if individual language endpoint throttles
        if (repo.language) {
          langTotals.set(repo.language, (langTotals.get(repo.language) || 0) + 1);
        }
      }
    })
  );

  const sortedLangs = Array.from(langTotals.entries())
    .sort((a, b) => b[1] - a[1]);
  const totalBytes = sortedLangs.reduce((sum, [, b]) => sum + b, 0);

  const topLangs = sortedLangs.slice(0, 8).map(([name, bytes]) => ({
    name,
    bytes,
    pct: totalBytes > 0 ? (bytes / totalBytes) * 100 : 0,
    color: LANG_COLORS[name] || "#00d4ff",
  }));

  const liveDeployCount = ownedPublicRepos.filter(
    (r) => typeof r.homepage === "string" && r.homepage.trim().length > 0
  ).length;
  const totalStars = ownedPublicRepos.reduce(
    (sum, r) => sum + (r.stargazers_count || 0),
    0
  );
  const totalSizeKB = ownedPublicRepos.reduce((sum, r) => sum + (r.size || 0), 0);

  // Pick most recently pushed coding project (excluding the profile README repo itself if another exists)
  const sortedByPush = [...ownedPublicRepos].sort(
    (a, b) => new Date(b.pushed_at) - new Date(a.pushed_at)
  );
  const latestCodeRepo =
    sortedByPush.find((r) => r.name.toLowerCase() !== username.toLowerCase()) ||
    sortedByPush[0] || { name: username, pushed_at: new Date().toISOString() };

  return {
    repoCount: ownedPublicRepos.length,
    liveDeployCount,
    totalStars,
    totalSizeMB: (totalSizeKB / 1024).toFixed(1),
    latestRepoName: latestCodeRepo.name,
    latestRepoPushedDate: (latestCodeRepo.pushed_at || "").slice(0, 10),
    langRepoCount,
    topLangs,
  };
}

function renderStreakSvg(stats) {
  const totalRange = `${formatDateLabel(stats.firstActiveDate, stats.currentYear, true)} - Present`;
  const currRange = formatDateRange(
    stats.currentStart,
    stats.currentEnd,
    stats.currentYear
  );
  const longRange = formatDateRange(
    stats.longestStart,
    stats.longestEnd,
    stats.currentYear
  );

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 495 195" width="495px" height="195px" direction="ltr">
  <defs>
    <clipPath id="outer_rectangle">
      <rect width="495" height="195" rx="6"/>
    </clipPath>
    <mask id="mask_out_ring_behind_fire">
      <rect width="495" height="195" fill="white"/>
      <ellipse id="mask-ellipse" cx="247.5" cy="32" rx="13" ry="18" fill="black"/>
    </mask>
    <linearGradient id="streakCardBg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0a0e27"/>
      <stop offset="100%" stop-color="#0f172a"/>
    </linearGradient>
  </defs>
  <g clip-path="url(#outer_rectangle)">
    <rect fill="url(#streakCardBg)" stroke="#00d4ff" stroke-width="1.2" stroke-opacity="0.35" rx="6" x="0.5" y="0.5" width="494" height="194"/>
    <line x1="165" y1="28" x2="165" y2="170" stroke="#00d4ff" stroke-opacity="0.25" stroke-width="1"/>
    <line x1="330" y1="28" x2="330" y2="170" stroke="#00d4ff" stroke-opacity="0.25" stroke-width="1"/>

    <!-- Total Contributions -->
    <g transform="translate(82.5, 48)">
      <text x="0" y="32" text-anchor="middle" fill="#FEFEFE" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="700" font-size="28px">${stats.allTimeContribs}</text>
    </g>
    <g transform="translate(82.5, 84)">
      <text x="0" y="32" text-anchor="middle" fill="#00d4ff" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="600" font-size="14px">Total Contributions</text>
    </g>
    <g transform="translate(82.5, 114)">
      <text x="0" y="32" text-anchor="middle" fill="#94a3b8" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="400" font-size="12px">${escapeXml(totalRange)}</text>
    </g>

    <!-- Current Streak -->
    <g mask="url(#mask_out_ring_behind_fire)">
      <circle cx="247.5" cy="71" r="40" fill="none" stroke="#00d4ff" stroke-width="5"/>
    </g>
    <g transform="translate(247.5, 19.5)">
      <path d="M 1.5 0.67 C 1.5 0.67 2.24 3.32 2.24 5.47 C 2.24 7.53 0.89 9.2 -1.17 9.2 C -3.23 9.2 -4.79 7.53 -4.79 5.47 L -4.76 5.11 C -6.78 7.51 -8 10.62 -8 13.99 C -8 18.41 -4.42 22 0 22 C 4.42 22 8 18.41 8 13.99 C 8 8.6 5.41 3.79 1.5 0.67 Z M -0.29 19 C -2.07 19 -3.51 17.6 -3.51 15.86 C -3.51 14.24 -2.46 13.1 -0.7 12.74 C 1.07 12.38 2.9 11.53 3.92 10.16 C 4.31 11.45 4.51 12.81 4.51 14.2 C 4.51 16.85 2.36 19 -0.29 19 Z" fill="#ff6b35"/>
    </g>
    <g transform="translate(247.5, 48)">
      <text x="0" y="32" text-anchor="middle" fill="#FEFEFE" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="700" font-size="28px">${stats.currentStreak}</text>
    </g>
    <g transform="translate(247.5, 108)">
      <text x="0" y="32" text-anchor="middle" fill="#00d4ff" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="700" font-size="14px">Current Streak</text>
    </g>
    <g transform="translate(247.5, 145)">
      <text x="0" y="21" text-anchor="middle" fill="#94a3b8" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="400" font-size="12px">${escapeXml(currRange)}</text>
    </g>

    <!-- Longest Streak -->
    <g transform="translate(412.5, 48)">
      <text x="0" y="32" text-anchor="middle" fill="#FEFEFE" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="700" font-size="28px">${stats.longestStreak}</text>
    </g>
    <g transform="translate(412.5, 84)">
      <text x="0" y="32" text-anchor="middle" fill="#00d4ff" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="600" font-size="14px">Longest Streak</text>
    </g>
    <g transform="translate(412.5, 114)">
      <text x="0" y="32" text-anchor="middle" fill="#94a3b8" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="400" font-size="12px">${escapeXml(longRange)}</text>
    </g>
  </g>
</svg>
`;
}

function renderHighlightsSvg(stats, repoMeta) {
  const repoLabel =
    repoMeta.repoCount >= 100
      ? `⚡ ${repoMeta.repoCount} Repos`
      : `⚡ ${repoMeta.repoCount} Repositories`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 495 195" width="495px" height="195px">
  <defs>
    <clipPath id="highlight_rect">
      <rect width="495" height="195" rx="6"/>
    </clipPath>
    <linearGradient id="headerGrad" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#00d4ff"/>
      <stop offset="100%" stop-color="#00ff88"/>
    </linearGradient>
    <linearGradient id="cardBg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0a0e27"/>
      <stop offset="100%" stop-color="#0f172a"/>
    </linearGradient>
  </defs>

  <g clip-path="url(#highlight_rect)">
    <rect width="494" height="194" x="0.5" y="0.5" rx="6" fill="url(#cardBg)" stroke="#00d4ff" stroke-width="1.2" stroke-opacity="0.35"/>

    <g transform="translate(20, 26)">
      <circle cx="6" cy="-4" r="3.5" fill="#00d4ff"/>
      <text x="18" y="0" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="700" font-size="13.5px" fill="url(#headerGrad)" letter-spacing="1">
        ENGINEERING HIGHLIGHTS &amp; DOMAINS
      </text>
      <line x1="0" y1="10" x2="455" y2="10" stroke="#00d4ff" stroke-opacity="0.25" stroke-width="1"/>
    </g>

    <g transform="translate(20, 58)">
      <text x="0" y="0" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="700" font-size="12.5px" fill="#ffffff">
        🚀 Production Systems
      </text>
      <text x="155" y="0" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="500" font-size="12px" fill="#94a3b8">
        V-Vision (GDB C11) • PathWise • OmniPulse
      </text>
    </g>

    <g transform="translate(20, 88)">
      <text x="0" y="0" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="700" font-size="12.5px" fill="#ffffff">
        🏆 Hackathons &amp; R&amp;D
      </text>
      <text x="155" y="0" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="500" font-size="12px" fill="#94a3b8">
        Smart India Hackathon (SIH '24) • Samartha
      </text>
    </g>

    <g transform="translate(20, 118)">
      <text x="0" y="0" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="700" font-size="12.5px" fill="#ffffff">
        🧠 Core Speciality
      </text>
      <text x="155" y="0" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="500" font-size="12px" fill="#94a3b8">
        Full-Stack Systems, Low-Latency C, AI Workflows
      </text>
    </g>

    <g transform="translate(20, 142)">
      <line x1="0" y1="0" x2="455" y2="0" stroke="#ffffff" stroke-opacity="0.1" stroke-width="1"/>

      <g transform="translate(0, 12)">
        <rect width="108" height="24" rx="4" fill="#00d4ff" fill-opacity="0.12" stroke="#00d4ff" stroke-width="0.9" stroke-opacity="0.5"/>
        <text x="54" y="15.5" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="700" font-size="11px" fill="#00d4ff" text-anchor="middle">${escapeXml(repoLabel)}</text>
      </g>

      <g transform="translate(116, 12)">
        <rect width="112" height="24" rx="4" fill="#00ff88" fill-opacity="0.12" stroke="#00ff88" stroke-width="0.9" stroke-opacity="0.5"/>
        <text x="56" y="15.5" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="700" font-size="11px" fill="#00ff88" text-anchor="middle">📈 ${stats.allTimeContribs} Contribs</text>
      </g>

      <g transform="translate(236, 12)">
        <rect width="111" height="24" rx="4" fill="#38bdf8" fill-opacity="0.12" stroke="#38bdf8" stroke-width="0.9" stroke-opacity="0.5"/>
        <text x="55.5" y="15.5" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="700" font-size="11px" fill="#38bdf8" text-anchor="middle">🌐 ${repoMeta.liveDeployCount} Live Deploys</text>
      </g>

      <g transform="translate(355, 12)">
        <rect width="100" height="24" rx="4" fill="#ff6b35" fill-opacity="0.12" stroke="#ff6b35" stroke-width="0.9" stroke-opacity="0.5"/>
        <text x="50" y="15.5" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="700" font-size="11px" fill="#ff6b35" text-anchor="middle">💼 Open to Roles</text>
      </g>
    </g>
  </g>
</svg>
`;
}

function renderStatsSvg(username, stats, repoMeta) {
  const max30 = Math.max(1, ...stats.last30Days.map((d) => d.count));
  const last30Total = stats.last30Days.reduce((s, d) => s + d.count, 0);

  const bars = stats.last30Days
    .map((d, idx) => {
      const x = 66 + idx * 9;
      const barH = d.count === 0 ? 4 : Math.max(6, Math.round((d.count / max30) * 22));
      const y = 24 - barH;
      const fill =
        d.count === 0
          ? "#1e293b"
          : d.count >= max30 * 0.66
            ? "#00ff88"
            : d.count >= max30 * 0.25
              ? "#00d4ff"
              : "#0ea5e9";
      return `<rect x="${x}" y="${y}" width="6" height="${barH}" rx="2" fill="${fill}"><title>${d.date}: ${d.count}</title></rect>`;
    })
    .join("");

  const latestShortDate = repoMeta.latestRepoPushedDate
    ? formatDateLabel(repoMeta.latestRepoPushedDate, stats.currentYear, true)
    : "";

  const tiles = [
    {
      x: 0,
      y: 0,
      title: "ALL-TIME CONTRIBS",
      value: `${stats.allTimeContribs}`,
      sub: `Since ${stats.createdYear}`,
      color: "#00d4ff",
    },
    {
      x: 154,
      y: 0,
      title: "LAST 12 MONTHS",
      value: `${stats.rollingYearContribs}`,
      sub: `${stats.rollingCommitContribs} commits`,
      color: "#00ff88",
    },
    {
      x: 308,
      y: 0,
      title: "PUBLIC REPOS",
      value: `${repoMeta.repoCount}`,
      sub: `${repoMeta.liveDeployCount} live deploys`,
      color: "#38bdf8",
    },
    {
      x: 0,
      y: 54,
      title: `${stats.currentMonthLabel.toUpperCase()} ACTIVITY`,
      value: `${stats.currentMonthContribs}`,
      sub: `${stats.activeDaysLastYear}d active/yr`,
      color: "#ff6b35",
    },
    {
      x: 154,
      y: 54,
      title: latestShortDate
        ? `LATEST • ${latestShortDate.toUpperCase()}`
        : "LATEST ACTIVE",
      value: truncateText(repoMeta.latestRepoName, 18),
      sub: "",
      color: "#a78bfa",
      smallVal: true,
    },
    {
      x: 308,
      y: 54,
      title: "CODE FOOTPRINT",
      value: `${repoMeta.totalSizeMB} MB`,
      sub: `${repoMeta.langRepoCount} code repos`,
      color: "#facc15",
      smallVal: true,
    },
  ];

  const tilesSvg = tiles
    .map(
      (t) => `
      <g transform="translate(${t.x}, ${t.y})">
        <rect width="147" height="46" rx="5" fill="#111827" fill-opacity="0.72" stroke="${t.color}" stroke-width="0.7" stroke-opacity="0.35"/>
        <circle cx="11" cy="14" r="3" fill="${t.color}"/>
        <text x="19" y="17" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="700" font-size="9.5px" fill="#94a3b8" letter-spacing="0.4">${escapeXml(t.title)}</text>
        <text x="10" y="36" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="700" font-size="${t.smallVal ? "12.5px" : "15px"}" fill="#ffffff">${escapeXml(t.value)}</text>
        ${t.sub ? `<text x="137" y="36" text-anchor="end" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="500" font-size="10px" fill="${t.color}">${escapeXml(t.sub)}</text>` : ""}
      </g>`
    )
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 495 215" width="495px" height="215px">
  <defs>
    <clipPath id="statsClip">
      <rect width="495" height="215" rx="6"/>
    </clipPath>
    <linearGradient id="statsHeaderGrad" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#00d4ff"/>
      <stop offset="100%" stop-color="#00ff88"/>
    </linearGradient>
    <linearGradient id="statsCardBg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0a0e27"/>
      <stop offset="100%" stop-color="#0f172a"/>
    </linearGradient>
  </defs>
  <g clip-path="url(#statsClip)">
    <rect width="494" height="214" x="0.5" y="0.5" rx="6" fill="url(#statsCardBg)" stroke="#00d4ff" stroke-width="1.2" stroke-opacity="0.35"/>

    <g transform="translate(20, 26)">
      <circle cx="6" cy="-4" r="3.5" fill="#00d4ff"/>
      <text x="18" y="0" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="700" font-size="13.5px" fill="url(#statsHeaderGrad)" letter-spacing="1">
        GITHUB ACTIVITY &amp; METRICS
      </text>
      <text x="455" y="0" text-anchor="end" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="500" font-size="11px" fill="#64748b">@${escapeXml(username)}</text>
      <line x1="0" y1="10" x2="455" y2="10" stroke="#00d4ff" stroke-opacity="0.25" stroke-width="1"/>
    </g>

    <g transform="translate(20, 48)">
      ${tilesSvg}
    </g>

    <g transform="translate(20, 160)">
      <line x1="0" y1="0" x2="455" y2="0" stroke="#ffffff" stroke-opacity="0.1" stroke-width="1"/>
      <text x="0" y="34" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="600" font-size="11px" fill="#94a3b8">30d Pulse</text>
      <g transform="translate(0, 14)">
        ${bars}
      </g>
      <text x="455" y="34" text-anchor="end" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="600" font-size="11.5px" fill="#94a3b8">
        <tspan fill="#00ff88" font-weight="700">${last30Total}</tspan> contribs
      </text>
    </g>
  </g>
</svg>
`;
}

function renderTopLanguagesSvg(repoMeta) {
  const langs = repoMeta.topLangs;
  const barWidth = 455;
  const topSum = langs.reduce((s, l) => s + l.pct, 0) || 1;

  let curX = 0;
  const segments = langs
    .map((l, idx) => {
      const w =
        idx === langs.length - 1
          ? Math.max(0, barWidth - curX)
          : (l.pct / topSum) * barWidth;
      const rect = `<rect x="${curX.toFixed(2)}" y="0" width="${w.toFixed(2)}" height="11" fill="${l.color}"/>`;
      curX += w;
      return rect;
    })
    .join("");

  const legendItems = langs
    .map((l, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const x = col * 238;
      const y = row * 29;
      return `
      <g transform="translate(${x}, ${y})">
        <circle cx="5" cy="-4" r="4.5" fill="${l.color}"/>
        <text x="17" y="0" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="600" font-size="12.5px" fill="#e2e8f0">${escapeXml(l.name)}</text>
        <text x="217" y="0" text-anchor="end" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="700" font-size="12px" fill="#94a3b8">${l.pct.toFixed(1)}%</text>
      </g>`;
    })
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 495 215" width="495px" height="215px">
  <defs>
    <clipPath id="langClip">
      <rect width="495" height="215" rx="6"/>
    </clipPath>
    <clipPath id="barClip">
      <rect x="0" y="0" width="455" height="11" rx="5.5"/>
    </clipPath>
    <linearGradient id="langHeaderGrad" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#00d4ff"/>
      <stop offset="100%" stop-color="#00ff88"/>
    </linearGradient>
    <linearGradient id="langCardBg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0a0e27"/>
      <stop offset="100%" stop-color="#0f172a"/>
    </linearGradient>
  </defs>
  <g clip-path="url(#langClip)">
    <rect width="494" height="214" x="0.5" y="0.5" rx="6" fill="url(#langCardBg)" stroke="#00d4ff" stroke-width="1.2" stroke-opacity="0.35"/>

    <g transform="translate(20, 26)">
      <circle cx="6" cy="-4" r="3.5" fill="#00ff88"/>
      <text x="18" y="0" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="700" font-size="13.5px" fill="url(#langHeaderGrad)" letter-spacing="1">
        MOST USED LANGUAGES
      </text>
      <text x="455" y="0" text-anchor="end" font-family="'Segoe UI', Ubuntu, sans-serif" font-weight="500" font-size="11px" fill="#64748b">${repoMeta.langRepoCount} Repos Analyzed</text>
      <line x1="0" y1="10" x2="455" y2="10" stroke="#00d4ff" stroke-opacity="0.25" stroke-width="1"/>
    </g>

    <g transform="translate(20, 56)" clip-path="url(#barClip)">
      <rect width="455" height="11" fill="#1e293b"/>
      ${segments}
    </g>

    <g transform="translate(20, 96)">
      ${legendItems}
    </g>
  </g>
</svg>
`;
}

async function checkMapSync(mapName, writeStatePath) {
  const stats = await fetchContributionData(USERNAME);
  const tailDays = stats.rollingDays
    .slice(-14)
    .map((d) => `${d.date}:${d.contributionCount}`)
    .join(",");
  const signature = `${stats.todayUtc}|${stats.rollingYearContribs}|${tailDays}`;

  if (writeStatePath) {
    fs.mkdirSync(path.dirname(writeStatePath), { recursive: true });
    fs.writeFileSync(writeStatePath, `${signature}\n`, "utf8");
    console.log(`Wrote map state to ${writeStatePath}: ${signature}`);
    return;
  }

  let remoteSignature = "";
  try {
    const fileData = await fetchJson(
      `https://api.github.com/repos/${REPO_FULL}/contents/.sync-${mapName}.txt?ref=output`
    );
    remoteSignature = Buffer.from(
      fileData.content.replace(/\s+/g, ""),
      "base64"
    )
      .toString("utf8")
      .trim();
  } catch {
    remoteSignature = "";
  }

  const eventName = process.env.GITHUB_EVENT_NAME || "";
  const forceRun =
    eventName === "workflow_dispatch" || eventName === "push";
  const shouldRun = forceRun || remoteSignature !== signature;

  console.log(
    `Map=${mapName} event=${eventName} remote="${remoteSignature}" current="${signature}" should_run=${shouldRun}`
  );

  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(
      process.env.GITHUB_OUTPUT,
      `should_run=${shouldRun}\nsignature=${signature}\n`,
      "utf8"
    );
  }
}

async function main() {
  const args = process.argv.slice(2);
  const checkMapArg = args.find((a) => a.startsWith("--check-map="));
  const writeStateArg = args.find((a) => a.startsWith("--write-state="));

  if (checkMapArg) {
    const mapName = checkMapArg.split("=")[1];
    const writePath = writeStateArg ? writeStateArg.split("=")[1] : null;
    await checkMapSync(mapName, writePath);
    return;
  }

  const targetArg = args.find((a) => a.startsWith("--target="));
  const target = targetArg ? targetArg.split("=")[1] : "all";

  const stats = await fetchContributionData(USERNAME);

  if (target === "streak" || target === "all") {
    fs.writeFileSync("github-streak-stats.svg", renderStreakSvg(stats), "utf8");
    console.log(
      `Updated github-streak-stats.svg (allTime=${stats.allTimeContribs}, currentStreak=${stats.currentStreak}, longestStreak=${stats.longestStreak})`
    );
  }

  if (target === "stats" || target === "all") {
    const repoMeta = await fetchPublicReposAndLanguages(USERNAME);
    fs.writeFileSync(
      "developer-highlights.svg",
      renderHighlightsSvg(stats, repoMeta),
      "utf8"
    );
    fs.writeFileSync(
      "github-stats.svg",
      renderStatsSvg(USERNAME, stats, repoMeta),
      "utf8"
    );
    fs.writeFileSync(
      "top-languages.svg",
      renderTopLanguagesSvg(repoMeta),
      "utf8"
    );
    console.log(
      `Updated developer-highlights.svg, github-stats.svg, top-languages.svg (repos=${repoMeta.repoCount}, live=${repoMeta.liveDeployCount}, topLang=${repoMeta.topLangs[0]?.name || "none"})`
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
