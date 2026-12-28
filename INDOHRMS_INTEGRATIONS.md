# INDOHRMS: Integrations

**Rule:** an integration is listed as LIVE only when it has run against the real system in production. Everything else is a contract, a test adapter or not started. No integration added in this branch sends anything outside HRMS.

| System | Purpose | Status | What exists | What is needed before it can go live |
|---|---|---|---|---|
| IndoERP | Company, branch and bank master data into HRMS | **Pull adapter built; live status unverified on this branch** | `server/erp.ts`: push endpoint guarded by `ERP_SYNC_KEY`, optional pull from `ERP_SYNC_URL` (read-only master data) | Confirm the production keys are set and a sync has run (Settings → ERP) |
| IndoAccounts | Payroll journal posting | **Test adapter only** | `server/journal.ts`: balanced, idempotent journal plus a posting outbox (`erp_postings`). The writer is a mock. | IndoAccounts posting API, credentials (owner-approved) and ledger mapping sign-off |
| IndoOwner | Central owner app: privacy-classified headcount, approvals | **Contract (below)** | Owner endpoints in this branch can serve as the source | IndoOwner API, service identity, owner approval |
| IndoTask | Exit-clearance and onboarding tasks | **Contract (below)** | none | IndoTask API |
| IndoGate | Gate passes, visitor/attendance events | **Not started** | HRMS has its own gate-pass module | IndoGate event schema |
| IndoDocs | Employee document folders with privacy | **Not started** | KYC documents stored in HRMS | IndoDocs folder API and an access-control mapping |
| IndoCRM / IndoSourcing / IndoTrade | Sales/purchase/trade staff references | **Not started** | none | Defined use case |

## Privacy rules every integration must follow
- **Level 4 employees** are never sent to any integration except IndoOwner (owner-scoped identity) and the accounting journal. The journal is aggregated by ledger, never per person.
- **Level 3 employees** are sent only to systems where the receiving user has a matching grant. The default is none.
- **Level 2 salary amounts** are never sent outside payroll/accounting.
- **No banking credentials:** no banking passwords, OTPs or PINs are ever collected or sent. No live money transfer.
- **Testing:** no external notifications and no real payments. Tests use in-process mocks only.

## Contract: IndoOwner (draft)
```
GET  /api/v1/integrations/indoowner/summary   (service token; owner-scoped)
→ { as_of, headcount: { L1, L2, L3, L4 }, pending_owner_approvals: [...], payroll: { month, status, totals_owner_view } }
POST /api/v1/integrations/indoowner/decision  { kind: 'payroll'|'privacy'|'grant', id, decision, note }
```
- **Not implemented yet.**
- Needs a service identity bound to an owner account, and the same step-up rule for sensitive decisions.

## Contract: IndoTask (draft)
```
HRMS → IndoTask   POST /tasks  { idempotency_key: 'exit:<resignation_id>:<item>', title, assignee_ref, due_on, links: { hrms: '/exit/<id>' } }
IndoTask → HRMS   POST /api/v1/integrations/indotask/status  { idempotency_key, status: 'done'|'blocked', by, at }
```
- **Not implemented yet.**
- L3/L4 exit tasks carry no employee name, only a reference the assignee resolves inside HRMS if authorised.
