import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import {
  PrismaClient,
  UserRole,
  EmploymentStatus,
  EmploymentType,
  Gender,
  WorkMode,
} from "@prisma/client";

const prisma = new PrismaClient();

interface RawEmployeeRow {
  employeeCode: string;
  fullName: string;
  officialEmail: string;
  department: string;
  designation: string;
  branch: string;
  accountStatus: string;
  noticePeriod: string;
  phone: string;
  reportingManager: string;
  reportingManagerEmail: string;
  presentAddress: string;
  permanentAddress: string;
  fatherName: string;
  motherName: string;
  gender: string;
  doj: string;
  dob: string;
  location: string;
  maritalStatus: string;
  spouseName: string;
  emergencyContact: string;
  personalEmail: string;
  qualification: string;
  aadhaar: string;
  pan: string;
  accountHolderName: string;
  bankName: string;
  accountNumber: string;
  ifscCode: string;
  nominee: string;
  esicNo: string;
  uanNo: string;
  bloodGroup: string;
  dateOfLeaving: string;
  appVersion: string;
  appPlatform: string;
}

const SUPER_ADMIN_CODES = new Set(["SuperAdmin", "GA01", "GA02", "GA03"]);
const HR_ADMIN_CODES = new Set(["GA137"]);
const MANAGER_CODES = new Set(["GA06", "GA26", "GA62", "GA85"]);

function clean(val: string | undefined): string {
  return (val ?? "").trim();
}

function cleanNullable(val: string | undefined): string | null {
  const s = clean(val);
  if (!s || s === "-" || s.toUpperCase() === "NA" || s.toLowerCase() === "na") {
    return null;
  }
  return s;
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function splitName(fullName: string): {
  firstName: string;
  middleName: string | null;
  lastName: string;
} {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: "Employee", middleName: null, lastName: "" };
  if (parts.length === 1) return { firstName: parts[0], middleName: null, lastName: "" };
  if (parts.length === 2) return { firstName: parts[0], middleName: null, lastName: parts[1] };
  return {
    firstName: parts[0],
    middleName: parts.slice(1, -1).join(" "),
    lastName: parts[parts.length - 1],
  };
}

function parseGender(raw: string): Gender {
  const g = clean(raw).toLowerCase();
  if (g === "male" || g === "m") return Gender.MALE;
  if (g === "female" || g === "f") return Gender.FEMALE;
  return Gender.OTHER;
}

function parseNoticePeriodDays(raw: string): number | null {
  const match = clean(raw).match(/\d+/);
  return match ? Number(match[0]) : null;
}

function parseAddressParts(address: string | null): {
  city: string | null;
  state: string | null;
  pincode: string | null;
} {
  if (!address) return { city: null, state: null, pincode: null };
  const parts = address
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  const pincodeMatch = address.match(/\b\d{6}\b/);
  const pincode = pincodeMatch ? pincodeMatch[0] : null;
  const state = parts.length >= 2 ? parts[parts.length - 2] : null;
  const city = parts.length >= 3 ? parts[parts.length - 3] : null;
  return { city, state, pincode };
}

function resolveUserRole(employeeCode: string): UserRole {
  if (SUPER_ADMIN_CODES.has(employeeCode)) return UserRole.SUPER_ADMIN;
  if (HR_ADMIN_CODES.has(employeeCode)) return UserRole.HR_ADMIN;
  if (MANAGER_CODES.has(employeeCode)) return UserRole.MANAGER;
  return UserRole.EMPLOYEE;
}

function parseTsvRows(filePath: string): RawEmployeeRow[] {
  const raw = fs.readFileSync(filePath, "utf8");
  const lines = raw.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length < 2) {
    throw new Error("real-employees.tsv has no employee rows");
  }

  return lines.slice(1).map((line) => {
    const c = line.split("\t");
    return {
      employeeCode: clean(c[0]),
      fullName: clean(c[1]),
      officialEmail: clean(c[2]).toLowerCase(),
      department: clean(c[3]),
      designation: clean(c[4]),
      branch: clean(c[5]),
      accountStatus: clean(c[6]),
      noticePeriod: clean(c[7]),
      phone: clean(c[8]),
      reportingManager: clean(c[9]),
      reportingManagerEmail: clean(c[10]).toLowerCase(),
      presentAddress: clean(c[11]),
      permanentAddress: clean(c[12]),
      fatherName: clean(c[13]),
      motherName: clean(c[14]),
      gender: clean(c[15]),
      doj: clean(c[16]),
      dob: clean(c[17]),
      location: clean(c[18]),
      maritalStatus: clean(c[19]),
      spouseName: clean(c[20]),
      emergencyContact: clean(c[21]),
      personalEmail: clean(c[22]).toLowerCase(),
      qualification: clean(c[23]),
      aadhaar: clean(c[24]),
      pan: clean(c[25]),
      accountHolderName: clean(c[26]),
      bankName: clean(c[27]),
      accountNumber: clean(c[28]),
      ifscCode: clean(c[29]),
      nominee: clean(c[30]),
      esicNo: clean(c[31]),
      uanNo: clean(c[32]),
      bloodGroup: clean(c[33]),
      dateOfLeaving: clean(c[34]),
      appVersion: clean(c[35]),
      appPlatform: clean(c[36]),
    };
  });
}

