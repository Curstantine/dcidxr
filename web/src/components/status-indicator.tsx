import { cn } from "cn";

import { Badge } from "@/components/badge";

import { getCircleStatusLabel } from "@/utils/grammar";

import type { CircleStatus } from "@/types/circle";

type Props = {
	status: CircleStatus;
	statusText: string;
	className?: string;
};

export function StatusIndicator({ status, statusText, className }: Props) {
	return (
		<Badge
			title={statusText}
			variant={status === "complete" ? "default" : "destructive"}
			className={cn("ml-1 cursor-default", className)}
		>
			{getCircleStatusLabel(status)}
		</Badge>
	);
}
