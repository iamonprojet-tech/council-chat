/** Project editor: read the bound repository, persist drafts, submit immutable proposals.
 * No route writes the repository or bypasses the existing patch-application guards.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';
import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, readdirSync, realpathSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { db, getProject, getConversation, createPatchProposal, insertAuditEvent } from '../db.ts';
import { assertProjectRepoAllowed } from '../projects/guards.ts';
import { repoPathFor, runWorkspaceBootstrapGit } from '../projects/workspace.ts';
import { verifyEditorProposal } from './verify_proposal.ts';

const MAX_BYTES = 1_000_000;
const MAX_DRAFTS = 20;
const MAX_TOTAL = 2_000_000;
const EDITABLE = /\.(ts|tsx|js|jsx|mjs|cjs|json|md|txt|css|html|py|yml|yaml|toml|sql|go|rs|java|c|h|cpp|vue|svelte)$/i;
const SUPPORTED_PATH = /^[\p{L}\p{N}_./@+ ()\[\]-]+$/u;
const SKIP = new Set(['node_modules', 'dist', 'build', 'coverage']);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
class Refusal extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) { super(message); this.statusCode = statusCode; }
}
interface Draft { project_id: string; path: string; base_ref: string; base_revision: string; original: string; content: string; version: number; }

function workspace(id: string): string {
  const p = getProject(id);
  if (!p) throw new Refusal(404, 'Projet introuvable');
  if (!p.repo_path || !p.slug || p.archived_at) throw new Refusal(409, 'Ce projet ne possède pas de dépôt actif géré par Boby.');
  try {
    const { repoPathCanonical } = assertProjectRepoAllowed(p);
    const expected = repoPathFor(p.slug);
    if (lstatSync(expected).isSymbolicLink() || resolve(p.repo_path) !== expected || realpathSync(expected) !== repoPathCanonical) throw new Error('identity');
    return repoPathCanonical;
  } catch { throw new Refusal(409, 'Identité du dépôt refusée.'); }
}

function pathParts(path: unknown): string[] {
  if (typeof path !== 'string' || path.length > 500 || !SUPPORTED_PATH.test(path) || !EDITABLE.test(path)) throw new Refusal(400, 'Chemin texte invalide');
  const parts = path.split('/');
  if (parts.some(p => !p || p.startsWith('.') || SKIP.has(p))) throw new Refusal(400, 'Chemin refusé');
  return parts;
}
function filePath(root: string, path: unknown): string {
  const parts = pathParts(path);
  let target = root;
  for (const [i, part] of parts.entries()) {
    target = join(target, part);
    const st = lstatSync(target, { throwIfNoEntry: false });
    if (!st || st.isSymbolicLink() || (i < parts.length - 1 ? !st.isDirectory() : !st.isFile())) throw new Refusal(400, 'Fichier absent ou chemin refusé');
  }
  if (!realpathSync(target).startsWith(root + sep)) throw new Refusal(400, 'Chemin refusé');
  return target;
}

function readText(root: string, path: unknown): string {
  const target = filePath(root, path);
  const fd = openText(root, target);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > MAX_BYTES) throw new Refusal(413, 'Fichier trop volumineux');
    const buffer = Buffer.alloc(st.size);
    let n = 0;
    while (n < buffer.length) { const read = readSync(fd, buffer, n, buffer.length - n, n); if (!read) break; n += read; }
    const after = fstatSync(fd);
    if (n !== st.size || after.size !== st.size || after.mtimeMs !== st.mtimeMs) throw new Refusal(409, 'Fichier modifié pendant la lecture');
    const content = buffer.toString('utf8');
    if (content.includes('\0') || !Buffer.from(content).equals(buffer)) throw new Refusal(400, 'Fichier texte UTF-8 requis');
    return content;
  } finally { closeSync(fd); }
}

// Darwin's kernel rejects symlinks in every component (XNU bsd/sys/fcntl.h).
// Linux descendants are resolved from pinned descriptors, never the checked string again.
const NOFOLLOW = process.platform === 'darwin' ? 0x20000000 : constants.O_NOFOLLOW;
function openRootDirectory(root: string): number {
  const flags = constants.O_RDONLY | constants.O_DIRECTORY | NOFOLLOW;
  if (process.platform === 'darwin') return openSync(root, flags);
  if (process.platform !== 'linux') throw new Refusal(409, 'Lecture sécurisée indisponible sur ce système.');
  let fd = openSync('/', flags);
  try {
    for (const part of root.slice(1).split('/')) {
      const next = openSync(`/proc/self/fd/${fd}/${part}`, flags);
      closeSync(fd); fd = next;
    }
    return fd;
  } catch (error) { closeSync(fd); throw error; }
}
function openText(root: string, target: string): number {
  const flags = constants.O_RDONLY | NOFOLLOW | constants.O_NONBLOCK;
  const directories: number[] = [];
  try {
    if (process.platform === 'darwin') return openSync(target, flags);
    if (process.platform !== 'linux') throw new Refusal(409, 'Lecture sécurisée indisponible sur ce système.');
    let fd = openRootDirectory(root);
    directories.push(fd);
    const parts = target.slice(root.length + 1).split('/');
    for (const part of parts.slice(0,-1)) {
      fd = openSync(`/proc/self/fd/${fd}/${part}`, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      directories.push(fd);
    }
    return openSync(`/proc/self/fd/${fd}/${parts[parts.length-1]}`, flags);
  } catch (error) {
    if (error instanceof Refusal) throw error;
    throw new Refusal(400, 'Fichier absent ou chemin refusé');
  } finally { for (const fd of directories.reverse()) closeSync(fd); }
}

interface TreeNode { name: string; path: string; type: 'file' | 'dir'; children?: TreeNode[]; }
function tree(root: string, prefix: string, budget: { n: number }, depth = 0): TreeNode[] {
  if (depth > 12) return [];
  const out: TreeNode[] = [];
  const ancestors: { fd: number; ctime: bigint }[] = [];
  let fd: number | undefined;
  try {
  // Darwin cannot enumerate an opened directory through /dev/fd. Retain the
  // prefix directories as well, so replacing and restoring a parent is detected.
  if (process.platform === 'darwin' && depth === 0) {
    let prefix = '/';
    for (const part of root.slice(1).split('/').slice(0,-1)) {
      const parent = openSync(prefix, constants.O_RDONLY | constants.O_DIRECTORY | NOFOLLOW);
      ancestors.push({ fd: parent, ctime: fstatSync(parent, { bigint: true }).ctimeNs });
      prefix = join(prefix,part);
    }
    const parent = openSync(prefix, constants.O_RDONLY | constants.O_DIRECTORY | NOFOLLOW);
    ancestors.push({ fd: parent, ctime: fstatSync(parent, { bigint: true }).ctimeNs });
  }
  fd = depth === 0 ? openRootDirectory(root) : openSync(root, constants.O_RDONLY | constants.O_DIRECTORY | NOFOLLOW);
  const before = fstatSync(fd, { bigint: true });
  const anchored = process.platform === 'linux' ? `/proc/self/fd/${fd}` : root;
  for (const e of readdirSync(anchored, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name))) {
    if (++budget.n > 2000) break;
    if (!SUPPORTED_PATH.test(e.name) || e.isSymbolicLink() || e.name.startsWith('.') || SKIP.has(e.name)) continue;
    const path = prefix ? `${prefix}/${e.name}` : e.name;
    if (path.length > 500) continue;
    if (e.isDirectory()) out.push({ name: e.name, path, type: 'dir', children: tree(join(anchored,e.name), path, budget, depth + 1) });
    else if (e.isFile() && EDITABLE.test(path)) out.push({ name: e.name, path, type: 'file' });
  }
  if (fstatSync(fd, { bigint: true }).ctimeNs !== before.ctimeNs || ancestors.some(a=>fstatSync(a.fd,{bigint:true}).ctimeNs!==a.ctime)) throw new Refusal(409, 'Arborescence modifiée pendant la lecture');
  return out;
  } catch (error) {
    if (error instanceof Refusal) throw error;
    throw new Refusal(409, 'Arborescence indisponible ou modifiée pendant la lecture');
  } finally {
    if (fd !== undefined) closeSync(fd);
    for (const a of ancestors) closeSync(a.fd);
  }
}
async function head(root: string): Promise<string> {
  const { stdout } = await runWorkspaceBootstrapGit(root, ['rev-parse', '--verify', 'HEAD']);
  const value = stdout.trim();
  if (!/^[a-f0-9]{40,64}$/.test(value)) throw new Refusal(409, 'Un commit initial est requis.');
  return value;
}
function draft(project: string, path: string): Draft | undefined { return db.prepare('SELECT * FROM project_editor_drafts WHERE project_id=? AND path=?').get(project,path) as unknown as Draft | undefined; }

/** Full-file hunks avoid an untrusted external diff process; Git independently checks these in tests. */
export function draftDiff(d: Pick<Draft,'path'|'original'|'content'>): string {
  const lines = (text:string) => text === '' ? [] : (text.endsWith('\n') ? text.slice(0,-1) : text).split('\n');
  const old = lines(d.original), next = lines(d.content);
  const side = (text:string, ls:string[], sign:string) => ls.map(l => sign+l+'\n').join('') + (text && !text.endsWith('\n') ? '\\ No newline at end of file\n' : '');
  const a = JSON.stringify(`a/${d.path}`), b = JSON.stringify(`b/${d.path}`);
  return `diff --git ${a} ${b}\n--- ${a}\n+++ ${b}\n@@ -${old.length ? 1 : 0},${old.length} +${next.length ? 1 : 0},${next.length} @@\n` + side(d.original,old,'-') + side(d.content,next,'+');
}

