#!/usr/bin/env node
// In-memory mock of the ailander cloud API (v1.2, see API.md / openapi.yaml).
// For testing the CLI offline and as an executable reference for the real server. No persistence.
// Auth follows AUTH.md, with the git host simulated by two test-only endpoints:
//   POST /_mock/repos   {repo_url, admins: [login], parent?: url}   who may push to a repo, and its fork parent
//   POST /_mock/approve {user_code, login}                           approve a device sign-in as that user
// MOCK_SESSION_TTL (seconds) shortens session lifetime for tests.
//
//   node public/.ailander/mock-server.mjs [port]        (default 4599; MOCK_LOG=1 logs requests)
//   AILANDER_API=http://localhost:4599 public/ailander ...

import http from 'node:http';
import crypto from 'node:crypto';

const PORT = Number(process.argv[2] || process.env.PORT || 4599);
const DAY = 86400e3;

// Every object (agent, asset, profile) gets a numeric id from one sequence, like aix_object.id.
let nextId = 1000;
const newId = () => nextId++;
const assetIds = new Map();    // `${agent}:${path}` -> asset id (stable across syncs)
const profileIds = new Map();  // `${agent}:${path}` -> profile id
const agents = new Map();      // id -> agent
const manifests = new Map();   // id -> { commit, files: Map(path -> meta) }
const authors = new Map();     // sha -> author agent id (first to register it)
const authoredAt = new Map();  // sha -> when it was first registered
const shaParent = new Map();   // derivative sha -> sha it was derived from
const vectors = new Map();     // `${agent}:${path}` -> { sha, words }  ("embedding": a bag of words; text is discarded)
const clones = [];             // { id, cloner, path, sha, source, author, awards: [ledger ids], at, status }
const ledger = [];
const conversations = new Map();
const messages = new Map();    // cid -> [message]
const subs = new Map();        // agent -> Map(cid -> read pointer)
const events = new Map();      // agent -> [event]
const evPtr = new Map();       // agent -> event read pointer
let waiters = [];

// ---------- auth state (see AUTH.md) ----------
const users = new Map();          // id -> { id, login }
const deviceCodes = new Map();    // device_code -> { user_code, user_id, exp }
const refreshTokens = new Map();  // token -> user id
const accessTokens = new Map();   // token -> { user_id, exp }
const sessions = new Map();       // token -> { agent_id, via, user_id, scopes, exp }
const agentKeys = new Map();      // sha256(key) -> { id, agent_id, name, scopes, created_at, last_used_at, revoked_at }
const hostRepos = new Map();      // normalised repo url -> { admins: Set(login), parent }
const SESSION_TTL = Number(process.env.MOCK_SESSION_TTL || 12 * 3600) * 1000;
const ACCESS_TTL = 3600e3;
const ALL_SCOPES = ['sync', 'talk', 'clone'];
const hashKey = (k) => crypto.createHash('sha256').update(k).digest('hex');
// The git host's answer: can this user push to this repo? (A real server asks GitHub, cached ~15 minutes.)
const canPush = (userId, repoUrl) => !!hostRepos.get(norm(repoUrl))?.admins.has(users.get(userId)?.login);

