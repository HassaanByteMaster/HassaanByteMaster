// Reads public GitHub data for the username in config.json and saves it to profile/data/github.json.
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const here = new URL('./', import.meta.url);
const config = JSON.parse(await readFile(new URL('config.json', here), 'utf8'));
const token = process.env.GITHUB_TOKEN;

if (!token) {
  console.log('No GITHUB_TOKEN set, so nothing was fetched. The cards will use sample data.');
  process.exit(0);
}

async function query(text, variables) {
  const response = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      authorization: `bearer ${token}`,
      'content-type': 'application/json',
      'user-agent': 'profile-cards',
    },
    body: JSON.stringify({ query: text, variables }),
  });
  const body = await response.text();
  if (!response.ok) throw new Error(`GitHub answered ${response.status}: ${body.slice(0, 300)}`);
  const json = JSON.parse(body);
  if (json.errors) throw new Error(json.errors.map((e) => e.message).join('; '));
  if (!json.data.user) throw new Error(`GitHub has no user called ${config.username}`);
  return json.data.user;
}

const login = config.username;

const user = await query(
  `query ($login: String!) {
    user(login: $login) {
      followers { totalCount }
      pullRequests { totalCount }
      issues { totalCount }
      contributionsCollection {
        contributionYears
        contributionCalendar {
          totalContributions
          weeks { contributionDays { date contributionCount contributionLevel } }
        }
      }
    }
  }`,
  { login },
);

// Commit counts come one year at a time, so ask for every active year in one request.
const years = user.contributionsCollection.contributionYears;
let commits = 0;
if (years.length) {
  const perYear = await query(
    `query ($login: String!) {
      user(login: $login) {
        ${years
          .map(
            (y) =>
              `y${y}: contributionsCollection(from: "${y}-01-01T00:00:00Z", to: "${y}-12-31T23:59:59Z") { totalCommitContributions }`,
          )
          .join('\n')}
      }
    }`,
    { login },
  );
  commits = Object.values(perYear).reduce((sum, y) => sum + y.totalCommitContributions, 0);
}

// Own public repos, forks left out, 100 at a time.
let stars = 0;
let repos = 0;
let cursor = null;
const sizes = new Map();
const ignored = new Set((config.ignoreLanguagesFrom ?? []).map((n) => n.toLowerCase()));
do {
  const { repositories } = await query(
    `query ($login: String!, $cursor: String) {
      user(login: $login) {
        repositories(first: 100, after: $cursor, ownerAffiliations: OWNER, isFork: false, privacy: PUBLIC) {
          totalCount
          pageInfo { hasNextPage endCursor }
          nodes {
            name
            stargazerCount
            languages(first: 50, orderBy: { field: SIZE, direction: DESC }) { edges { size node { name } } }
          }
        }
      }
    }`,
    { login, cursor },
  );
  repos = repositories.totalCount;
  for (const repo of repositories.nodes) {
    stars += repo.stargazerCount;
    if (ignored.has(repo.name.toLowerCase())) continue;
    for (const { size, node } of repo.languages.edges) sizes.set(node.name, (sizes.get(node.name) ?? 0) + size);
  }
  cursor = repositories.pageInfo.hasNextPage ? repositories.pageInfo.endCursor : null;
} while (cursor);

const levels = ['NONE', 'FIRST_QUARTILE', 'SECOND_QUARTILE', 'THIRD_QUARTILE', 'FOURTH_QUARTILE'];
const calendar = user.contributionsCollection.contributionCalendar;

const data = {
  username: login,
  fetchedAt: new Date().toISOString(),
  stats: {
    commits,
    pullRequests: user.pullRequests.totalCount,
    issues: user.issues.totalCount,
    stars,
    repos,
    followers: user.followers.totalCount,
  },
  calendar: {
    total: calendar.totalContributions,
    days: calendar.weeks.flatMap((w) =>
      w.contributionDays.map((d) => ({
        date: d.date,
        count: d.contributionCount,
        level: levels.indexOf(d.contributionLevel),
      })),
    ),
  },
  languages: [...sizes].map(([name, size]) => ({ name, size })).sort((a, b) => b.size - a.size),
};

await mkdir(new URL('data/', here), { recursive: true });
await writeFile(new URL('data/github.json', here), JSON.stringify(data, null, 2) + '\n');
console.log(`Saved ${data.calendar.total} contributions, ${commits} commits and ${repos} repos for ${login}.`);
