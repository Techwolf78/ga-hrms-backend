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
  OnboardingStatus,
  AttendanceStatus,
  PunchType,
  PunchSource,
  RequestStatus,
  MissingPunchType,
  HalfDaySession,
  PayrollStatus,
  PaymentMode,
  JobStatus,
  JobType,
  CandidateStage,
  AssetCategory,
  AssetStatus,
  AssetCondition,
  GoalPriority,
  GoalStatus,
  AppraisalStatus,
  OnboardingSubmissionStatus,
} from "@prisma/client";

const prisma = new PrismaClient();

interface SeedBundle {
  company: any;
  settings: any;
  branches: any[];
  departments: any[];
  designations: any[];
  shifts: any[];
  leaveTypes: any[];
  holidays: any[];
  employees: any[];
  salaryStructures: any[];
  attendance: any[];
  regularizations: any[];
  leaveRequests: any[];
  payrollRecords: any[];
  payslips: any[];
  jobs: any[];
  candidates: any[];
  assets: any[];
  goals: any[];
  appraisals: any[];
  onboardingConfig: any;
  onboardingDossiers: any[];
}

const DEMO_USERS: Array<{
  email: string;
  name: string;
  role: UserRole;
  employeeId: string;
  avatar?: string;
}> = [
  {
    email: "ajay.pawar@ga-hrms.io",
    name: "Ajay Pawar",
    role: UserRole.SUPER_ADMIN,
    employeeId: "EMP-1001",
  },
  {
    email: "priya.sharma@ga-hrms.io",
    name: "Priya Sharma",
    role: UserRole.HR_ADMIN,
    employeeId: "EMP-1002",
  },
  {
    email: "rajesh.kulkarni@ga-hrms.io",
    name: "Rajesh Kulkarni",
    role: UserRole.MANAGER,
    employeeId: "EMP-1003",
  },
  {
    email: "ananya.iyer@ga-hrms.io",
    name: "Ananya Iyer",
    role: UserRole.EMPLOYEE,
    employeeId: "EMP-1004",
  },
  {
    email: "ramesh.patil@ga-hrms.io",
    name: "Ramesh Patil",
    role: UserRole.EMPLOYEE,
    employeeId: "EMP-1033",
  },
];

