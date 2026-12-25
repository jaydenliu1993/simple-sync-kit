export const WORKER_PROXY_VERSION = '1.0.0';

export {
  handleWebDavProxy,
  createWebDavProxyWorker,
  DEFAULT_UPSTREAM_ORIGIN,
  DEFAULT_PATH_PREFIX,
  DEFAULT_USER_AGENT,
} from './proxy';
export type { WebDavProxyOptions, WebDavProxyWorker, WorkerEnv } from './proxy';
