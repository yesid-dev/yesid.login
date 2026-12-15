/** The one repository, branch and set of content files an editor session may touch. */
export interface Site {
  owner: string;
  repo: string;
  branch: string;
  /** Whole-path patterns. Folders alone are not enough: code can sit beside content. */
  contentFiles: readonly RegExp[];
}

export interface RelaySite extends Site {
  slug: string;
  installation_id: string;
}

export interface GraphqlBody {
  query?: unknown;
  variables?: Record<string, unknown>;
  operationName?: unknown;
}

export function isContentPath(path: string, site: Site): boolean {
  if (path.split('/').some((part) => part === '..' || part === '.')) return false;
  return site.contentFiles.some((pattern) => pattern.test(path));
}
