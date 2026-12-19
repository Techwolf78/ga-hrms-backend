import { Router, Request, Response } from "express";
import { prisma } from "../../config/prisma";
import { authenticate, requirePermission } from "../../middleware/auth";
import { validate } from "../../middleware/validate";
import { ApiError } from "../../utils/apiError";
import { asyncHandler } from "../../utils/asyncHandler";
import { recordAuditLog } from "../../utils/audit";
import {
  createBranchSchema,
  createDepartmentSchema,
  createDesignationSchema,
  transferBranchSchema,
  updateBranchSchema,
  updateCompanySchema,
  updateDepartmentSchema,
  updateDesignationSchema,
  updateSettingsSchema,
} from "./organization.schema";

export const organizationRouter = Router();
organizationRouter.use(authenticate);

// Bootstrap all org metadata in one call
organizationRouter.get(
  "/bootstrap",
  requirePermission("org:read"),
  asyncHandler(async (_req: Request, res: Response) => {
    const [company, settings, branches, departments, designations] = await Promise.all([
      prisma.company.findFirst(),
      prisma.companySettings.findUnique({ where: { id: "company" } }),
      prisma.branch.findMany({ orderBy: { name: "asc" } }),
      prisma.department.findMany({ orderBy: { name: "asc" } }),
      prisma.designation.findMany({ orderBy: { title: "asc" } }),
    ]);

    res.json({
      success: true,
      data: {
        company,
        settings,
        branches,
        departments,
        designations,
      },
    });
  })
);

// Organizational hierarchy summary
organizationRouter.get(
  "/hierarchy",
  requirePermission("org:read"),
  asyncHandler(async (_req: Request, res: Response) => {
    const departments = await prisma.department.findMany({
      orderBy: { name: "asc" },
      include: {
        designations: {
          orderBy: { title: "asc" },
          include: { _count: { select: { employees: true } } },
        },
        _count: { select: { employees: true } },
      },
    });
    res.json({ success: true, data: departments });
  })
);

// --- COMPANY ---
organizationRouter.patch(
  "/company",
  requirePermission("org:write"),
  validate({ body: updateCompanySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const existing = await prisma.company.findFirst();
    const company = existing
      ? await prisma.company.update({ where: { id: existing.id }, data: req.body })
      : await prisma.company.create({ data: { name: req.body.name || "Gryphon Academy Pvt. Ltd.", ...req.body } });

    await recordAuditLog({
      req,
      action: "Company Profile Updated",
      module: "Organization",
      recordId: company.id,
      details: `Updated company profile (${company.name})`,
    });

    res.json({ success: true, data: company });
  })
);

// --- COMPANY SETTINGS ---
organizationRouter.patch(
  "/settings",
  requirePermission("org:write"),
  validate({ body: updateSettingsSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const settings = await prisma.companySettings.upsert({
      where: { id: "company" },
      update: req.body,
      create: {
        id: "company",
        companyName: req.body.companyName || "Gryphon Academy Pvt. Ltd.",
        legalEntityName: req.body.legalEntityName || "Gryphon Academy Pvt. Ltd.",
        ...req.body,
      },
    });

    await recordAuditLog({
      req,
      action: "Company Settings Updated",
      module: "Organization",
      recordId: settings.id,
      details: "Updated company operational settings",
    });

    res.json({ success: true, data: settings });
  })
);

// --- BRANCHES ---
organizationRouter.post(
  "/branches",
  requirePermission("org:write"),
  validate({ body: createBranchSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const branch = await prisma.branch.create({ data: req.body });
    await recordAuditLog({
      req,
      action: "Branch Created",
      module: "Organization",
      recordId: branch.id,
      details: `Created branch ${branch.name} (${branch.code})`,
    });
    res.status(201).json({ success: true, data: branch });
  })
);

organizationRouter.patch(
  "/branches/:id",
  requirePermission("org:write"),
  validate({ body: updateBranchSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const branch = await prisma.branch.update({ where: { id }, data: req.body });
    await recordAuditLog({
      req,
      action: "Branch Updated",
      module: "Organization",
      recordId: branch.id,
      details: `Updated branch ${branch.name}`,
    });
    res.json({ success: true, data: branch });
  })
);

organizationRouter.post(
  "/branches/:id/transfer",
  requirePermission("org:write"),
  validate({ body: transferBranchSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const fromBranchId = String(req.params.id);
    const { targetBranchId } = req.body as { targetBranchId: string };
    if (fromBranchId === targetBranchId) {
      throw new ApiError(400, "Target branch must be different from source branch");
    }

    const result = await prisma.employee.updateMany({
      where: { branchId: fromBranchId },
      data: { branchId: targetBranchId },
    });

    await recordAuditLog({
      req,
      action: "Branch Employees Transferred",
      module: "Organization",
      recordId: fromBranchId,
      details: `Transferred ${result.count} employees from ${fromBranchId} to ${targetBranchId}`,
    });

    res.json({ success: true, data: { transferredCount: result.count } });
  })
);

