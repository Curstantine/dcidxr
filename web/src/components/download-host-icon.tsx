import { cn } from "@/utils/index";

type IconSpec = {
	className: string;
	colored?: boolean;
};

const EXACT_HOST_ICONS: Record<string, IconSpec> = {
	"gofile.io": { className: "custom--gofile", colored: true },
	"pixeldrain.com": {
		className: "custom--pixeldrain text-black dark:text-white",
		colored: false,
	},
	"pixeldra.in": { className: "custom--pixeldrain text-black dark:text-white" },
	"mega.nz": { className: "custom--mega", colored: true },
	"mega.co.nz": { className: "custom--mega", colored: true },
	"drive.google.com": { className: "custom--drive", colored: true },
	"docs.google.com": { className: "custom--drive", colored: true },
	"dropbox.com": { className: "bxl--dropbox text-[#0061FF]" },
	"mediafire.com": { className: "custom--mediafire text-[#0070F0]" },
	"1drv.ms": { className: "custom--onedrive", colored: true },
	"pan.baidu.com": { className: "bxl--baidu text-[#4E6EF2]" },
	"vk.com": { className: "bxl--vk text-[#0077FF]" },
	"vk.ru": { className: "bxl--vk text-[#0077FF]" },
};

export function getDownloadHostIcon(host: string): IconSpec | null {
	const normalized = host
		.trim()
		.replace(/^www\./i, "")
		.toLowerCase();
	if (!normalized) return null;

	const exactMatch = EXACT_HOST_ICONS[normalized];
	if (exactMatch) {
		return exactMatch;
	}

	if (normalized.endsWith(".sharepoint.com")) {
		return { className: "custom--onedrive", colored: true };
	}

	return null;
}

export function DownloadHostIcon({ host }: { host: string }) {
	const icon = getDownloadHostIcon(host);
	if (!icon) return null;

	return (
		<span
			aria-hidden="true"
			data-icon="inline-start"
			className={cn(
				icon.colored ? "iconify-color" : "iconify",
				"pointer-events-none size-2.5 shrink-0",
				icon.className,
			)}
		/>
	);
}
