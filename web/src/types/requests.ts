import type { requestFormatKindEnum, uploadRequestStatusEnum } from "db/schema";

export const REQUEST_FORMAT_KINDS = [
	"any",
	"lossless",
	"lossy",
	"other",
] as const satisfies readonly (typeof requestFormatKindEnum.enumValues)[number][];

export type RequestFormatKind = (typeof REQUEST_FORMAT_KINDS)[number];

export type RequestFormatFilter = "all" | RequestFormatKind;

export const UPLOAD_REQUEST_STATUSES = [
	"open",
	"fulfilled",
] as const satisfies readonly (typeof uploadRequestStatusEnum.enumValues)[number][];

export type UploadRequestStatus = (typeof UPLOAD_REQUEST_STATUSES)[number];

export type UploadRequestStatusFilter = "all" | UploadRequestStatus;
