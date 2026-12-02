import type { serverMetaKeyEnum } from "db/schema";

export type ServerMetaKey = (typeof serverMetaKeyEnum.enumValues)[number];
