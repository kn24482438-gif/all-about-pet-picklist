# All About Pet Picklist (standalone)

Web นำเข้าใบออเดอร์ และเตรียมแพ็ก
Independent public HTTPS website, own employee authentication and a separate PostgreSQL database. No ChatGPT or main-store dependency. Public self-registration gives immediate access only to the shared trial queue; use synthetic PDFs without personal information. Importer, picker, packer share history and stage changes. Admin uses the private provisioned login, not a public role.
 
## Render
Deploy from a new private repository. Blueprint `render.yaml` creates a separate free Node web service and free PostgreSQL instance in Singapore. Free databases expire after 30 days; upgrade/back up before using real operations. Never connect to the main store database. In the Blueprint enter a unique owner login and strong owner password (at least 12 chars). Keep the generated pepper stable across deploys. The owner account is initialized at first boot, not reset every deploy. Public users cannot register as admin. All uploads and state persist in PostgreSQL. Existing Sites trial accounts do not migrate; staff re-register on the new site.
 
Build: `npm install --omit=dev && npm run build`  
Start: `npm start`  
Health: `/healthz`  
Tests: `npm test` (in-memory SQLite worker tests).
