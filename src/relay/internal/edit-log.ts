import type { SiteRun } from './github.ts';

/** Who changed which Content files, by internal ID. `source` names the Connected app; Editor saves leave it empty. */
export const logEdit = ({ env, ctx, site }: SiteRun, edit: { editorId: string; paths: string[]; oid?: string; source?: string }): void =>
  ctx.waitUntil(env.DB.prepare('INSERT INTO edit_log (editor_id, repository, branch, paths, commit_oid, site_slug, source) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(edit.editorId, `${site.owner}/${site.repo}`, site.branch, JSON.stringify(edit.paths), edit.oid ?? null, site.slug, edit.source?.slice(0, 200) ?? null).run());
