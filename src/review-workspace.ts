import { realpath } from 'node:fs/promises';
import { workspaceConfiguration } from './workspace.js';
import { inspect } from './inspect.js';
import { errorResult } from './output.js';
import { sourceRoots } from './files.js';

// Homepage guidance reads configuration and directory metadata only. It is not
// command discovery, input fingerprinting, a host probe or a readiness verdict.
export async function reviewWorkspaceEntry(root: string) {
  let current;
  try {
    current = await workspaceConfiguration(root);
  } catch (error) {
    return {
      state: 'invalid' as const,
      issue: errorResult(error, 'review').error,
      executed: false,
    };
  }
  if (!current.config) return { state: 'absent' as const, executed: false };
  const recorded = {
    name: current.config.name,
    ...(current.config.displayName ? { displayName: current.config.displayName } : {}),
    sourceCount: current.config.sources.length,
  };
  try {
    await sourceRoots(current.root, current.config);
  } catch (error) {
    return {
      state: 'unavailable' as const,
      ...recorded,
      issue: errorResult(error, 'review').error,
      executed: false,
    };
  }
  return { state: 'recorded' as const, ...recorded, executed: false };
}

export async function reviewWorkspace(root: string, includeUnconnected = false) {
  root = await realpath(root);
  let state: 'absent' | 'valid' | 'invalid' = 'absent',
    config = null,
    configurationIssue = null,
    discovery = null,
    discoveryIssue = null;
  try {
    const current = await workspaceConfiguration(root);
    config = current.config;
    state = config ? 'valid' : 'absent';
  } catch (error) {
    state = 'invalid';
    configurationIssue = errorResult(error, 'review').error;
  }
  try {
    discovery = await inspect(root, { includeUnconnected });
  } catch (error) {
    discoveryIssue = errorResult(error, 'inspect').error;
  }
  return { root, state, config, configurationIssue, discovery, discoveryIssue, executed: false };
}
