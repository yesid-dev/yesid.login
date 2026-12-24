/**
 * The only way Login reaches a Site's GitHub repository. The Content file guard, the closed GraphQL list, repository
 * tokens, editor attribution, the shared rate budget and the edit log all run in here, so no caller can skip one.
 *
 * - `handleRest` and `handleGraphql` relay the Editor's own requests.
 * - `siteRepository` reads and saves a Site's Content files for the rest of the Worker.
 * - `isContentPath` tells whether a path is a Content file; it grants nothing.
 */
export { handleRest, handleGraphql } from './internal/relay.ts';
export { siteRepository, Refused, Unavailable, type SiteRepository, type Snapshot } from './internal/repository.ts';
export { isContentPath } from './internal/content.ts';
export type { Member } from './internal/github.ts';
export type { Site, RelaySite } from './internal/content.ts';
