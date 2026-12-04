import { useMutation, useQueryClient } from "@tanstack/react-query";

import { toast } from "@/components/toast";

export function useConfirmActionMutation<TVariables>({
	mutationFn,
	invalidateKeys,
	successMessage,
	errorMessage,
	onClose,
}: {
	mutationFn: (variables: TVariables) => Promise<unknown>;
	invalidateKeys: readonly (readonly unknown[])[];
	successMessage: string | ((variables: TVariables) => string);
	errorMessage: string;
	onClose: () => void;
}) {
	const queryClient = useQueryClient();

	return useMutation({
		mutationFn,
		onSuccess: async (_data, variables) => {
			await Promise.all(
				invalidateKeys.map((queryKey) => queryClient.invalidateQueries({ queryKey })),
			);
			toast.add({
				type: "success",
				title:
					typeof successMessage === "function"
						? successMessage(variables)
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
