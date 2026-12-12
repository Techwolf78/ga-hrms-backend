import { Router, Request, Response } from "express";
import { authenticate } from "../../middleware/auth";
import { ApiError } from "../../utils/apiError";
import { asyncHandler } from "../../utils/asyncHandler";
import { saveUploadedOnboardingFile } from "../../utils/fileStorage";

export const recruitmentRouter = Router();
recruitmentRouter.use(authenticate);

recruitmentRouter.post(
  "/resume-upload",
  asyncHandler(async (req: Request, res: Response) => {
    const { candidateId, fileName, mimeType, dataUrl } = (req.body || {}) as {
      candidateId?: string;
      fileName?: string;
      mimeType?: string;
      dataUrl?: string;
    };

    if (!dataUrl?.trim()) {
      throw new ApiError(400, "dataUrl is required");
    }

    const resolvedId = candidateId?.trim() || req.user?.userId || "candidate";
    const saved = await saveUploadedOnboardingFile({
      req,
      employeeId: resolvedId,
      fileName: fileName?.trim() || `resume-${Date.now()}.pdf`,
      mimeType: mimeType || "application/pdf",
      dataUrl,
      folderPrefix: "recruitment-resumes",
    });

    res.status(201).json({
      success: true,
      data: {
        id: saved.id,
        url: saved.url,
      },
    });
  })
);

