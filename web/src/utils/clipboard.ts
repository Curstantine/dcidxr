import { toast } from "@/components/toast";

export async function copyToClipboard(text: string, successMessage: string): Promise<boolean> {
	try {
		await navigator.clipboard.writeText(text);
		toast.add({ type: "success", title: successMessage });
		return true;
	} catch {
		toast.add({ type: "error", title: "Failed to copy to clipboard" });
		return false;
	}
}
