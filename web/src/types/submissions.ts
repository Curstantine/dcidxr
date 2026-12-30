import type { submissionStatusEnum } from "db/schema";

import type { ShareChannel } from "@/types/sharing";

export const SUBMISSION_STATUSES = [
	"pending",
	"approved",
	"rejected",
] as const satisfies readonly (typeof submissionStatusEnum.enumValues)[number][];

export type SubmissionStatus = (typeof SUBMISSION_STATUSES)[number];

export type SubmissionStatusFilter = "all" | SubmissionStatus;

export type SubmissionChannelFilter = "all" | ShareChannel;
