// The part of GitHub's REST API the bot reads, on 127.0.0.1, with made-up data.
import { createHash } from "node:crypto";
import { createServer } from "node:http";

const iso = ms => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");
export const commitId = text => createHash("sha1").update(text).digest("hex");

export class FakeGitHub {
  constructor(now) {
    this.now = now;
    this.repositories = new Map();
    /** Every request: `{ path, headers, status }`. */
    this.requests = [];
    /** `{ match, times, status, headers, body, drop }`: answers given instead of the real one. */
    this.faults = [];
    /** Headers added to every answer. */
    this.extra = {};
    this.nextId = 1000;
  }

  static async start(now) {
    const fake = new FakeGitHub(now);
    fake.server = createServer((request, response) => fake.answer(request, response));
    await new Promise(resolve => fake.server.listen(0, "127.0.0.1", resolve));
    fake.url = `http://127.0.0.1:${fake.server.address().port}`;
    return fake;
  }

  stop() {
    this.server.closeAllConnections();
    return new Promise(resolve => this.server.close(resolve));
  }

  fail(match, fault) { this.faults.push({ match, times: Infinity, headers: {}, body: "{}", ...fault }); }
  recover() { this.faults = []; }

  repository(name, { defaultBranch = "main", stars = 0 } = {}) {
    const repository = {
      id: ++this.nextId, info: { default_branch: defaultBranch, stargazers_count: stars, private: false },
      runs: [], items: [], releases: [], heads: { [defaultBranch]: commitId(`${name} start`) }, commits: new Map(), compares: new Map(),
      alerts: { "code-scanning": [], dependabot: [], "secret-scanning": [] }
    };
    this.repositories.set(name, repository);
    return repository;
  }

  run(name, { branch = "main", workflow = 1, title = "fix: something", number, conclusion = "success", status = "completed", event = "push", attempt = 1, fork = false, workflowName = "Tests", createdAt = this.now() }) {
    const repository = this.repositories.get(name);
    const run = {
      id: ++this.nextId, name: workflowName, workflow_id: workflow, display_title: title, head_branch: branch,
      run_number: number ?? repository.runs.filter(other => other.workflow_id === workflow).length + 1,
      run_attempt: attempt, event, status, conclusion: status === "completed" ? conclusion : null,
      created_at: iso(createdAt), updated_at: iso(this.now()), repository: { id: repository.id }, head_repository: { id: fork ? 1 : repository.id }
    };
    repository.runs.push(run);
    return run;
  }

  finish(run, conclusion, attempt = run.run_attempt) { Object.assign(run, { status: "completed", conclusion, run_attempt: attempt, updated_at: iso(this.now()) }); }

  item(name, { pull = false, title = "Something is off", author = "ada", state = "open", draft = false }) {
    const { items } = this.repositories.get(name);
    const item = {
      number: items.length + 1, title, state, state_reason: null, user: { login: author }, draft,
      created_at: iso(this.now()), updated_at: iso(this.now()), closed_at: state === "open" ? null : iso(this.now()),
      ...(pull ? { pull_request: { merged_at: null } } : {})
    };
    items.push(item);
    return item;
  }

  touch(item) { item.updated_at = iso(this.now()); }
  close(item, { merged = false, reason = null } = {}) {
    Object.assign(item, { state: "closed", state_reason: reason, closed_at: iso(this.now()), updated_at: iso(this.now()) });
    if (item.pull_request) item.pull_request.merged_at = merged ? iso(this.now()) : null;
  }

  release(name, { tag, title = tag, draft = false, prerelease = false }) {
    const release = { id: ++this.nextId, tag_name: tag, name: title, draft, prerelease, published_at: draft ? null : iso(this.now()) };
    this.repositories.get(name).releases.unshift(release);
    return release;
  }

