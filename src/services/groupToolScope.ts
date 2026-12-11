import { AsyncLocalStorage } from 'node:async_hooks';
import { getNameSeparator } from '../config/index.js';
import type { ServerConfigWithName } from '../dao/ServerDao.js';
import type { IGroup, IGroupServerConfig, ServerInfo } from '../types/index.js';
import { publishedGroupTools } from '../utils/groupToolPublication.js';
import { findToolConfig } from '../utils/toolConfig.js';
import { RequestContextService } from './requestContextService.js';

type Grant = { server: ServerConfigWithName; tools: Set<string> };
const scope = new AsyncLocalStorage<{ groupId: string; grants: Map<string, Grant> }>();

export const withPublishedGroupTools = <T>(
  group: IGroup,
  definitions: ServerConfigWithName[],
  action: () => T,
): T => {
  const byName = new Map(definitions.map((server) => [server.name, server]));
  const excluded = new Set(RequestContextService.getInstance().getBearerKeyExclusions());
  const grants = new Map<string, Grant>();
  for (const entry of group.servers) {
    if (typeof entry === 'string' || excluded.has(entry.name)) continue;
    const server = byName.get(entry.name);
    const tools = publishedGroupTools(group, entry, server);
    if (server && tools) grants.set(entry.name, { server, tools: new Set(tools) });
  }
  return scope.run({ groupId: group.id, grants }, action);
};

export const hasPublishedServer = (server: ServerConfigWithName) => {
  const grant = scope.getStore()?.grants.get(server.name);
  return !!grant && server.id === grant.server.id && server.owner === grant.server.owner;
};

/** Project only the selected tool descriptors, even after a runtime refresh or credential lease. */
export const getPublishedGroupServer = (
  group: IGroup,
  entry: IGroupServerConfig,
  info: ServerInfo,
): ServerInfo | undefined => {
  const active = scope.getStore();
  if (active?.groupId !== group.id) return;
  const grant = active.grants.get(info.name);
  if (!grant || info.config?.id !== grant.server.id || info.owner !== grant.server.owner) return;
  const tools = publishedGroupTools(group, entry, grant.server);
  if (!tools) return;
  const allowed = new Set(
    tools.filter((t) => grant.tools.has(t)).map((t) => `${info.name}${getNameSeparator()}${t}`),
  );
  return new Proxy(info, {
    get(target, prop) {
      if (prop === 'tools') {
        const names = target.tools.map((tool) => tool.name);
        return target.tools.filter(
          (tool) =>
            allowed.has(tool.name) &&
            findToolConfig(grant.server.tools, info.name, tool.name, names)?.enabled !== false,
        );
      }
      if (prop === 'prompts' || prop === 'resources' || prop === 'resourceTemplates') return [];
      return Reflect.get(target, prop);
    },
  });
};
