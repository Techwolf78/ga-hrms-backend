# GA-HRMS Migration & Architecture Status

> **Last Updated:** 2026-12-01  
> **Scope:** Migration of `ga-hrms` (React + Vite) from Firebase/localStorage to `ga-hrms-backend` (Express + TypeScript + Prisma + PostgreSQL).

---

## 1. Finalized Production Stack
- **Frontend (`ga-hrms`):** React + Vite + TypeScript (hosted on GoDaddy).
- **Backend (`ga-hrms-backend`):** Node.js + Express + TypeScript + Prisma ORM + Zod validation + JWT Auth.
- **Database:** PostgreSQL (`postgres:16-alpine` via Docker locally; self-hosted on 2 GB RAM AWS Lightsail Mumbai VPS in prod with daily `pg_dump` backups to Cloudflare R2).
- **File Storage:** Cloudflare R2 (S3-compatible SDK, 10 GB free tier).
- **Email:** Microsoft 365 / Outlook (`hrms@grypgoancnamdiy.co.in` via SMTP / Microsoft Graph API).

---

## 2. What Has Changed & Is Live Now

### `ga-hrms-backend`
- **Git Branches:**
  - `legacy` — preserves the original 68 Spring Boot files.
  - `main` — cleaned (`bfac08f`) and scaffolded with the Express + TypeScript + Prisma + Zod codebase.
- **Database & Migrations:**
  - `docker-compose.yml` runs `ga-hrms-postgres` (`postgres:16-alpine`) on `localhost:5432`, database `ga_hrms` (`postgres` / `postgres`).
  - `prisma/schema.prisma` defines all HRMS models: `User`, `Company`, `CompanySettings`, `Branch`, `Department`, `Designation`, `Employee`, `EmployeeDocument`, `Shift`, `AttendanceRecord`, `PunchLog`, `AttendanceRegularization`, `LeaveType`, `LeaveBalance`, `LeaveRequest`, `Holiday`, `SalaryStructure`, `PayrollRecord`, `Payslip`, `JobPosting`, `Candidate`, `CompanyAsset`, `PerformanceGoal`, `KeyResult`, `AppraisalReview`, `OnboardingConfig`, `CandidateDossier`, `NotificationItem`, `AuditLog`.
  - Initial migration `20261201130113_init` applied.
- **Seed (`prisma/seed.ts` + `prisma/seed-data.json`):**
  - Standalone, idempotent seed script (`npm run prisma:seed`).
  - Seeded **33 employees**, **670 attendance records** + punch logs, **33 payroll records** + payslips, branches, 5 departments (including `dept-sales` for `job-04`), designations, shifts, leave types, leave balances, holidays, jobs, candidates, assets, goals, appraisals, onboarding config, and dossier.
  - Seeded **5 auth users** (dev password: `Password@123`):
    - `ajay.pawar@ga-hrms.io` (`SUPER_ADMIN`, `EMP-1001`)
    - `priya.sharma@ga-hrms.io` (`HR_ADMIN`, `EMP-1002`)
    - `rajesh.kulkarni@ga-hrms.io` (`MANAGER`, `EMP-1003`)
    - `ananya.iyer@ga-hrms.io` (`EMPLOYEE`, `EMP-1004`)
    - `ramesh.patil@ga-hrms.io` (`EMPLOYEE`, `EMP-1033`)
- **Implemented Endpoints (`http://localhost:4000`):**
  - `GET /health` — DB connectivity check (`SELECT 1`).
  - `POST /api/auth/login` — Email + password login returning JWT + user profile.
  - `GET /api/auth/me` — Authenticated user profile via `Bearer <token>`.

### `ga-hrms` (Frontend)
- **`.env`:** Added `VITE_API_URL=http://localhost:4000/api`.
- **`src/lib/apiClient.ts`:** Typed `apiRequest` wrapper managing JWT in `localStorage` (`ga_hrms_token`), attaching `Authorization: Bearer <token>`, and clearing the token on `401`.
- **`src/lib/authContext.tsx`:** Wired `loginWithEmailPassword`, session hydration (`GET /auth/me`), and `logout` to `ga-hrms-backend` (replaced Firebase Auth in `authContext.tsx`).
- **Remaining Local State:** `src/lib/hrmsContext.tsx` still uses `localStorage` + `src/lib/seedData.ts` until the remaining backend modules are built and wired.

---

## 3. Local Development Commands

### Start Backend (`ga-hrms-backend`)
```powershell
docker compose up -d
npm run dev
```

### Start Frontend (`ga-hrms`)
```powershell
npm run dev
```

---

## 4. Remaining Migration Roadmap
1. **Organization & Employees API** (`/api/company`, `/api/branches`, `/api/departments`, `/api/designations`, `/api/employees`, `/api/settings`) + wire `hrmsContext.tsx`.
2. **Attendance & Shifts API** (`/api/shifts`, `/api/attendance`, `/api/regularizations`).
3. **Leaves & Holidays API** (`/api/leave-types`, `/api/leave-balances`, `/api/leave-requests`, `/api/holidays`).
4. **Payroll & Payslips API** (`/api/salary-structures`, `/api/payroll`, `/api/payslips`).
5. **Recruitment (ATS), Assets, Performance & Onboarding APIs**.
6. **Cloudflare R2** presigned upload/download integration & **Microsoft 365** email notifications.
7. **Remove remaining Firebase dependencies** from `ga-hrms` once all modules are migrated.

