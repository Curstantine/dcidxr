import { useMutation, useQueryClient } from "@tanstack/react-query";

import { toast } from "@/components/toast";

export function useConfirmActionMutation<TVariables, TData = unknown>({
	mutationFn,
	invalidateKeys,
	successMessage,
	errorMessage,
	onClose,
}: {
	mutationFn: (variables: TVariables) => Promise<TData>;
	invalidateKeys:
		| readonly (readonly unknown[])[]
		| ((variables: TVariables, data: TData) => readonly (readonly unknown[])[]);
	successMessage: string | ((variables: TVariables, data: TData) => string);
	errorMessage: string;
	onClose: () => void;
}) {
	const queryClient = useQueryClient();

	return useMutation({
		mutationFn,
		onSuccess: async (data, variables) => {
			const keys =
				typeof invalidateKeys === "function"
					? invalidateKeys(variables, data)
					: invalidateKeys;
			await Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
			toast.add({
				type: "success",
				title:
					typeof successMessage === "function"
						? successMessage(variables, data)
						: successMessage,
			});
			onClose();
		},
		onError: (err) => {
			toast.add({
				type: "error",
				title: err instanceof Error ? err.message : errorMessage,
			});
		},
	});
}
