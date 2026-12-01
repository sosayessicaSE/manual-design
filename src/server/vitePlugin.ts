/**
 * Local mode: serves the capture API (src/server/api.ts) from the Vite dev server on localhost.
 * Captures use your installed Chrome/Edge and may reach local addresses (your own dev sites).
 * Snapshots and edits are saved in ./snapshots.
 */
import type { Plugin, ViteDevServer } from 'vite';
import path from 'node:path';
import { createApi } from './api';
import { FileStore } from './store';

export function manualDesignApi(): Plugin {
  return {
    name: 'manual-design-api',
    configureServer(server: ViteDevServer) {
      const handle = createApi({
        mode: 'local',
        store: new FileStore(path.resolve(process.env.MD_SNAPSHOT_DIR ?? 'snapshots')),
        extensionIds: process.env.MD_EXTENSION_IDS?.split(',').filter(Boolean),
      });
      server.middlewares.use((req, res, next) => { void handle(req, res, next); });
    },
  };
}