export function registerProjectEditorRoutes(app: FastifyInstance): void {
  db.exec(`CREATE TABLE IF NOT EXISTS project_editor_drafts (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, path TEXT NOT NULL,
    base_ref TEXT NOT NULL, base_revision TEXT NOT NULL, original TEXT NOT NULL, content TEXT NOT NULL,
    version INTEGER NOT NULL, PRIMARY KEY(project_id,path));
    CREATE TABLE IF NOT EXISTS project_editor_versions (
    project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE, last_version INTEGER NOT NULL);
    INSERT INTO project_editor_versions (project_id,last_version)
    SELECT project_id,MAX(version) FROM project_editor_drafts GROUP BY project_id
    ON CONFLICT(project_id) DO UPDATE SET last_version=MAX(project_editor_versions.last_version,excluded.last_version);
    CREATE TABLE IF NOT EXISTS project_editor_proposals (
    patch_id TEXT PRIMARY KEY REFERENCES patch_proposals(id) ON DELETE CASCADE,
    conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL, snapshot_sha256 TEXT NOT NULL);`);
  const base = '/api/projects/:id/editor';
  app.get<{Params:{id:string}}>(base+'/tree',async(req) => {
    const root=workspace(req.params.id), budget={n:0};
    const draft_paths=db.prepare('SELECT path FROM project_editor_drafts WHERE project_id=? ORDER BY path').all(req.params.id).map(row=>row.path);
    let entries: TreeNode[];
    try { entries=tree(root,'',budget); }
    catch (error) {
      if (!draft_paths.length) throw error;
      return { project_id:req.params.id, root:'Dépôt du projet', tree:[], draft_paths, truncated:false,
        tree_error:'Arborescence indisponible. Tes brouillons conservés restent accessibles.' };
    }
    return { project_id:req.params.id, root:'Dépôt du projet', tree:entries, draft_paths, truncated:budget.n>2000 };
  });
  app.get<{Params:{id:string}; Querystring:{path:string}}>(base+'/file',async(req) => {
    const id=req.params.id, root=workspace(id), path=req.query.path;
    pathParts(path);
    const saved=draft(id,path);
    let original: string;
    try { original=readText(root,path); }
    catch (error) {
      if (!saved) throw error;
      return { path, content:saved.content, base_revision:saved.base_revision, base_ref:saved.base_ref, draft_version:saved.version,
        conflict:true, source_unavailable:true, current_content:null, draft_original:saved.original };
    }
    const base_ref=await head(root);
    const conflict=Boolean(saved && (saved.base_ref!==base_ref || saved.base_revision!==sha(original)));
    return { path, content:saved?.content ?? original, base_revision:sha(original), base_ref, draft_version:saved?.version ?? 0,
      conflict, ...(conflict ? { current_content:original, draft_original:saved!.original } : {}) };
  });
  const saveFile = (reconcile: boolean) => async(req: FastifyRequest<{Params:{id:string}}>) => {
    const b=(req.body ?? {}) as Record<string,unknown>;
    if (typeof b.content!=='string' || typeof b.path!=='string' || !Number.isInteger(b.draft_version)) throw new Refusal(400,'Contenu et version du brouillon requis');
    if (Buffer.byteLength(b.content)>MAX_BYTES) throw new Refusal(413,'Contenu trop volumineux');
    const id=req.params.id, root=workspace(id), original=readText(root,b.path), base_ref=await head(root);
    if (b.base_ref!==base_ref || b.base_revision!==sha(original)) throw new Refusal(409,'Le fichier a changé depuis son ouverture.');
    if (sha(readText(root,b.path))!==sha(original)) throw new Refusal(409,'Le fichier a changé pendant la sauvegarde.');
    db.exec('BEGIN IMMEDIATE');
    try {
      const saved=draft(id,b.path);
      if ((saved?.version ?? 0)!==b.draft_version) throw new Refusal(409,'Un autre onglet a modifié ce brouillon.');
      if (reconcile && !saved) throw new Refusal(409,'Aucun brouillon à réconcilier.');
      if (!reconcile && saved && (saved.base_ref!==base_ref || saved.base_revision!==sha(original))) throw new Refusal(409,'Le brouillon conservé vise une ancienne version du dépôt.');
      const totals=db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(length(CAST(content AS BLOB))),0) AS bytes FROM project_editor_drafts WHERE project_id=? AND path!=?').get(id,b.path) as {n:number;bytes:number};
      if (totals.n>=MAX_DRAFTS || totals.bytes+Buffer.byteLength(b.content)>MAX_TOTAL) throw new Refusal(413,'Limite de brouillons atteinte.');
      // This sequence survives draft deletion; an old tab cannot reuse a version.
      const {last_version:version}=db.prepare('INSERT INTO project_editor_versions VALUES (?,1) ON CONFLICT(project_id) DO UPDATE SET last_version=last_version+1 RETURNING last_version').get(id) as {last_version:number};
      db.prepare('INSERT INTO project_editor_drafts VALUES (?,?,?,?,?,?,?) ON CONFLICT(project_id,path) DO UPDATE SET content=excluded.content, version=excluded.version, base_ref=excluded.base_ref, base_revision=excluded.base_revision, original=excluded.original')
        .run(id,b.path,base_ref,sha(original),original,b.content,version);
      db.exec('COMMIT');
      return { ok:true, path:b.path, draft_version:version, applied:false };
    } catch(error) { if(db.isTransaction) db.exec('ROLLBACK'); throw error; }
  };
  app.post<{Params:{id:string}}>(base+'/file',saveFile(false));
  app.post<{Params:{id:string}}>(base+'/file/reconcile',saveFile(true));
  app.post<{Params:{id:string}}>(base+'/file/discard',async(req) => {
    const b=(req.body ?? {}) as Record<string,unknown>;
    if (typeof b.path!=='string' || typeof b.draft_version!=='number' || !Number.isSafeInteger(b.draft_version) || b.draft_version<=0) throw new Refusal(400,'Chemin et version du brouillon requis');
    workspace(req.params.id); pathParts(b.path);
    // One conditional write protects newer tabs and keeps the version sequence.
    const removed=db.prepare('DELETE FROM project_editor_drafts WHERE project_id=? AND path=? AND version=?').run(req.params.id,b.path,b.draft_version);
    if (removed.changes!==1) throw new Refusal(409,'Ce brouillon a changé ou a déjà été supprimé. Recharge-le avant de décider.');
    return {ok:true,path:b.path,discarded:true,applied:false};
  });
  app.get<{Params:{id:string}}>(base+'/proposals',async(req) => {
    workspace(req.params.id);
    const proposals=db.prepare('SELECT p.*, e.conversation_id, e.snapshot_sha256, v.verified_patch_id FROM patch_proposals p JOIN project_editor_proposals e ON e.patch_id=p.id LEFT JOIN editor_verified_proposals v ON v.source_patch_id=p.id WHERE p.project_id=? ORDER BY p.created_at DESC LIMIT 50').all(req.params.id);
    return { proposals };
  });
  app.post<{Params:{id:string;patchId:string}}>(base+'/proposals/:patchId/verify',async(req,reply) => {
    if (req.body !== undefined && (req.body === null || typeof req.body !== 'object' || Array.isArray(req.body) || Object.keys(req.body).length)) {
      return reply.code(400).send({error:'La vérification ne reçoit ni commande ni résultat du client.'});
    }
    workspace(req.params.id);
    return verifyEditorProposal(req.params.id,req.params.patchId,()=>workspace(req.params.id));
  });
  app.post<{Params:{id:string}}>(base+'/proposals',async(req,reply) => {
    const b=(req.body ?? {}) as { title?:unknown; conversation_id?:unknown };
    const id=req.params.id, root=workspace(id), base_ref=await head(root);
    if (b.conversation_id!==undefined && b.conversation_id!==null && (typeof b.conversation_id!=='string' || getConversation(b.conversation_id)?.project_id!==id)) throw new Refusal(409,'Conversation et projet différents.');
    const drafts=db.prepare('SELECT * FROM project_editor_drafts WHERE project_id=? ORDER BY path').all(id) as unknown as Draft[];
    const changed=drafts.filter(d=>d.content!==d.original);
    if (!changed.length) throw new Refusal(409,'Aucun brouillon modifié.');
    for(const d of changed) {
      if(d.base_ref!==base_ref || d.base_revision!==sha(readText(root,d.path))) throw new Refusal(409,'Dépôt modifié ; proposition refusée.');
      // A proposal is against HEAD, never against an uncommitted human edit.
      const {stdout}=await runWorkspaceBootstrapGit(root,['show',`${base_ref}:${d.path}`]);
      if(stdout!==d.original) throw new Refusal(409,'Le fichier contient des changements non commités.');
    }
    // Recheck after the asynchronous Git reads, before the synchronous transaction.
    if(await head(root)!==base_ref || changed.some(d=>draft(id,d.path)?.version!==d.version || sha(readText(root,d.path))!==d.base_revision)) throw new Refusal(409,'Brouillon modifié pendant la préparation.');
    const diff=changed.map(draftDiff).join(''), snapshot=sha(diff);
    db.exec('BEGIN IMMEDIATE');
    try {
      // A second server can save between the optimistic read and this lock.
      if(changed.some(d=>draft(id,d.path)?.version!==d.version)) throw new Refusal(409,'Brouillon modifié pendant la préparation.');
      const patch=createPatchProposal({projectId:id,title:typeof b.title==='string'&&b.title.trim()?b.title.trim().slice(0,200):'Modifications de l’éditeur',diffText:diff,baseRef:base_ref,author:'user',verification:'unverified'});
      db.prepare('INSERT INTO project_editor_proposals VALUES (?,?,?)').run(patch.id,b.conversation_id as string ?? null,snapshot);
      for(const d of changed) db.prepare('DELETE FROM project_editor_drafts WHERE project_id=? AND path=? AND version=?').run(id,d.path,d.version);
      db.exec('COMMIT');
      insertAuditEvent('editor.proposal.created','user',{projectId:id,patchId:patch.id,conversationId:b.conversation_id ?? null,snapshot_sha256:snapshot,files:changed.length});
      return reply.code(201).send({patch,snapshot_sha256:snapshot,applied:false});
    } catch(error) { if(db.isTransaction) db.exec('ROLLBACK'); throw error; }
  });
}
