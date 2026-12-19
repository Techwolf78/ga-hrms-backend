import { Router, Request, Response } from "express";
import { prisma } from "../../config/prisma";
import { asyncHandler } from "../../utils/asyncHandler";

export const publicBrandingRouter = Router();

publicBrandingRouter.get(
  "/",
  asyncHandler(async (_req: Request, res: Response) => {
    const [company, primaryBranch] = await Promise.all([
      prisma.company.findFirst(),
      prisma.branch.findFirst({ orderBy: { name: "asc" } }),
    ]);

    res.json({
      success: true,
      data: {
        name: company?.name || "",
        legalName: company?.name || "",
        tagline: company?.tagline || "",
        email: company?.email || "",
        phone: company?.phone || "",
        website: company?.website || "",
        headquarters: company?.headquarters || "",
        address: primaryBranch?.address || company?.headquarters || "",
        city: primaryBranch?.city || "",
        state: primaryBranch?.state || "",
        pincode: "",
      },
    });
  })
);