async function purgeDummyData() {
  await prisma.auditLog.deleteMany();
  await prisma.notificationItem.deleteMany();
  await prisma.punchLog.deleteMany();
  await prisma.attendanceRecord.deleteMany();
  await prisma.attendanceRegularization.deleteMany();
  await prisma.leaveRequest.deleteMany();
  await prisma.leaveBalance.deleteMany();
  await prisma.payslip.deleteMany();
  await prisma.payrollRecord.deleteMany();
  await prisma.salaryStructure.deleteMany();
  await prisma.appraisalReview.deleteMany();
  await prisma.keyResult.deleteMany();
  await prisma.performanceGoal.deleteMany();
  await prisma.companyAsset.deleteMany();
  await prisma.candidateDossier.deleteMany();
  await prisma.employeeDocument.deleteMany();
  await prisma.user.deleteMany();
  await prisma.employee.deleteMany();
  await prisma.candidate.deleteMany();
  await prisma.jobPosting.deleteMany();
  await prisma.designation.deleteMany();
  await prisma.department.deleteMany();
  await prisma.holiday.deleteMany();
  await prisma.branch.deleteMany();
}

async function main() {
  const rows = parseTsvRows(path.join(__dirname, "real-employees.tsv"));
  const seedBundlePath = path.join(__dirname, "seed-data.json");
  const seedBundle = fs.existsSync(seedBundlePath)
    ? JSON.parse(fs.readFileSync(seedBundlePath, "utf8"))
    : null;

  console.log(`Purging dummy data and seeding ${rows.length} Gryphon Academy employees...`);

  await purgeDummyData();

  // 1. Company & Settings
  await prisma.company.upsert({
    where: { id: "comp-ga-01" },
    update: {
      name: "Gryphon Academy Private Limited",
      tagline: "Campus to Corporate Training & Placement",
      cin: "U72900PN2022PTC215689",
      gstin: "27AABCG1234F1Z8",
      pan: "AABCG1234F",
      logo: "/brand/gryphon360-emblem-silver.png",
      website: "https://gryphonacademy.co.in",
      phone: "089836 14509",
      email: "hrmsadmin@gryphonacademy.co.in",
      headquarters: "9th Floor, Olympia Business House (Achalare), Mumbai Bangalore Highway, Baner, Pune 411045",
    },
    create: {
      id: "comp-ga-01",
      name: "Gryphon Academy Private Limited",
      tagline: "Campus to Corporate Training & Placement",
      cin: "U72900PN2022PTC215689",
      gstin: "27AABCG1234F1Z8",
      pan: "AABCG1234F",
      logo: "/brand/gryphon360-emblem-silver.png",
      website: "https://gryphonacademy.co.in",
      phone: "089836 14509",
      email: "hrmsadmin@gryphonacademy.co.in",
      headquarters: "9th Floor, Olympia Business House (Achalare), Mumbai Bangalore Highway, Baner, Pune 411045",
    },
  });

  await prisma.companySettings.upsert({
    where: { id: "company" },
    update: {
      companyName: "Gryphon Academy Private Limited",
      legalEntityName: "Gryphon Academy Private Limited",
      contactEmail: "hrmsadmin@gryphonacademy.co.in",
    },
    create: {
      id: "company",
      companyName: "Gryphon Academy Private Limited",
      legalEntityName: "Gryphon Academy Private Limited",
      cin: "U72900PN2022PTC215689",
      gstin: "27AABCG1234F1Z8",
      pan: "AABCG1234F",
      address: "9th Floor, Olympia Business House (Achalare), Mumbai Bangalore Highway, Baner, Pune 411045",
      contactEmail: "hrmsadmin@gryphonacademy.co.in",
      contactPhone: "089836 14509",
      website: "https://gryphonacademy.co.in",
      workingDaysPerWeek: 5,
      dailyStandardHours: 9,
      gracePeriodMinutes: 15,
      payrollCycleDay: 30,
      epfEnabled: true,
      esicEnabled: true,
      ptEnabled: true,
      theme: "light",
      compactMode: false,
    },
  });

  // 2. Branch (Head Office)
  const headOffice = await prisma.branch.create({
    data: {
      id: "branch-hq",
      name: "Head Office",
      code: "HQ",
      city: "Pune",
      state: "Maharashtra",
      address: "9th Floor, Olympia Business House (Achalare), Baner, Pune 411045",
    },
  });

  // 3. Shifts & Leave Types
  const defaultShifts = seedBundle?.shifts ?? [
    {
      id: "shift-gen",
      name: "General Corporate Shift",
      code: "GEN-01",
      startTime: "09:30",
      endTime: "18:30",
      graceMinutes: 15,
      halfDayThresholdHours: 4.5,
      workDays: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"],
    },
  ];
  for (const s of defaultShifts) {
    await prisma.shift.upsert({
      where: { id: s.id },
      update: {
        name: s.name,
        code: s.code,
        startTime: s.startTime,
        endTime: s.endTime,
        graceMinutes: s.graceMinutes,
        halfDayThresholdHours: s.halfDayThresholdHours,
        workDays: s.workDays,
      },
      create: {
        id: s.id,
        name: s.name,
        code: s.code,
        startTime: s.startTime,
        endTime: s.endTime,
        graceMinutes: s.graceMinutes,
        halfDayThresholdHours: s.halfDayThresholdHours,
        workDays: s.workDays,
      },
    });
  }

  const defaultLeaveTypes = seedBundle?.leaveTypes ?? [
    { id: "lt-cl", code: "CL", name: "Casual Leave", annualQuota: 8, monthlyAccrual: 0.67, carryForwardMax: 0, isEncashable: false, isPaid: true, color: "#3b82f6" },
    { id: "lt-sl", code: "SL", name: "Sick Leave", annualQuota: 8, monthlyAccrual: 0.67, carryForwardMax: 0, isEncashable: false, isPaid: true, color: "#ef4444" },
    { id: "lt-el", code: "EL", name: "Earned Leave", annualQuota: 12, monthlyAccrual: 1, carryForwardMax: 9, isEncashable: false, isPaid: true, color: "#10b981" },
    { id: "lt-lwp", code: "LWP", name: "Loss of Pay (Unpaid)", annualQuota: 0, monthlyAccrual: 0, carryForwardMax: 0, isEncashable: false, isPaid: false, color: "#64748b" },
  ];
  for (const lt of defaultLeaveTypes) {
    await prisma.leaveType.upsert({
      where: { id: lt.id },
      update: {
        code: lt.code,
        name: lt.name,
        annualQuota: lt.annualQuota,
        monthlyAccrual: lt.monthlyAccrual,
        carryForwardMax: lt.carryForwardMax,
        isEncashable: lt.isEncashable,
        isPaid: lt.isPaid,
        color: lt.color,
        description: lt.description ?? null,
      },
      create: {
        id: lt.id,
        code: lt.code,
        name: lt.name,
        annualQuota: lt.annualQuota,
        monthlyAccrual: lt.monthlyAccrual,
        carryForwardMax: lt.carryForwardMax,
        isEncashable: lt.isEncashable,
        isPaid: lt.isPaid,
        color: lt.color,
        description: lt.description ?? null,
      },
    });
  }

  // 4. Departments
  const departmentMap = new Map<string, string>();
  const usedDeptCodes = new Set<string>();
  for (const row of rows) {
    if (!departmentMap.has(row.department)) {
      const id = `dept-${slugify(row.department)}`;
      let code = row.department
        .split(/[\s&]+/)
        .filter(Boolean)
        .map((w) => w[0])
        .join("")
        .toUpperCase();
      if (usedDeptCodes.has(code)) {
        code = `${code}-${usedDeptCodes.size + 1}`;
      }
      usedDeptCodes.add(code);
      await prisma.department.create({
        data: { id, name: row.department, code },
      });
      departmentMap.set(row.department, id);
    }
  }

  // 5. Designations
  const designationMap = new Map<string, string>();
  let desigSeq = 1;
  for (const row of rows) {
    const key = `${row.department}::${row.designation}`;
    if (!designationMap.has(key)) {
      const id = `desig-${slugify(row.designation)}`;
      const code = `DES-${String(desigSeq++).padStart(3, "0")}`;
      await prisma.designation.create({
        data: {
          id,
          title: row.designation,
          code,
          departmentId: departmentMap.get(row.department)!,
          level: "Standard",
          minCtc: 0,
          maxCtc: 0,
        },
      });
      designationMap.set(key, id);
    }
  }

  // 6. Employees (Pass 1: insert without managerId)
  const emailToEmployeeId = new Map<string, string>();
  for (const row of rows) {
    const { firstName, middleName, lastName } = splitName(row.fullName);
    const presentAddress = cleanNullable(row.presentAddress);
    const permanentAddress = cleanNullable(row.permanentAddress);
    const presentParts = parseAddressParts(presentAddress);
    const permanentParts = parseAddressParts(permanentAddress);
    const empId = row.employeeCode;

    await prisma.employee.create({
      data: {
        id: empId,
        employeeCode: row.employeeCode,
        firstName,
        middleName,
        lastName,
        email: row.officialEmail,
        personalEmail: cleanNullable(row.personalEmail),
        phone: row.phone,
        gender: parseGender(row.gender),
        dob: row.dob,
        bloodGroup: cleanNullable(row.bloodGroup),
        maritalStatus: cleanNullable(row.maritalStatus),
        nationality: "Indian",
        presentAddress,
        permanentAddress,
        presentCity: presentParts.city ?? cleanNullable(row.location),
        permanentCity: permanentParts.city,
        presentState: presentParts.state,
        permanentState: permanentParts.state,
        presentPincode: presentParts.pincode,
        permanentPincode: permanentParts.pincode,
        emergencyContactPhone: cleanNullable(row.emergencyContact),
        departmentId: departmentMap.get(row.department)!,
        designationId: designationMap.get(`${row.department}::${row.designation}`)!,
        branchId: headOffice.id,
        joiningDate: row.doj,
        employmentType: EmploymentType.FULL_TIME,
        status: EmploymentStatus.ACTIVE,
        workMode: WorkMode.ON_SITE,
        noticePeriodDays: parseNoticePeriodDays(row.noticePeriod),
        shiftId: "shift-gen",
        pan: cleanNullable(row.pan),
        aadhaar: cleanNullable(row.aadhaar),
        uan: cleanNullable(row.uanNo),
        esicNumber: cleanNullable(row.esicNo),
        bankName: cleanNullable(row.bankName),
        accountNumber: cleanNullable(row.accountNumber),
        ifscCode: cleanNullable(row.ifscCode),
        accountHolderName: cleanNullable(row.accountHolderName),
        nomineeName: cleanNullable(row.nominee),
        familyDetails:
          row.fatherName || row.motherName || row.spouseName
            ? {
                fathersName: cleanNullable(row.fatherName) ?? undefined,
                mothersName: cleanNullable(row.motherName) ?? undefined,
                spouseName: cleanNullable(row.spouseName) ?? undefined,
              }
            : undefined,
        educationDetails: row.qualification
          ? [
              {
                id: `edu-${empId}`,
                educationClass: row.qualification,
                schoolUniversity: "",
                boardStudyField: "",
                year: "",
              },
            ]
          : undefined,
        socialDetails:
          row.appVersion || row.appPlatform
            ? {
                appVersion: cleanNullable(row.appVersion),
                appPlatform: cleanNullable(row.appPlatform),
              }
            : undefined,
        onboardingCompleted: true,
      },
    });

    emailToEmployeeId.set(row.officialEmail, empId);
  }

  // Pass 2: link reporting managers by Reporting Manager Email
  for (const row of rows) {
    if (!row.reportingManagerEmail) continue;
    const managerId = emailToEmployeeId.get(row.reportingManagerEmail);
    if (managerId && managerId !== row.employeeCode) {
      await prisma.employee.update({
        where: { id: row.employeeCode },
        data: { managerId },
      });
    }
  }

  // 7. Auth Users for all 37 employees (dev password: Password@123)
  const defaultPasswordHash = await bcrypt.hash("Password@123", 10);
  for (const row of rows) {
    await prisma.user.create({
      data: {
        email: row.officialEmail,
        passwordHash: defaultPasswordHash,
        name: row.fullName,
        role: resolveUserRole(row.employeeCode),
        employeeId: row.employeeCode,
        isActive: true,
      },
    });
  }

  // 8. Leave Balances
  const leaveTypes = await prisma.leaveType.findMany();
  for (const row of rows) {
    for (const lt of leaveTypes) {
      await prisma.leaveBalance.create({
        data: {
          employeeId: row.employeeCode,
          leaveTypeId: lt.id,
          allocated: lt.annualQuota,
          used: 0,
          pending: 0,
          available: lt.annualQuota,
        },
      });
    }
  }

  // 9. Keep onboarding config if present
  if (seedBundle?.onboardingConfig) {
    const oc = seedBundle.onboardingConfig;
    await prisma.onboardingConfig.upsert({
      where: { id: oc.id },
      update: {
        tenantId: oc.tenantId,
        title: oc.title,
        version: oc.version,
        isPublished: oc.isPublished,
        publishedAt: oc.publishedAt ?? null,
        sections: oc.sections,
      },
      create: {
        id: oc.id,
        tenantId: oc.tenantId,
        title: oc.title,
        version: oc.version,
        isPublished: oc.isPublished,
        publishedAt: oc.publishedAt ?? null,
        sections: oc.sections,
      },
    });
  }

  console.log(
    `Seeded Gryphon Academy: ${rows.length} employees, ${departmentMap.size} departments, ${designationMap.size} designations, ${rows.length} auth users.`
  );
}

main()
  .catch((err) => {
    console.error("Seed failed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
