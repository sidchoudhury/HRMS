# INDO HRMS — remaining tasks and known limitations

## Needs you
- **Custom domain `hrms.zkcindia.com`:** attached to the Vercel project but unverified. In Cloudflare → zkcindia.com → DNS add
  `TXT _vercel = vc-domain-verify=hrms.zkcindia.com,4a9b07304b50a55ee2ac` and `CNAME hrms → 34888410461a4879.vercel-dns-017.com` (DNS only, grey cloud).
  The Cloudflare connector could not connect from the build session, so this was not done for you.
- Review and merge the `claude/enterprise-phase1` pull request; deployment runs migration 4 automatically (with a backup first).
- After deployment, choose the selfie policy in Attendance → Selfie Review (default is **optional**, so nothing changes for staff until HR sets it).
- Test the camera on real phones (Android Chrome, iPhone Safari) and report anything odd.
- Professional review of statutory payroll rules before relying on them.

## Known limitations of the photo work
- A selfie is a deterrent, not proof of identity. No facial recognition is done (not authorised).
- The live-capture token stops ordinary gallery uploads and replays, but a technically skilled user could script the API; treat selfies as evidence for review.
- A rejected selfie does not change attendance or pay by itself; HR acts through a correction.
- Break and field-visit selfies are not built yet.
- Photo bytes are stored outside the SQLite snapshot. Locally they are files under `HRMS_DATA_DIR/files`; on Vercel they are rows in `hrms_files`.
  SQLite backups do **not** include photo files: back up that folder, or rely on Neon point-in-time recovery on Vercel.
- Retention clean-up runs at server start-up (no scheduler yet).

## Backlog
See `IMPLEMENTATION_PLAN.md` (roles, workflow engine v2, leave policy engine, bulk import, MFA, payroll stages, LWF/arrears/Form 16,
performance and learning depth, reports export, offline mobile queue, multi-company).