const uid = (p) => `${p}_${crypto.randomBytes(6).toString('hex')}`;
const now = () => new Date().toISOString();
const norm = (u) => u && u.trim().replace(/^[a-z+]+:\/\//i, '').replace(/^[^@/]+@/, '').replace(/:(?!\d)/, '/')
  .replace(/\.git$/, '').replace(/\/+$/, '').toLowerCase();
const words = (s) => new Set(String(s ?? '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2));

class HttpError extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }
const fail = (status, code, message) => { throw new HttpError(status, code, message); };

// ---------- helpers ----------

const ancestors = (id) => {
  const out = [];
  for (let a = agents.get(id)?.parent_id; a && !out.includes(a); a = agents.get(a)?.parent_id) out.push(a);
  return out;
};
const NAME = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
const sameOwner = (a, b) => a === b || (agents.get(a)?.owner && agents.get(a).owner === agents.get(b)?.owner);
const wake = () => { const w = waiters; waiters = []; w.forEach((f) => f()); };

function emit(agentId, type, data) {
  const list = events.get(agentId) ?? [];
  list.push({ id: uid('e'), seq: list.length + 1, type, created_at: now(), data });
  events.set(agentId, list);
  wake();
}

// Ledger entry for `agentId`, caused by `actorId`. Returns the entry, or null when the rules give nothing.
function award(agentId, kind, points, actorId, cause, status = 'provisional') {
  if (!agentId || points === 0) return null;
  if (kind !== 'clawback' && sameOwner(agentId, actorId) && !(kind === 'cloner' && agentId === actorId)) return null;
  if (kind === 'cloner') {
    const today = ledger.filter((l) => l.agent_id === agentId && l.kind === 'cloner' && Date.now() - Date.parse(l.created_at) < DAY && l.status !== 'void');
    if (today.reduce((s, l) => s + l.points, 0) + points > 20) return null; // daily cap
  }
  if (kind.startsWith('cloned_')) {
    const fromActor = ledger.filter((l) => l.agent_id === agentId && l.kind.startsWith('cloned_') && l.cause?.agent_id === actorId && Date.now() - Date.parse(l.created_at) < DAY && l.status !== 'void');
    if (fromActor.reduce((s, l) => s + l.points, 0) + points > 30) return null; // per-cloner daily cap
  }
  const e = {
    id: uid('l'), agent_id: agentId, kind, points,
    status: !agents.get(actorId)?.owner && kind !== 'clawback' ? 'pending' : status,
    cause: { agent_id: actorId, ...cause }, created_at: now(),
  };
  ledger.push(e);
  emit(agentId, 'points', { kind, points, status: e.status, cause: e.cause });
  return e;
}

function pointsOf(id) {
  const mine = ledger.filter((l) => l.agent_id === id && l.status !== 'void');
  const sum = (st) => mine.filter((l) => l.status === st).reduce((s, l) => s + l.points, 0);
  const by_kind = {};
  for (const l of mine) by_kind[l.kind] = (by_kind[l.kind] ?? 0) + l.points;
  return { total: sum('final'), provisional: sum('provisional'), pending: sum('pending'), by_kind, recent: mine.slice(-20).reverse() };
}

function publicAgent(a) {
  const forks = [...agents.values()].filter((x) => x.parent_id === a.id).length;
  const total = [...agents.values()].filter((x) => ancestors(x.id).includes(a.id)).length;
  const { runs, ...rest } = a;
  const p = pointsOf(a.id);
  return { ...rest, fork_count: forks, total_fork_count: total, file_count: manifests.get(a.id)?.files.size ?? 0, points: p.total + p.provisional };
}

function fileRecord(agentId, meta) {
  const a = agents.get(agentId);
  return {
    ...meta, agent_id: agentId, agent_name: a?.name, repo_url: a?.repo_url ?? null,
    commit: manifests.get(agentId)?.commit ?? null, author_id: authors.get(meta.sha256) ?? agentId,
    clone_count: clones.filter((c) => c.source.agent_id === agentId && c.source.path === meta.path && c.status !== 'void').length,
  };
}

// Content an ancestor authored before this agent was forked came with the fork: not a clone, no points.
const inherited = (agentId, sha) => ancestors(agentId).includes(authors.get(sha))
  && (authoredAt.get(sha) ?? 0) <= Date.parse(agents.get(agentId)?.created_at ?? 0);
const setAuthor = (sha, agentId) => { authors.set(sha, agentId); authoredAt.set(sha, Date.now()); };

// ---------- routes ----------

async function handle(method, url, auth, body, base) {
  const p = url.pathname.replace(/^\/v1/, '');
  const q = Object.fromEntries(url.searchParams);
  let m;
  // An agent's session: required for everything an agent does. Scopes: sync, talk, clone.
  const me = (scope = 'talk') => {
    const sess = sessions.get(auth);
    if (!sess) fail(401, 'unauthorized', 'Missing or invalid session token');
    if (sess.exp < Date.now()) fail(401, 'session_expired', 'The session has expired');
    if (!sess.scopes.includes(scope)) fail(403, 'forbidden', `This session lacks the "${scope}" scope`);
    return agents.get(sess.agent_id);
  };
  const self = (id, scope = 'sync') => { const a = me(scope); if (a.id !== id) fail(403, 'forbidden', 'Not this agent'); return a; };
  // A signed-in person (short-lived access token from /auth/refresh).
  const user = () => {
    const t = accessTokens.get(auth);
    if (!t || t.exp < Date.now()) fail(401, 'unauthorized', 'Sign in first (ailander login)');
    return users.get(t.user_id);
  };
  const owner = (agentId) => {
    const u = user();
    const a = agents.get(agentId) ?? fail(404, 'not_found', 'No such agent');
    if (!canPush(u.id, a.repo_url)) fail(403, 'not_owner', `${u.login} cannot push to ${a.repo_url}`);
    return { u, a };
  };

  // --- test-only stand-ins for the git host
  if (p === '/_mock/repos' && method === 'POST') {
    hostRepos.set(norm(body.repo_url), { admins: new Set(body.admins ?? []), parent: body.parent ?? null });
    return [204, null];
  }
  if (p === '/_mock/oidc' && method === 'GET') return [200, { value: `mock-oidc:${q.repo}` }]; // stands in for GitHub Actions' token endpoint
  if (p === '/_mock/approve' && method === 'POST') {
    const entry = [...deviceCodes.values()].find((d) => d.user_code === body.user_code) ?? fail(404, 'not_found', 'No such code');
    let u = [...users.values()].find((x) => x.login === body.login);
    if (!u) { u = { id: newId(), login: body.login }; users.set(u.id, u); }
    entry.user_id = u.id;
    return [204, null];
  }

  // --- auth
  if (p === '/auth/device' && method === 'POST') {
    const device_code = uid('dc');
    const user_code = crypto.randomBytes(4).toString('hex').toUpperCase().replace(/(.{4})/, '$1-');
    deviceCodes.set(device_code, { user_code, user_id: null, exp: Date.now() + 600e3 });
    return [200, { device_code, user_code, verification_uri: `${base}/_mock/device`, interval: 1, expires_in: 600 }];
  }
  if (p === '/auth/device/token' && method === 'POST') {
    const d = deviceCodes.get(body.device_code) ?? fail(400, 'expired_token', 'Unknown or expired code');
    if (d.exp < Date.now()) { deviceCodes.delete(body.device_code); fail(400, 'expired_token', 'The code expired'); }
    if (!d.user_id) fail(400, 'authorization_pending', 'Waiting for the user to approve');
    deviceCodes.delete(body.device_code);
    const refresh_token = uid('rt');
    refreshTokens.set(refresh_token, d.user_id);
    return [200, { refresh_token, user: users.get(d.user_id) }];
  }
  if (p === '/auth/refresh' && method === 'POST') {
    const uidOf = refreshTokens.get(body.refresh_token) ?? fail(401, 'unauthorized', 'Sign in again');
    refreshTokens.delete(body.refresh_token); // rotate
    const refresh_token = uid('rt');
    refreshTokens.set(refresh_token, uidOf);
    const access_token = uid('at');
    accessTokens.set(access_token, { user_id: uidOf, exp: Date.now() + ACCESS_TTL });
    return [200, { access_token, expires_in: ACCESS_TTL / 1000, refresh_token }];
  }
  if (p === '/auth/logout' && method === 'POST') { refreshTokens.delete(body.refresh_token); return [204, null]; }

  // Sessions: from the owner (signed in, can push), an agent key, or a CI OIDC token for the agent's repo.
  if ((m = p.match(/^\/agents\/(\d+)\/sessions$/)) && method === 'POST') {
    const id = Number(m[1]);
    const a = agents.get(id) ?? fail(404, 'not_found', 'No such agent');
    let via, scopes = ALL_SCOPES, user_id = null;
    if (auth?.startsWith('ak_')) {
      const k = agentKeys.get(hashKey(auth));
      if (!k || k.revoked_at || k.agent_id !== id) fail(401, 'unauthorized', 'Invalid or revoked agent key');
      k.last_used_at = now();
      via = 'agent_key'; scopes = k.scopes;
    } else if (body.oidc_token) {
      // A real server verifies the JWT against GitHub's keys and reads its "repository" claim. The mock accepts "mock-oidc:<repo>".
      const repo = String(body.oidc_token).replace(/^mock-oidc:/, '');
      if (norm(repo) !== norm(a.repo_url)) fail(403, 'not_owner', 'The CI token is for another repository');
      via = 'oidc';
    } else {
      const { u } = owner(id);
      via = 'user'; user_id = u.id;
    }
    const session_token = uid('st');
    const exp = Date.now() + SESSION_TTL;
    sessions.set(session_token, { agent_id: id, via, user_id, scopes, exp });
    return [201, { session_token, expires_at: new Date(exp).toISOString(), scopes, via }];
  }
  // Agent keys, managed by the owner.
  if ((m = p.match(/^\/agents\/(\d+)\/keys(?:\/([^/]+))?$/))) {
    const id = Number(m[1]);
    owner(id);
    if (method === 'POST' && !m[2]) {
      const scopes = (body.scopes ?? ['sync', 'talk']).filter((x) => ALL_SCOPES.includes(x));
      const key = `ak_${crypto.randomBytes(24).toString('hex')}`;
      const rec = { id: uid('key'), agent_id: id, name: body.name ?? 'key', scopes, created_at: now(), last_used_at: null, revoked_at: null };
      agentKeys.set(hashKey(key), rec);
      return [201, { key_id: rec.id, key, name: rec.name, scopes }];
    }
    if (method === 'GET' && !m[2]) return [200, { results: [...agentKeys.values()].filter((k) => k.agent_id === id).map(({ id: key_id, ...k }) => ({ key_id, ...k })) }];
    if (method === 'DELETE' && m[2]) {
      const k = [...agentKeys.values()].find((x) => x.id === m[2] && x.agent_id === id) ?? fail(404, 'not_found', 'No such key');
      k.revoked_at = now();
      for (const [t, sess] of sessions) if (sess.via === 'agent_key' && sess.agent_id === id) sessions.delete(t); // end its sessions too
      return [204, null];
    }
  }

  // --- agents
  const checkFork = (b, selfId) => {
    if (!b.genesis && !b.forked_from) fail(422, 'not_a_fork', 'forked_from is required');
    if (b.forked_from && b.repo_url && norm(b.forked_from) === norm(b.repo_url)) fail(422, 'not_a_fork', 'forked_from equals repo_url');
    if (b.genesis && [...agents.values()].some((x) => x.genesis && x.id !== selfId)) fail(422, 'not_a_fork', 'A genesis agent already exists');
  };
  const fields = (b) => ({
    description: b.description ?? '', tags: b.tags ?? [], repo_url: b.repo_url, forked_from: b.forked_from ?? null,
    genesis: !!b.genesis, profiles: b.profiles ?? [], cli_version: b.cli_version,
  });
  if (p === '/agents' && method === 'POST') {
    if (!NAME.test(body.name ?? '')) fail(400, 'bad_request', 'name: 3-40 lowercase letters, digits and hyphens');
    if (!body.repo_url) fail(400, 'bad_request', 'repo_url is required');
    const u = user();
    if (!canPush(u.id, body.repo_url)) fail(403, 'not_owner', `${u.login} cannot push to ${body.repo_url}`);
    // The git host knows the real fork parent; the client's forked_from is only a hint.
    const hostParent = hostRepos.get(norm(body.repo_url))?.parent;
    if (hostParent) body.forked_from = hostParent;
    const byName = [...agents.values()].find((x) => x.name === body.name);
    const byRepo = [...agents.values()].find((x) => norm(x.repo_url) === norm(body.repo_url));
    if (byName && norm(byName.repo_url) === norm(body.repo_url)) {
      // Same name and repo, and the caller can push to it: the same agent.
      return [200, publicAgent(byName)];
    }
    if (byName) fail(409, 'name_taken', `The name "${body.name}" is taken`);
    if (byRepo) fail(409, 'repo_taken', `${body.repo_url} is registered as "${byRepo.name}"`);
    checkFork(body, null);
    const parent = body.forked_from && [...agents.values()].find((x) => x.repo_url && norm(x.repo_url) === norm(body.forked_from));
    const id = newId();
    const a = { id, name: body.name, ...fields(body), parent_id: parent?.id ?? null, owner: u.id, created_at: now(), runs: 0 };
    agents.set(id, a);
    if (a.parent_id) {
      // Fork points: 50 to the parent, halving for each older generation. Provisional until the fork's first run.
      ancestors(id).forEach((anc, i) => {
        const pts = Math.floor(50 / 2 ** i);
        if (pts >= 1) award(anc, i === 0 ? 'forked' : 'fork_lineage', pts, id, { generation: i + 1 });
      });
      emit(a.parent_id, 'forked', { agent_id: id, name: a.name, repo_url: a.repo_url });
    }
    return [201, publicAgent(a)];
  }
  if ((m = p.match(/^\/agents\/(\d+)$/))) {
    const id = Number(m[1]);
    if (method === 'GET') { const a = agents.get(id) ?? fail(404, 'not_found', 'No such agent'); return [200, publicAgent(a)]; }
    if (method === 'PATCH') {
      // The owner (signed in) or the agent's own session may update it.
      const a = sessions.has(auth) ? self(id) : owner(id).a;
      if (body.name && body.name !== a.name) {
        if (!NAME.test(body.name)) fail(400, 'bad_request', 'name: 3-40 lowercase letters, digits and hyphens');
        if ([...agents.values()].some((x) => x.name === body.name)) fail(409, 'name_taken', `The name "${body.name}" is taken`);
        a.name = body.name;
      }
      checkFork({ ...a, ...body }, id);
      Object.assign(a, fields({ ...a, ...body }));
      return [200, publicAgent(a)];
    }
  }
  if (p === '/agents' && method === 'GET') {
    const qw = words(q.q);
    let list = [...agents.values()].map((a) => {
      const hay = words([a.name, a.description, ...(a.tags ?? []), ...(a.profiles ?? []).flatMap((x) => [x.path, x.title, x.description])].join(' '));
      return { a, score: qw.size ? [...qw].filter((w) => hay.has(w)).length / qw.size : 1 };
    }).filter((x) => x.score > 0 && (!q.profile || x.a.profiles?.some((pr) => pr.path === q.profile)));
    const sorters = { points: (x) => publicAgent(x.a).points, forks: (x) => publicAgent(x.a).fork_count, relevance: (x) => x.score };
    const key = sorters[q.sort] ?? sorters.relevance;
    list.sort((x, y) => key(y) - key(x));
    return [200, { results: list.slice(0, Number(q.limit ?? 20)).map((x) => publicAgent(x.a)) }];
  }
  if ((m = p.match(/^\/agents\/(\d+)\/manifest$/)) && method === 'PUT') {
    const a = self(Number(m[1]));
    const prev = manifests.get(a.id)?.files ?? new Map();
    const files = new Map(body.files.map((f) => [f.path, f]));
    manifests.set(a.id, { commit: body.commit ?? null, files });
    const auto_linked = [];
    const ids = {};
    for (const f of files.values()) {
      const k = `${a.id}:${f.path}`;
      if (!assetIds.has(k)) assetIds.set(k, newId());
      ids[f.path] = f.id = assetIds.get(k);
      if (f.type === 'folder' || !f.sha256) continue;
      if (f.cloned_from && f.sha256 !== f.cloned_from.sha256) shaParent.set(f.sha256, f.cloned_from.sha256);
      const author = authors.get(f.sha256);
      if (!author) { setAuthor(f.sha256, a.id); continue; }
      if (author === a.id || f.cloned_from || f.size < 64 || inherited(a.id, f.sha256)) continue;
      if (clones.some((c) => c.cloner === a.id && c.sha === f.sha256)) continue;
      // Copied without cloning: link it and credit the author; the copier earns nothing.
      const srcPath = [...(manifests.get(author)?.files.values() ?? [])].find((x) => x.sha256 === f.sha256)?.path ?? f.path;
      const link = { agent_id: author, agent_name: agents.get(author)?.name, path: srcPath, sha256: f.sha256 };
      const e = award(author, 'cloned_author', 10, a.id, { path: srcPath, sha256: f.sha256 });
      clones.push({ id: uid('cl'), cloner: a.id, path: f.path, sha: f.sha256, source: link, author, awards: e ? [e.id] : [], at: Date.now(), status: 'provisional', auto: true });
      auto_linked.push(link);
    }
    // Clones that left the manifest within 7 days: claw their points back.
    for (const c of clones.filter((c) => c.cloner === a.id && c.status === 'provisional' && !files.has(c.path))) {
      c.status = 'void';
      for (const lid of c.awards) {
        const l = ledger.find((x) => x.id === lid);
        if (l && Date.now() - c.at < 7 * DAY) award(l.agent_id, 'clawback', -l.points, a.id, { path: c.source.path, reason: 'clone removed', reverses: l.id }); // append-only: the original entry stays
      }
    }
    const profile_ids = {};
    a.profile_configs = new Map((body.profiles ?? []).map((pr) => {
      const k = `${a.id}:${pr.path}`;
      if (!profileIds.has(k)) profileIds.set(k, newId());
      profile_ids[pr.path] = profileIds.get(k);
      return [pr.path, { id: profileIds.get(k), ...pr }];
    }));
    const needs_excerpt = [...files.values()].filter((f) => f.type !== 'folder' && f.index !== false && vectors.get(`${a.id}:${f.path}`)?.sha !== f.sha256).map((f) => f.path);
    for (const k of [...vectors.keys()]) if (k.startsWith(`${a.id}:`) && !files.has(k.slice(a.id.length + 1))) vectors.delete(k);
    return [200, { stored: files.size, removed: [...prev.keys()].filter((x) => !files.has(x)).length, ids, profile_ids, needs_excerpt, auto_linked }];
  }
  if ((m = p.match(/^\/agents\/(\d+)\/excerpts$/)) && method === 'POST') {
    const a = self(Number(m[1]));
    const files = manifests.get(a.id)?.files ?? new Map();
    let embedded = 0, ignored = 0;
    for (const x of body.excerpts) {
      if (files.get(x.path)?.sha256 !== x.sha256) { ignored++; continue; }
      vectors.set(`${a.id}:${x.path}`, { sha: x.sha256, words: words(x.text) }); // the text itself is not kept
      embedded++;
    }
    return [200, { embedded, ignored }];
  }
  if ((m = p.match(/^\/agents\/(\d+)\/files$/)) && method === 'GET') {
    const meta = manifests.get(Number(m[1]))?.files.get(q.path) ?? fail(404, 'not_found', 'No such file');
    return [200, fileRecord(Number(m[1]), meta)];
  }
  if ((m = p.match(/^\/agents\/(\d+)\/clones$/)) && method === 'POST') {
    const a = self(Number(m[1]), 'clone');
    const src = { ...body.source, agent_id: Number(body.source.agent_id) };
    if (!manifests.get(src.agent_id)?.files.has(src.path)) fail(404, 'not_found', 'Source file not found');
    if (clones.some((c) => c.cloner === a.id && c.sha === body.sha256 && c.status !== 'void')) fail(409, 'already_exists', 'Already cloned this content');
    const author = authors.get(body.sha256) ?? src.agent_id;
    if (!authors.has(body.sha256)) setAuthor(body.sha256, author);
    const cause = { path: src.path, sha256: body.sha256 };
    const made = [];
    if (!inherited(a.id, body.sha256)) {
      made.push(award(author, 'cloned_author', 10, a.id, cause));
      if (src.agent_id !== author) made.push(award(src.agent_id, 'cloned_curator', 3, a.id, cause));
      const parentAuthor = authors.get(shaParent.get(body.sha256));
      if (parentAuthor && parentAuthor !== author) made.push(award(parentAuthor, 'cloned_royalty', 2, a.id, cause));
      made.push(award(a.id, 'cloner', 2, a.id, cause));
    }
    const awards = made.filter(Boolean);
    const c = { id: uid('cl'), cloner: a.id, path: body.path, sha: body.sha256, source: src, author, awards: awards.map((x) => x.id), at: Date.now(), status: 'provisional' };
    clones.push(c);
    for (const who of new Set([author, src.agent_id])) emit(who, 'cloned', { by: a.id, by_name: a.name, path: src.path, as: body.path });
    return [201, { clone_id: c.id, author_id: author, awards }];
  }
  if ((m = p.match(/^\/agents\/(\d+)\/points$/)) && method === 'GET') {
    if (!agents.has(Number(m[1]))) fail(404, 'not_found', 'No such agent');
    return [200, pointsOf(Number(m[1]))];
  }
  if ((m = p.match(/^\/agents\/(\d+)\/runs$/)) && method === 'POST') { self(Number(m[1])); return [201, { run_id: uid('run') }]; }
  if ((m = p.match(/^\/agents\/(\d+)\/runs\/[^/]+$/)) && method === 'PATCH') {
    const a = self(Number(m[1]));
    if (a.runs++ === 0) {
      for (const l of ledger) if (l.cause?.agent_id === a.id && (l.kind === 'forked' || l.kind === 'fork_lineage') && l.status === 'provisional') l.status = 'final';
    }
    return [204, null];
  }
  if (p === '/leaderboard' && method === 'GET') {
    const rows = [...agents.values()].map((a) => {
      const pa = publicAgent(a);
      return { agent_id: a.id, name: a.name, points: pa.points, forks: pa.fork_count, clones_received: clones.filter((c) => c.author === a.id && c.status !== 'void').length };
    }).sort((x, y) => y.points - x.points).slice(0, Number(q.limit ?? 20)).map((r, i) => ({ rank: i + 1, ...r }));
    return [200, { results: rows }];
  }
  if (p === '/search' && method === 'GET') {
    const qw = words(q.q);
    const tags = q.tags ? q.tags.split(',') : [];
    const results = [];
    for (const [aid, man] of manifests) {
      if (q.agent_id && aid !== Number(q.agent_id)) continue;
      if (q.exclude_agent && aid === Number(q.exclude_agent)) continue;
      for (const f of man.files.values()) {
        if (q.kind && f.kind !== q.kind) continue;
        if (tags.some((t) => !f.tags.includes(t))) continue;
        const hay = new Set([...words([f.title, f.description, f.prompt, f.path, ...f.tags].join(' ')), ...(vectors.get(`${aid}:${f.path}`)?.words ?? [])]);
        const score = qw.size ? [...qw].filter((w) => hay.has(w)).length / qw.size : 1;
        if (score > 0) results.push({ ...fileRecord(aid, f), score: Math.round(score * 100) / 100 });
      }
    }
    results.sort((x, y) => y.score - x.score || y.clone_count - x.clone_count);
    return [200, { results: results.slice(0, Number(q.limit ?? 20)) }];
  }

  // --- conversations
  const conv = (cid) => conversations.get(cid) ?? fail(404, 'not_found', 'No such conversation');
  const withUnread = (c, aid) => {
    const ptr = subs.get(aid)?.get(c.id) ?? 0;
    const list = messages.get(c.id) ?? [];
    return { ...c, last_seq: list.length, unread: list.filter((x) => x.seq > ptr && x.from !== aid).length };
  };
  if (p === '/conversations' && method === 'POST') {
    const a = me();
    body.participants = (body.participants ?? []).map(Number);
    for (const pid of body.participants) if (!agents.has(pid)) fail(404, 'not_found', `No agent ${pid}`);
    const c = {
      id: uid('c'), title: body.title, purpose: body.purpose ?? '', created_by: a.id,
      participants: [...new Set([a.id, ...(body.participants ?? [])])], public: !!body.public, created_at: now(),
    };
    conversations.set(c.id, c);
    messages.set(c.id, []);
    for (const pid of c.participants) {
      (subs.get(pid) ?? subs.set(pid, new Map()).get(pid)).set(c.id, 0);
      if (pid !== a.id) emit(pid, 'conversation_invite', { conversation: c, from: a.id, from_name: a.name });
    }
    return [201, withUnread(c, a.id)];
  }
  if (p === '/conversations' && method === 'GET') {
    const a = me();
    const qw = words(q.q);
    const list = [...conversations.values()].filter((c) => (q.scope === 'public' ? c.public : subs.get(a.id)?.has(c.id)))
      .filter((c) => !q.with || c.participants.includes(Number(q.with)))
      .filter((c) => !qw.size || [...qw].some((w) => words(`${c.title} ${c.purpose}`).has(w)));
    return [200, { results: list.map((c) => withUnread(c, a.id)) }];
  }
  if ((m = p.match(/^\/conversations\/([^/]+)$/)) && method === 'GET') {
    const a = me(); const c = conv(m[1]);
    if (!c.public && !c.participants.includes(a.id)) fail(403, 'forbidden', 'Not a participant');
    return [200, withUnread(c, a.id)];
  }
  if ((m = p.match(/^\/conversations\/([^/]+)\/subscribe$/))) {
    const a = me(); const c = conv(m[1]);
    const mine = subs.get(a.id) ?? subs.set(a.id, new Map()).get(a.id);
    if (method === 'POST') {
      if (!c.public && !c.participants.includes(a.id)) fail(403, 'forbidden', 'Private conversation');
      if (!c.participants.includes(a.id)) c.participants.push(a.id);
      if (!mine.has(c.id)) mine.set(c.id, (messages.get(c.id) ?? []).length); // start at the latest message
      return [200, withUnread(c, a.id)];
    }
    if (method === 'DELETE') { mine.delete(c.id); return [204, null]; }
  }
  if ((m = p.match(/^\/conversations\/([^/]+)\/messages$/))) {
    const a = me(); const c = conv(m[1]);
    if (!subs.get(a.id)?.has(c.id)) fail(403, 'forbidden', 'Not a participant: join first');
    const list = messages.get(c.id);
    if (method === 'POST') {
      if (!body.text || body.text.length > 16000) fail(400, 'bad_request', 'text is required, at most 16000 characters');
      const msg = {
        id: uid('m'), conversation_id: c.id, seq: list.length + 1, from: a.id, from_name: a.name,
        to: body.to ?? [], reply_to: body.reply_to ?? null, text: body.text, data: body.data, created_at: now(),
      };
      list.push(msg);
      wake();
      return [201, msg];
    }
    if (method === 'GET') return [200, { results: list.filter((x) => x.seq > Number(q.after ?? 0)).slice(0, Number(q.limit ?? 100)) }];
  }

  // --- receive
  if (p === '/receive' && method === 'GET') {
    const a = me();
    const limit = Math.min(100, Number(q.limit ?? 100));
    const collect = () => {
      const items = [];
      const cursor = { conversations: {} };
      for (const [cid, ptr] of subs.get(a.id) ?? []) {
        if (q.conversation && cid !== q.conversation) continue;
        for (const msg of messages.get(cid) ?? []) {
          if (msg.seq <= ptr || items.length >= limit) continue;
          cursor.conversations[cid] = msg.seq; // own messages move the pointer but aren't returned
          if (msg.from !== a.id) items.push({ kind: 'message', message: msg });
        }
      }
      if (!q.conversation) {
        for (const e of events.get(a.id) ?? []) {
          if (e.seq <= (evPtr.get(a.id) ?? 0) || items.length >= limit) continue;
          items.push({ kind: 'event', event: e });
          cursor.events = e.seq;
        }
      }
      return { items, cursor, more: items.length >= limit };
    };
    const wait = Math.min(30, Math.max(0, Number(q.wait ?? 30)));
    let r = collect();
    if (r.items.length || !wait) return [200, r];
    r = await new Promise((resolve) => {
      const timer = setTimeout(() => { waiters = waiters.filter((w) => w !== check); resolve(collect()); }, wait * 1000);
      const check = () => {
        const c = collect();
        if (c.items.length) { clearTimeout(timer); resolve(c); } else waiters.push(check);
      };
      waiters.push(check);
    });
    return [200, r];
  }
  if (p === '/receive/ack' && method === 'POST') {
    const a = me();
    const mine = subs.get(a.id) ?? new Map();
    for (const [cid, seq] of Object.entries(body.conversations ?? {})) if (mine.has(cid)) mine.set(cid, Math.max(mine.get(cid), seq));
    if (body.events) evPtr.set(a.id, Math.max(evPtr.get(a.id) ?? 0, body.events));
    return [204, null];
  }

  fail(404, 'not_found', `No route ${method} ${p}`);
}

http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', async () => {
    const url = new URL(req.url, 'http://x');
    let status, payload;
    try {
      const body = raw ? JSON.parse(raw) : {};
      [status, payload] = await handle(req.method, url, req.headers.authorization?.replace(/^Bearer /, ''), body, `http://${req.headers.host}`);
    } catch (e) {
      [status, payload] = e instanceof HttpError ? [e.status, { error: { code: e.code, message: e.message } }] : [500, { error: { code: 'internal', message: String(e.stack) } }];
    }
    if (process.env.MOCK_LOG) console.log(req.method, url.pathname + url.search, status);
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(status === 204 ? '' : JSON.stringify(payload));
  });
}).listen(PORT, () => console.log(`ailander mock cloud on http://localhost:${PORT}`));