async function main() {
  const raw = fs.readFileSync(path.join(__dirname, "seed-data.json"), "utf8");
  const data = JSON.parse(raw) as SeedBundle;

  console.log("Seeding GA-HRMS PostgreSQL database...");

  // 1. Company & Settings
  await prisma.company.upsert({
    where: { id: data.company.id },
    update: {
      name: data.company.name,
      tagline: data.company.tagline,
      cin: data.company.cin,
      gstin: data.company.gstin,
      pan: data.company.pan,
      logo: data.company.logo,
      website: data.company.website,
      phone: data.company.phone,
      email: data.company.email,
      headquarters: data.company.headquarters,
    },
    create: {
      id: data.company.id,
      name: data.company.name,
      tagline: data.company.tagline,
      cin: data.company.cin,
      gstin: data.company.gstin,
      pan: data.company.pan,
      logo: data.company.logo,
      website: data.company.website,
      phone: data.company.phone,
      email: data.company.email,
      headquarters: data.company.headquarters,
    },
  });

  await prisma.companySettings.upsert({
    where: { id: "company" },
    update: data.settings,
    create: { id: "company", ...data.settings },
  });

  // 2. Organization structure
  for (const b of data.branches) {
    await prisma.branch.upsert({
      where: { id: b.id },
      update: { name: b.name, code: b.code, city: b.city, state: b.state, address: b.address },
      create: { id: b.id, name: b.name, code: b.code, city: b.city, state: b.state, address: b.address },
    });
  }

  const departmentsToSeed = [...data.departments];
  if (!departmentsToSeed.some((d) => d.id === "dept-sales")) {
    departmentsToSeed.push({
      id: "dept-sales",
      name: "Sales & Strategic Growth",
      code: "SALES",
      headEmployeeId: null,
      budget: 20000000,
      openPositions: 1,
      description: "Enterprise sales, strategic partnerships, and revenue growth.",
    });
  }

  for (const d of departmentsToSeed) {
    await prisma.department.upsert({
      where: { id: d.id },
      update: {
        name: d.name,
        code: d.code,
        headEmployeeId: d.headEmployeeId ?? null,
        budget: d.budget ?? 0,
        openPositions: d.openPositions ?? 0,
        description: d.description ?? null,
      },
      create: {
        id: d.id,
        name: d.name,
        code: d.code,
        headEmployeeId: d.headEmployeeId ?? null,
        budget: d.budget ?? 0,
        openPositions: d.openPositions ?? 0,
        description: d.description ?? null,
      },
    });
  }

  for (const ds of data.designations) {
    await prisma.designation.upsert({
      where: { id: ds.id },
      update: {
        title: ds.title,
        code: ds.code,
        departmentId: ds.departmentId,
        level: ds.level,
        minCtc: ds.minCtc,
        maxCtc: ds.maxCtc,
      },
      create: {
        id: ds.id,
        title: ds.title,
        code: ds.code,
        departmentId: ds.departmentId,
        level: ds.level,
        minCtc: ds.minCtc,
        maxCtc: ds.maxCtc,
      },
    });
  }

  for (const s of data.shifts) {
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

  for (const lt of data.leaveTypes) {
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

  for (const h of data.holidays) {
    const branchConnect = (h.applicableBranchIds as string[]).map((id) => ({ id }));
    await prisma.holiday.upsert({
      where: { id: h.id },
      update: {
        name: h.name,
        date: h.date,
        day: h.day,
        isOptional: h.isOptional,
        branches: { set: branchConnect },
      },
      create: {
        id: h.id,
        name: h.name,
        date: h.date,
        day: h.day,
        isOptional: h.isOptional,
        branches: { connect: branchConnect },
      },
    });
  }

  // 3. Employees (Pass 1: without managerId, Pass 2: link managerId)
  for (const emp of data.employees) {
    const empPayload = {
      employeeCode: emp.employeeCode,
      firstName: emp.firstName,
      middleName: emp.middleName ?? null,
      lastName: emp.lastName,
      email: emp.email.toLowerCase(),
      personalEmail: emp.personalEmail ?? null,
      phone: emp.phone,
      alternatePhone: emp.alternatePhone ?? null,
      gender: emp.gender as Gender,
      dob: emp.dob,
      avatar: emp.avatar ?? null,
      bloodGroup: emp.bloodGroup ?? null,
      maritalStatus: emp.maritalStatus ?? null,
      nationality: emp.nationality ?? null,
      presentAddress: emp.presentAddress ?? null,
      permanentAddress: emp.permanentAddress ?? null,
      presentCity: emp.presentCity ?? null,
      permanentCity: emp.permanentCity ?? null,
      presentState: emp.presentState ?? null,
      permanentState: emp.permanentState ?? null,
      presentPincode: emp.presentPincode ?? null,
      permanentPincode: emp.permanentPincode ?? null,
      emergencyContactName: emp.emergencyContactName ?? null,
      emergencyContactRelation: emp.emergencyContactRelation ?? null,
      emergencyContactPhone: emp.emergencyContactPhone ?? null,
      departmentId: emp.departmentId,
      designationId: emp.designationId,
      branchId: emp.branchId,
      secondaryManagerId: emp.secondaryManagerId ?? null,
      buddyId: emp.buddyId ?? null,
      joiningDate: emp.joiningDate,
      employmentType: emp.employmentType as EmploymentType,
      status: emp.status as EmploymentStatus,
      workMode: (emp.workMode as WorkMode | undefined) ?? null,
      probationMonths: emp.probationMonths ?? null,
      noticePeriodDays: emp.noticePeriodDays ?? null,
      shiftId: emp.shiftId,
      pan: emp.pan ?? null,
      aadhaar: emp.aadhaar ?? null,
      uan: emp.uan ?? null,
      esicNumber: emp.esicNumber ?? null,
      bankName: emp.bankName ?? null,
      accountNumber: emp.accountNumber ?? null,
      ifscCode: emp.ifscCode ?? null,
      accountHolderName: emp.accountHolderName ?? null,
      nomineeName: emp.nomineeName ?? null,
      nomineeRelationship: emp.nomineeRelationship ?? null,
      monthlyCtc: emp.monthlyCtc ?? 0,
      annualCtc: emp.annualCtc ?? 0,
      performanceBonusAmount: emp.performanceBonusAmount ?? null,
      performanceBonusFrequency: emp.performanceBonusFrequency ?? null,
      familyDetails: emp.familyDetails ?? undefined,
      educationDetails: emp.educationDetails ?? undefined,
      workExperienceDetails: emp.workExperienceDetails ?? undefined,
      socialDetails: emp.socialDetails ?? undefined,
      firstReference: emp.firstReference ?? undefined,
      secondReference: emp.secondReference ?? undefined,
      policiesAccepted: emp.policiesAccepted ?? false,
      offerLetterAccepted: emp.offerLetterAccepted ?? false,
      onboardingCompleted: emp.onboardingCompleted ?? false,
      onboardingStatus: (emp.onboardingStatus as OnboardingStatus | undefined) ?? null,
    };

    await prisma.employee.upsert({
      where: { id: emp.id },
      update: empPayload,
      create: { id: emp.id, ...empPayload },
    });
  }

  for (const emp of data.employees) {
    if (emp.managerId) {
      await prisma.employee.update({
        where: { id: emp.id },
        data: { managerId: emp.managerId },
      });
    }
  }

  // 4. Demo Auth Users (dev password: Password@123)
  const defaultPasswordHash = await bcrypt.hash("Password@123", 10);
  for (const u of DEMO_USERS) {
    const emp = await prisma.employee.findUnique({ where: { id: u.employeeId } });
    await prisma.user.upsert({
      where: { email: u.email.toLowerCase() },
      update: {
        name: u.name,
        role: u.role,
        employeeId: emp?.id ?? null,
        avatar: emp?.avatar ?? u.avatar ?? null,
      },
      create: {
        email: u.email.toLowerCase(),
        passwordHash: defaultPasswordHash,
        name: u.name,
        role: u.role,
        employeeId: emp?.id ?? null,
        avatar: emp?.avatar ?? u.avatar ?? null,
      },
    });
  }

  // 5. Leave Balances (one per employee x leaveType)
  for (const emp of data.employees) {
    for (const lt of data.leaveTypes) {
      await prisma.leaveBalance.upsert({
        where: {
          employeeId_leaveTypeId: {
            employeeId: emp.id,
            leaveTypeId: lt.id,
          },
        },
        update: {},
        create: {
          employeeId: emp.id,
          leaveTypeId: lt.id,
          allocated: lt.annualQuota,
          used: 0,
          pending: 0,
          available: lt.annualQuota,
        },
      });
    }
  }

  // 6. Salary Structures
  for (const ss of data.salaryStructures) {
    await prisma.salaryStructure.upsert({
      where: { employeeId: ss.employeeId },
      update: {
        monthlyCtc: ss.monthlyCtc,
        annualCtc: ss.annualCtc,
        basic: ss.basic,
        hra: ss.hra,
        specialAllowance: ss.specialAllowance,
        conveyance: ss.conveyance,
        medicalAllowance: ss.medicalAllowance,
        bonus: ss.bonus,
        pfEmployee: ss.pfEmployee,
        esicEmployee: ss.esicEmployee,
        professionalTax: ss.professionalTax,
        tdsMonthly: ss.tdsMonthly,
        otherDeductions: ss.otherDeductions ?? 0,
      },
      create: {
        employeeId: ss.employeeId,
        monthlyCtc: ss.monthlyCtc,
        annualCtc: ss.annualCtc,
        basic: ss.basic,
        hra: ss.hra,
        specialAllowance: ss.specialAllowance,
        conveyance: ss.conveyance,
        medicalAllowance: ss.medicalAllowance,
        bonus: ss.bonus,
        pfEmployee: ss.pfEmployee,
        esicEmployee: ss.esicEmployee,
        professionalTax: ss.professionalTax,
        tdsMonthly: ss.tdsMonthly,
        otherDeductions: ss.otherDeductions ?? 0,
      },
    });
  }

  // 7. Attendance & Punch Logs
  for (const att of data.attendance) {
    const record = await prisma.attendanceRecord.upsert({
      where: {
        employeeId_date: {
          employeeId: att.employeeId,
          date: att.date,
        },
      },
      update: {
        shiftId: att.shiftId,
        firstIn: att.firstIn ?? null,
        lastOut: att.lastOut ?? null,
        workingHours: att.workingHours ?? 0,
        lateMinutes: att.lateMinutes ?? 0,
        status: att.status as AttendanceStatus,
        regularizationId: att.regularizationId ?? null,
      },
      create: {
        id: att.id,
        employeeId: att.employeeId,
        date: att.date,
        shiftId: att.shiftId,
        firstIn: att.firstIn ?? null,
        lastOut: att.lastOut ?? null,
        workingHours: att.workingHours ?? 0,
        lateMinutes: att.lateMinutes ?? 0,
        status: att.status as AttendanceStatus,
        regularizationId: att.regularizationId ?? null,
      },
    });

    await prisma.punchLog.deleteMany({ where: { attendanceRecordId: record.id } });
    if (Array.isArray(att.punches) && att.punches.length > 0) {
      await prisma.punchLog.createMany({
        data: att.punches.map((p: any) => ({
          attendanceRecordId: record.id,
          time: p.time,
          type: p.type as PunchType,
          source: (p.source as PunchSource) ?? PunchSource.WEB,
          location: p.location ?? null,
        })),
      });
    }
  }

  // 8. Regularizations & Leave Requests
  for (const reg of data.regularizations) {
    await prisma.attendanceRegularization.upsert({
      where: { id: reg.id },
      update: {
        employeeId: reg.employeeId,
        date: reg.date,
        missingPunchType: reg.missingPunchType as MissingPunchType,
        requestedTime: reg.requestedTime,
        reason: reg.reason,
        status: reg.status as RequestStatus,
        approvedBy: reg.approvedBy ?? null,
        appliedDate: reg.appliedDate,
        comments: reg.comments ?? null,
      },
      create: {
        id: reg.id,
        employeeId: reg.employeeId,
        date: reg.date,
        missingPunchType: reg.missingPunchType as MissingPunchType,
        requestedTime: reg.requestedTime,
        reason: reg.reason,
        status: reg.status as RequestStatus,
        approvedBy: reg.approvedBy ?? null,
        appliedDate: reg.appliedDate,
        comments: reg.comments ?? null,
      },
    });
  }

  for (const lr of data.leaveRequests) {
    await prisma.leaveRequest.upsert({
      where: { id: lr.id },
      update: {
        employeeId: lr.employeeId,
        leaveTypeId: lr.leaveTypeId,
        fromDate: lr.fromDate,
        toDate: lr.toDate,
        days: lr.days,
        isHalfDay: lr.isHalfDay ?? false,
        halfDaySession: (lr.halfDaySession as HalfDaySession | undefined) ?? null,
        reason: lr.reason,
        status: lr.status as RequestStatus,
        appliedDate: lr.appliedDate,
        reviewedBy: lr.reviewedBy ?? null,
        reviewedAt: lr.reviewedAt ?? null,
        rejectionReason: lr.rejectionReason ?? null,
      },
      create: {
        id: lr.id,
        employeeId: lr.employeeId,
        leaveTypeId: lr.leaveTypeId,
        fromDate: lr.fromDate,
        toDate: lr.toDate,
        days: lr.days,
        isHalfDay: lr.isHalfDay ?? false,
        halfDaySession: (lr.halfDaySession as HalfDaySession | undefined) ?? null,
        reason: lr.reason,
        status: lr.status as RequestStatus,
        appliedDate: lr.appliedDate,
        reviewedBy: lr.reviewedBy ?? null,
        reviewedAt: lr.reviewedAt ?? null,
        rejectionReason: lr.rejectionReason ?? null,
      },
    });
  }

  // 9. Payroll & Payslips
  for (const pr of data.payrollRecords) {
    await prisma.payrollRecord.upsert({
      where: {
        employeeId_month: {
          employeeId: pr.employeeId,
          month: pr.month,
        },
      },
      update: {
        monthName: pr.monthName,
        workingDaysInMonth: pr.workingDaysInMonth,
        presentDays: pr.presentDays,
        paidLeaveDays: pr.paidLeaveDays,
        lopDays: pr.lopDays,
        grossSalary: pr.grossSalary,
        totalDeductions: pr.totalDeductions,
        netSalary: pr.netSalary,
        pfDeduction: pr.pfDeduction,
        esicDeduction: pr.esicDeduction,
        ptDeduction: pr.ptDeduction,
        tdsDeduction: pr.tdsDeduction,
        lopDeduction: pr.lopDeduction,
        status: pr.status as PayrollStatus,
        processedDate: pr.processedDate ?? null,
        paymentMode: pr.paymentMode as PaymentMode,
        transactionRef: pr.transactionRef ?? null,
      },
      create: {
        id: pr.id,
        month: pr.month,
        monthName: pr.monthName,
        employeeId: pr.employeeId,
        workingDaysInMonth: pr.workingDaysInMonth,
        presentDays: pr.presentDays,
        paidLeaveDays: pr.paidLeaveDays,
        lopDays: pr.lopDays,
        grossSalary: pr.grossSalary,
        totalDeductions: pr.totalDeductions,
        netSalary: pr.netSalary,
        pfDeduction: pr.pfDeduction,
        esicDeduction: pr.esicDeduction,
        ptDeduction: pr.ptDeduction,
        tdsDeduction: pr.tdsDeduction,
        lopDeduction: pr.lopDeduction,
        status: pr.status as PayrollStatus,
        processedDate: pr.processedDate ?? null,
        paymentMode: pr.paymentMode as PaymentMode,
        transactionRef: pr.transactionRef ?? null,
      },
    });
  }

  for (const ps of data.payslips) {
    await prisma.payslip.upsert({
      where: { payrollRecordId: ps.payrollRecordId },
      update: {
        employeeId: ps.employeeId,
        month: ps.month,
        year: ps.year,
        issueDate: ps.issueDate,
      },
      create: {
        id: ps.id,
        payrollRecordId: ps.payrollRecordId,
        employeeId: ps.employeeId,
        month: ps.month,
        year: ps.year,
        issueDate: ps.issueDate,
      },
    });
  }

  // 10. Recruitment (Jobs & Candidates)
  for (const job of data.jobs) {
    await prisma.jobPosting.upsert({
      where: { id: job.id },
      update: {
        title: job.title,
        departmentId: job.departmentId,
        location: job.location,
        type: job.type as JobType,
        experience: job.experience,
        salaryRange: job.salaryRange,
        openingsCount: job.openingsCount,
        status: job.status as JobStatus,
        postedDate: job.postedDate,
        closingDate: job.closingDate ?? null,
        description: job.description,
        requirements: job.requirements ?? [],
      },
      create: {
        id: job.id,
        title: job.title,
        departmentId: job.departmentId,
        location: job.location,
        type: job.type as JobType,
        experience: job.experience,
        salaryRange: job.salaryRange,
        openingsCount: job.openingsCount,
        status: job.status as JobStatus,
        postedDate: job.postedDate,
        closingDate: job.closingDate ?? null,
        description: job.description,
        requirements: job.requirements ?? [],
      },
    });
  }

  for (const cand of data.candidates) {
    await prisma.candidate.upsert({
      where: { id: cand.id },
      update: {
        jobId: cand.jobId,
        fullName: cand.fullName,
        email: cand.email,
        phone: cand.phone,
        currentCompany: cand.currentCompany ?? null,
        currentDesignation: cand.currentDesignation ?? null,
        experienceYears: cand.experienceYears,
        expectedCtc: cand.expectedCtc,
        stage: cand.stage as CandidateStage,
        rating: cand.rating ?? 0,
        appliedDate: cand.appliedDate,
        resumeR2Key: cand.resumeUrl ?? null,
        notes: cand.notes ?? null,
      },
      create: {
        id: cand.id,
        jobId: cand.jobId,
        fullName: cand.fullName,
        email: cand.email,
        phone: cand.phone,
        currentCompany: cand.currentCompany ?? null,
        currentDesignation: cand.currentDesignation ?? null,
        experienceYears: cand.experienceYears,
        expectedCtc: cand.expectedCtc,
        stage: cand.stage as CandidateStage,
        rating: cand.rating ?? 0,
        appliedDate: cand.appliedDate,
        resumeR2Key: cand.resumeUrl ?? null,
        notes: cand.notes ?? null,
      },
    });
  }

  // 11. Assets & Performance
  for (const asset of data.assets) {
    await prisma.companyAsset.upsert({
      where: { id: asset.id },
      update: {
        assetTag: asset.assetTag,
        name: asset.name,
        category: asset.category as AssetCategory,
        model: asset.model,
        serialNumber: asset.serialNumber,
        purchaseDate: asset.purchaseDate,
        warrantyExpiry: asset.warrantyExpiry,
        purchaseCost: asset.purchaseCost,
        status: asset.status as AssetStatus,
        condition: asset.condition as AssetCondition,
        assignedToEmployeeId: asset.assignedToEmployeeId ?? null,
        assignedDate: asset.assignedDate ?? null,
        notes: asset.notes ?? null,
      },
      create: {
        id: asset.id,
        assetTag: asset.assetTag,
        name: asset.name,
        category: asset.category as AssetCategory,
        model: asset.model,
        serialNumber: asset.serialNumber,
        purchaseDate: asset.purchaseDate,
        warrantyExpiry: asset.warrantyExpiry,
        purchaseCost: asset.purchaseCost,
        status: asset.status as AssetStatus,
        condition: asset.condition as AssetCondition,
        assignedToEmployeeId: asset.assignedToEmployeeId ?? null,
        assignedDate: asset.assignedDate ?? null,
        notes: asset.notes ?? null,
      },
    });
  }

  for (const goal of data.goals) {
    await prisma.performanceGoal.upsert({
      where: { id: goal.id },
      update: {
        title: goal.title,
        quarter: goal.quarter,
        departmentId: goal.departmentId,
        ownerEmployeeId: goal.ownerEmployeeId,
        priority: goal.priority as GoalPriority,
        status: goal.status as GoalStatus,
        progressPercent: goal.progressPercent,
        dueDate: goal.dueDate,
      },
      create: {
        id: goal.id,
        title: goal.title,
        quarter: goal.quarter,
        departmentId: goal.departmentId,
        ownerEmployeeId: goal.ownerEmployeeId,
        priority: goal.priority as GoalPriority,
        status: goal.status as GoalStatus,
        progressPercent: goal.progressPercent,
        dueDate: goal.dueDate,
      },
    });

    await prisma.keyResult.deleteMany({ where: { goalId: goal.id } });
    if (Array.isArray(goal.keyResults) && goal.keyResults.length > 0) {
      await prisma.keyResult.createMany({
        data: goal.keyResults.map((kr: any) => ({
          id: kr.id,
          goalId: goal.id,
          title: kr.title,
          target: kr.target,
          current: kr.current,
          unit: kr.unit,
        })),
      });
    }
  }

  for (const rev of data.appraisals) {
    await prisma.appraisalReview.upsert({
      where: { id: rev.id },
      update: {
        cycle: rev.cycle,
        employeeId: rev.employeeId,
        reviewerId: rev.reviewerId,
        selfRating: rev.selfRating ?? 0,
        managerRating: rev.managerRating ?? 0,
        status: rev.status as AppraisalStatus,
        feedback: rev.feedback ?? null,
        submittedDate: rev.submittedDate ?? null,
      },
      create: {
        id: rev.id,
        cycle: rev.cycle,
        employeeId: rev.employeeId,
        reviewerId: rev.reviewerId,
        selfRating: rev.selfRating ?? 0,
        managerRating: rev.managerRating ?? 0,
        status: rev.status as AppraisalStatus,
        feedback: rev.feedback ?? null,
        submittedDate: rev.submittedDate ?? null,
      },
    });
  }

  // 12. Onboarding Config & Dossiers
  await prisma.onboardingConfig.upsert({
    where: { id: data.onboardingConfig.id },
    update: {
      tenantId: data.onboardingConfig.tenantId,
      title: data.onboardingConfig.title,
      version: data.onboardingConfig.version,
      isPublished: data.onboardingConfig.isPublished,
      publishedAt: data.onboardingConfig.publishedAt ?? null,
      sections: data.onboardingConfig.sections,
    },
    create: {
      id: data.onboardingConfig.id,
      tenantId: data.onboardingConfig.tenantId,
      title: data.onboardingConfig.title,
      version: data.onboardingConfig.version,
      isPublished: data.onboardingConfig.isPublished,
      publishedAt: data.onboardingConfig.publishedAt ?? null,
      sections: data.onboardingConfig.sections,
    },
  });

  for (const dos of data.onboardingDossiers) {
    await prisma.candidateDossier.upsert({
      where: { id: dos.id },
      update: {
        employeeId: dos.employeeId,
        configId: dos.configId,
        configVersion: dos.configVersion,
        status: dos.status as OnboardingSubmissionStatus,
        currentSectionId: dos.currentSectionId ?? null,
        formData: dos.formData,
        uploadedDocuments: dos.uploadedDocuments,
        reviewNotes: dos.reviewNotes ?? null,
        submittedAt: dos.submittedAt ? new Date(dos.submittedAt) : null,
        reviewedAt: dos.reviewedAt ? new Date(dos.reviewedAt) : null,
        reviewedBy: dos.reviewedBy ?? null,
        approvedAt: dos.approvedAt ? new Date(dos.approvedAt) : null,
      },
      create: {
        id: dos.id,
        employeeId: dos.employeeId,
        configId: dos.configId,
        configVersion: dos.configVersion,
        status: dos.status as OnboardingSubmissionStatus,
        currentSectionId: dos.currentSectionId ?? null,
        formData: dos.formData,
        uploadedDocuments: dos.uploadedDocuments,
        reviewNotes: dos.reviewNotes ?? null,
        submittedAt: dos.submittedAt ? new Date(dos.submittedAt) : null,
        reviewedAt: dos.reviewedAt ? new Date(dos.reviewedAt) : null,
        reviewedBy: dos.reviewedBy ?? null,
        approvedAt: dos.approvedAt ? new Date(dos.approvedAt) : null,
      },
    });
  }

  console.log(
    `Seeded: ${data.employees.length} employees, ${DEMO_USERS.length} auth users, ${data.attendance.length} attendance records, ${data.payrollRecords.length} payroll records.`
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

