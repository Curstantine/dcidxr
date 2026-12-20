import type { requestFormatKindEnum, uploadRequestStatusEnum } from "db/schema";

export type RequestFormatKind = (typeof requestFormatKindEnum.enumValues)[number];

export type RequestFormatFilter = "all" | RequestFormatKind;

export type UploadRequestStatus = (typeof uploadRequestStatusEnum.enumValues)[number];

export type UploadRequestStatusFilter = "all" | UploadRequestStatus;
