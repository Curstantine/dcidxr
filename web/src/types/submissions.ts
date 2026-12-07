import type { submissionStatusEnum } from "db/schema";

import type { ShareChannel } from "@/types/sharing";

export type SubmissionStatus = (typeof submissionStatusEnum.enumValues)[number];

export type SubmissionStatusFilter = "all" | SubmissionStatus;

export type SubmissionChannelFilter = "all" | ShareChannel;
