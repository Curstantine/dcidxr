import { useCallback, useState } from "react";

export function useCachedImageLoad(src: string | null | undefined) {
	const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
	const isLoaded = Boolean(src) && loadedSrc === src;

	const imgRef = useCallback(
		(node: HTMLImageElement | null) => {
			if (node && src && node.complete && node.naturalWidth > 0) {
				setLoadedSrc(src);
			}
		},
		[src],
	);

	const handleLoadOrError = useCallback(() => {
		if (src) {
			setLoadedSrc(src);
		}
	}, [src]);

	return {
		imgRef,
		isLoaded,
		handleLoadOrError,
	};
}
