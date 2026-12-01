/** Where the capture API lives. Empty means same origin (`npm run dev`, `npm start`). The hosted site sets
 *  VITE_API_URL at build time to the capture server's address; that server must list the site in MD_ALLOWED_ORIGINS. */
export const API_BASE = String(import.meta.env.VITE_API_URL ?? '').trim().replace(/\/+$/, '');
