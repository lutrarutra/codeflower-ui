// What a window shows of an agent the sandbox runs from outside its image and
// does not have yet: whether it can install it here, and how the install goes.
import type { AgentState } from '../../client/workerConnection.ts';
import { fileSize } from './format.ts';

export interface InstallView {
  /** The short tag beside the agent's name. */
  tag: string;
  /** The line under it. */
  detail: string;
  /** Install (or try again) is offered. */
  canInstall: boolean;
  installing: boolean;
  /** 0 to 1 while the size is known; undefined while it is not. */
  fraction?: number;
}

/** How an agent that cannot run here shows; undefined for one that can. */
export function installView(agent: AgentState): InstallView | undefined {
  if (!agent.unavailable) return undefined;
  const install = agent.install;
  if (!install) return { tag: "can't run here", detail: agent.unavailable, canInstall: false, installing: false };
  if (install.state === 'installing') {
    const received = install.received ?? 0;
    const total = install.total ?? 0;
    const size = total > 0 ? ` ${fileSize(received)} of ${fileSize(total)}` : received > 0 ? ` ${fileSize(received)}` : '';
    return {
      tag: 'installing',
      detail: `Installing ${agent.name} ${install.version}…${size}`,
      canInstall: false,
      installing: true,
      fraction: total > 0 ? Math.min(1, received / total) : undefined
    };
  }
  if (install.state === 'error') {
    return { tag: 'not installed', detail: `Could not install ${agent.name}: ${install.message ?? 'unknown error'}`, canInstall: install.available, installing: false };
  }
  return {
    tag: 'not installed',
    detail: install.available
      ? `${agent.name} ${install.version} is not installed in this sandbox yet.`
      : agent.unavailable,
    canInstall: install.available,
    installing: false
  };
}