  push(name, { branch = "main", commits = 1, title = "fix: something", author = "Ada", status = "ahead" }) {
    const repository = this.repositories.get(name);
    const before = repository.heads[branch];
    const after = commitId(`${before} ${title} ${commits}`);
    repository.heads[branch] = after;
    repository.commits.set(after, { message: `${title}\n\nbody`, author: { name: author } });
    repository.compares.set(`${before}...${after}`, { status, total_commits: commits, commits: [] });
    return after;
  }

  alert(name, kind, { severity = "high", title = "Something unsafe" } = {}) {
    const list = this.repositories.get(name).alerts[kind];
    const number = list.reduce((highest, alert) => Math.max(highest, alert.number), 0) + 1;
    const alert = { number, state: "open", created_at: iso(this.now()) };
    if (kind === "code-scanning") alert.rule = { description: title, security_severity_level: severity };
    if (kind === "dependabot") Object.assign(alert, { dependency: { package: { name: "left-pad" } }, security_advisory: { summary: title, severity } });
    if (kind === "secret-scanning") Object.assign(alert, { secret_type_display_name: title, secret: "the-secret-itself" });
    list.push(alert);
    return alert;
  }

  /** The body for a path, or undefined for a 404. */
  body(url) {
    const [, , owner, short, ...rest] = url.pathname.split("/");
    const repository = this.repositories.get(`${owner}/${short}`);
    if (!url.pathname.startsWith("/repos/") || !repository) return undefined;
    const query = url.searchParams;
    const size = Number(query.get("per_page") ?? 30);
    const page = Number(query.get("page") ?? 1);
    const paged = list => list.slice((page - 1) * size, page * size);
    const route = rest.map(decodeURIComponent).join("/");
    if (route === "") return repository.info;
    if (route === "actions/runs") {
      const runs = repository.runs.filter(run => run.head_branch === query.get("branch")).sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id);
      return { total_count: runs.length, workflow_runs: paged(runs) };
    }
    if (route.startsWith("actions/runs/")) return repository.runs.find(run => run.id === Number(rest[2]));
    if (route === "issues") return paged(repository.items.toSorted((a, b) => b.updated_at.localeCompare(a.updated_at) || b.number - a.number));
    if (route === "pulls") return paged(repository.items.filter(item => item.pull_request && item.state === "open").toReversed());
    if (route === "releases") return paged(repository.releases);
    if (route.startsWith("git/ref/heads/")) {
      const sha = repository.heads[route.slice("git/ref/heads/".length)];
      return sha && { object: { sha } };
    }
    if (route.startsWith("compare/")) return repository.compares.get(route.slice("compare/".length));
    if (route.startsWith("git/commits/")) return repository.commits.get(route.slice("git/commits/".length));
    if (route.endsWith("/alerts")) {
      const alerts = repository.alerts[rest[0]];
      if (!alerts) return undefined;
      return paged(alerts.filter(alert => alert.state === "open").toReversed()
        .map(({ secret, ...alert }) => (secret && query.get("hide_secret") !== "true" ? { ...alert, secret } : alert)));
    }
    return undefined;
  }

  answer(request, response) {
    const entry = { path: request.url, headers: request.headers, status: 0 };
    this.requests.push(entry);
    const reply = (status, headers, text = "") => {
      entry.status = status;
      response.writeHead(status, { Date: new Date(this.now()).toUTCString(), "Content-Type": "application/json", ...this.extra, ...headers });
      response.end(text);
    };
    const fault = this.faults.find(({ match, times }) => times > 0 && match.test(request.url));
    if (fault) {
      fault.times--;
      if (fault.drop) request.socket.destroy();
      else reply(fault.status, fault.headers, fault.body);
      return;
    }
    const body = this.body(new URL(request.url, this.url));
    if (body === undefined) {
      reply(404, {}, '{"message":"Not Found"}');
      return;
    }
    const text = JSON.stringify(body);
    const etag = `W/"${createHash("sha1").update(text).digest("hex")}"`;
    if (request.headers["if-none-match"] === etag) reply(304, { ETag: etag });
    else reply(200, { ETag: etag }, text);
  }
}