organizationRouter.delete(
  "/branches/:id",
  requirePermission("org:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const count = await prisma.employee.count({ where: { branchId: id } });
    if (count > 0) {
      throw new ApiError(409, `Cannot delete branch with ${count} assigned employees. Transfer employees first.`);
    }
    await prisma.branch.delete({ where: { id } });
    await recordAuditLog({
      req,
      action: "Branch Deleted",
      module: "Organization",
      recordId: id,
      details: `Deleted branch ${id}`,
    });
    res.json({ success: true, data: { deleted: true } });
  })
);

// --- DEPARTMENTS ---
organizationRouter.post(
  "/departments",
  requirePermission("org:write"),
  validate({ body: createDepartmentSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const dept = await prisma.department.create({ data: req.body });
    await recordAuditLog({
      req,
      action: "Department Created",
      module: "Organization",
      recordId: dept.id,
      details: `Created department ${dept.name} (${dept.code})`,
    });
    res.status(201).json({ success: true, data: dept });
  })
);

organizationRouter.patch(
  "/departments/:id",
  requirePermission("org:write"),
  validate({ body: updateDepartmentSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const dept = await prisma.department.update({ where: { id }, data: req.body });
    await recordAuditLog({
      req,
      action: "Department Updated",
      module: "Organization",
      recordId: dept.id,
      details: `Updated department ${dept.name}`,
    });
    res.json({ success: true, data: dept });
  })
);

organizationRouter.delete(
  "/departments/:id",
  requirePermission("org:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const count = await prisma.employee.count({ where: { departmentId: id } });
    if (count > 0) {
      throw new ApiError(409, `Cannot delete department with ${count} assigned employees.`);
    }
    await prisma.department.delete({ where: { id } });
    await recordAuditLog({
      req,
      action: "Department Deleted",
      module: "Organization",
      recordId: id,
      details: `Deleted department ${id}`,
    });
    res.json({ success: true, data: { deleted: true } });
  })
);

// --- DESIGNATIONS ---
organizationRouter.post(
  "/designations",
  requirePermission("org:write"),
  validate({ body: createDesignationSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const designation = await prisma.designation.create({ data: req.body });
    await recordAuditLog({
      req,
      action: "Designation Created",
      module: "Organization",
      recordId: designation.id,
      details: `Created designation ${designation.title} (${designation.code})`,
    });
    res.status(201).json({ success: true, data: designation });
  })
);

organizationRouter.patch(
  "/designations/:id",
  requirePermission("org:write"),
  validate({ body: updateDesignationSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const designation = await prisma.designation.update({ where: { id }, data: req.body });
    await recordAuditLog({
      req,
      action: "Designation Updated",
      module: "Organization",
      recordId: designation.id,
      details: `Updated designation ${designation.title}`,
    });
    res.json({ success: true, data: designation });
  })
);

organizationRouter.delete(
  "/designations/:id",
  requirePermission("org:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const count = await prisma.employee.count({ where: { designationId: id } });
    if (count > 0) {
      throw new ApiError(409, `Cannot delete designation with ${count} assigned employees.`);
    }
    await prisma.designation.delete({ where: { id } });
    await recordAuditLog({
      req,
      action: "Designation Deleted",
      module: "Organization",
      recordId: id,
      details: `Deleted designation ${id}`,
    });
    res.json({ success: true, data: { deleted: true } });
  })
);

// --- MASTER OPTIONS (SHARED DROPDOWNS CRUD) ---
organizationRouter.get(
  "/master-options",
  asyncHandler(async (req: Request, res: Response) => {
    const category = typeof req.query.category === "string" ? req.query.category.trim() : undefined;
    const options = await prisma.masterOption.findMany({
      where: category ? { category } : undefined,
      orderBy: [{ category: "asc" }, { sortOrder: "asc" }, { label: "asc" }],
    });
    res.json({ success: true, data: options });
  })
);

organizationRouter.post(
  "/master-options",
  requirePermission("org:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const { category, label, value, sortOrder = 0, isActive = true } = req.body as {
      category: string;
      label: string;
      value: string;
      sortOrder?: number;
      isActive?: boolean;
    };
    if (!category?.trim() || !label?.trim() || !value?.trim()) {
      throw new ApiError(400, "category, label, and value are required");
    }
    const created = await prisma.masterOption.create({
      data: {
        category: category.trim(),
        label: label.trim(),
        value: value.trim(),
        sortOrder: Number(sortOrder) || 0,
        isActive: Boolean(isActive),
      },
    });
    res.status(201).json({ success: true, data: created });
  })
);

organizationRouter.patch(
  "/master-options/:id",
  requirePermission("org:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const { label, value, sortOrder, isActive } = req.body as {
      label?: string;
      value?: string;
      sortOrder?: number;
      isActive?: boolean;
    };
    const updated = await prisma.masterOption.update({
      where: { id },
      data: {
        ...(label !== undefined ? { label: label.trim() } : {}),
        ...(value !== undefined ? { value: value.trim() } : {}),
        ...(sortOrder !== undefined ? { sortOrder: Number(sortOrder) || 0 } : {}),
        ...(isActive !== undefined ? { isActive: Boolean(isActive) } : {}),
      },
    });
    res.json({ success: true, data: updated });
  })
);

organizationRouter.delete(
  "/master-options/:id",
  requirePermission("org:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    await prisma.masterOption.delete({ where: { id } });
    res.json({ success: true, data: { deleted: true } });
  })
);

