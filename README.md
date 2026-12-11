# All About Pet Picklist (Cloudflare branch)

Web นำเข้าใบออเดอร์ และเตรียมแพ็ก
Independent HTTPS website with employee authentication and isolated storage. On Cloudflare, registration requires the private store team code; existing unverified accounts must enter it on their first login to use the staff queue. Importer, picker, packer share history and stage changes. Admin uses the private provisioned login, not a public role. Legacy records remain isolated from verified employees.
 
## Render
Deploy from a new private repository. Blueprint `render.yaml` creates a separate free Node web service and free PostgreSQL instance in Singapore. Free databases expire after 30 days; upgrade/back up before using real operations. Never connect to the main store database. In the Blueprint enter a unique owner login and strong owner password (at least 12 chars). Keep the generated pepper stable across deploys. The owner account is initialized at first boot, not reset every deploy. Public users cannot register as admin. All uploads and state persist in PostgreSQL. Existing Sites trial accounts do not migrate; staff re-register on the new site.
 
Build: `npm install --omit=dev && npm run build`  
Start: `npm start`  
Health: `/healthz`  
Tests: `npm test` (in-memory SQLite worker tests).

## Cloudflare + Backblaze B2 migration staging
Do not connect this branch to the existing Render service. Deploy to a new Worker named `all-about-pet-picklist` with a separate D1 database and a dedicated private Backblaze B2 bucket. Set production branch to `cloudflare-migration` and run `npm run deploy:cloudflare` (build and deploy, then apply D1 schema). R2 is not used or needed. Do not expose the B2 bucket publicly. Configure `B2_KEY_ID`, `B2_APPLICATION_KEY`, and `B2_BUCKET_NAME` only as runtime secrets. Generate a single-bucket application key with read/write/list/delete capabilities (not master/account-wide). The app reserves at most 8.5 decimal GB of its dedicated bucket; do not put unrelated files in the same account. Provider free-tier quotas and downloads are separate limitations. Supply `PICKLIST_PASSWORD_PEPPER`, `PICKLIST_ADMIN_LOGIN`, and `PICKLIST_ADMIN_PASSWORD` as private runtime secrets before enabling staff login. For existing account migration the raw Render password pepper must be preserved exactly; do not create a new one if migrating existing hashes. Existing Render data is not automatically migrated by deployment. Plan and verify a protected data copy before cutting over.
The public page loads without bundling PDF libraries; version-pinned libraries are downloaded directly from the CDN by the browser with SHA-256 verification or Subresource Integrity. Same-origin PDF.js endpoints are a secondary fallback. No order data is sent to the CDN. The 15-minute retention job removes only files and product images in completed rounds after 14 days, retaining the summary and event history. Work in progress never expires. Set the private runtime secret PICKLIST_TEAM_CODE (minimum 12 characters) before deployment. The Cloudflare Worker requires it for new registrations and first-time activation of existing unverified accounts. Previously unverified sessions cannot open work queues. Rotate the code if shared outside the store; established employee accounts continue using their own passwords.
Tests: `npm test` and `npm run test:cloudflare`.
