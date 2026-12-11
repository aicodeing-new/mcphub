import type { IGroup, IGroupServerConfig, ServerConfig } from '../types/index.js';
import { isLegacyServerId } from './serverIdentity.js';

/** A name-only group member or a wildcard never delegates access to a private server. */
export const publishedGroupTools = (
  group: IGroup,
  entry: IGroupServerConfig,
  server: ServerConfig | undefined,
): string[] | undefined => {
  if (
    (group.visibility !== 'public' && group.visibility !== 'group') ||
    !group.owner ||
    group.owner !== server?.owner ||
    !server.id ||
    entry.publishedServerId !== server.id ||
    isLegacyServerId(server.id, entry.name) ||
    server.enabled === false ||
    !Array.isArray(entry.tools) ||
    !entry.tools.length ||
    !entry.tools.every((name) => typeof name === 'string' && name.length > 0)
  )
    return undefined;
  return entry.tools;
};
