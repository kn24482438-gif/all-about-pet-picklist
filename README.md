# All About Pet Picklist (Cloudflare branch)

Web นำเข้าใบออเดอร์ และเตรียมแพ็ก
Independent public HTTPS website, own employee authentication and a separate PostgreSQL database. No ChatGPT or main-store dependency. Public self-registration gives immediate access only to the shared trial queue; use synthetic PDFs without personal information. Importer, picker, packer share history and stage changes. Admin uses the private provisioned login, not a public role.
 
## Render
Deploy from a new private repository. Blueprint `render.yaml` creates a separate free Node web service and free PostgreSQL instance in Singapore. Free databases expire after 30 days; upgrade/back up before using real operations. Never connect to the main store database. In the Blueprint enter a unique owner login and strong owner password (at least 12 chars). Keep the generated pepper stable across deploys. The owner account is initialized at first boot, not reset every deploy. Public users cannot register as admin. All uploads and state persist in PostgreSQL. Existing Sites trial accounts do not migrate; staff re-register on the new site.
 
Build: `npm install --omit=dev && npm run build`  
Start: `npm start`  
Health: `/healthz`  
Tests: `npm test` (in-memory SQLite worker tests).

## Cloudflare migration staging
Do not connect this branch to the existing Render service. Deploy to a new Worker named `all-about-pet-picklist` with distinct D1 and private R2 resources. Set production branch to `cloudflare-migration` and run `npm run deploy:cloudflare` (build and deploy, then apply D1 schema). R2 must be enabled on the Cloudflare account. Do not expose the R2 bucket publicly. Supply `PICKLIST_PASSWORD_PEPPER`, `PICKLIST_ADMIN_LOGIN`, and `PICKLIST_ADMIN_PASSWORD` as private runtime secrets before enabling staff login. For existing account migration the raw Render password pepper must be preserved exactly; do not create a new one if migrating existing hashes. Existing Render data is not automatically migrated by deployment. Plan and verify a protected data copy before cutting over.
The static public page is served separately from APIs. The hourly retention job removes only files and product images in completed rounds after 90 days, retaining the summary and event history. Work in progress never expires. The admin can explicitly mark trusted staff accounts as real-work accounts; new public signups remain trial-only.
Tests: `npm test` and `npm run test:cloudflare`.
