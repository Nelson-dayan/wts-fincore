# WTS-FinCore — Database Backup and Disaster Recovery Plan

> **Status:** MongoDB Atlas cluster (`cluster0.kgycqj2.mongodb.net`) identified from `.env` (`MONGO_URI`). Actual Atlas tier, snapshot schedule, and PITR settings are **BLOCKED** (no Atlas API/Console access in this workspace).

---

## 1. Backup & Retention Strategy (Recommended for Production Financial Data)

| Control | Target Standard (MongoDB Atlas) | Verification Status |
|---|---|---|
| **Continuous Backup / PITR** | Enabled (Continuous Cloud Backup with oplog) | **BLOCKED** (verify in Atlas Console) |
| **Snapshot Frequency** | Hourly / Every 6 hours + Daily snapshots | **BLOCKED** (verify in Atlas Console) |
| **Retention Period** | Daily: 30 days; Weekly: 12 weeks; Monthly: 12 months | **RECOMMENDED** |
| **Encryption** | AES-256 at rest (Atlas managed or AWS KMS CMK) + TLS 1.2+ in transit | **RECOMMENDED** |
| **RPO / RTO Targets** | **RPO:** <= 5 minutes (with PITR) / **RTO:** <= 30 minutes | **RECOMMENDED** |

---

## 2. Recovery & Point-in-Time Restore (PITR) Procedure

1. **Declare Incident & Freeze Writes:** Put application in maintenance mode or disable mutating traffic if data corruption occurred.
2. **Select Restore Target:** In MongoDB Atlas Console → *Backup* → *Restore*, choose **Point-in-Time** (exact timestamp before incident) or latest verified snapshot.
3. **Restore to Staging / New Cluster First (Never Overwrite Blindly):** Restore into an isolated target cluster (`staging-restore-verify`) first to inspect integrity.
4. **Verify Financial & Operational Integrity:**
   - Run `npx tsx scripts/migrate.ts` (verify migration version table `migrations` is intact).
   - Verify `InvoiceModel`, `PaymentModel`, `PaymentAllocationModel`, `AccountModel`, `LedgerEntryModel`, and `CompanyModel` counts and balances match pre-incident expectations.
   - Verify `RevokedSessionModel` and `UserModel` (`isActive`, `role`) are intact.
5. **Re-point Application & Verify:** Update `MONGO_URI` in Amplify/Secrets Manager (requires approval), redeploy/restart compute, and verify `GET /api/health` returns `200 { status: "ok", db: "up" }`.

---

## 3. Staging Restore Drill (Monthly / Pre-Release)

1. Trigger an Atlas snapshot restore into the dedicated test/staging database (`MONGODB_URI_TEST`).
2. Run `npx tsx scripts/migrate.ts` and `npx tsx scripts/security-authorization-matrix-test.ts`.
3. Record actual restore duration against the 30-minute RTO target.
