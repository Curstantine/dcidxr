import type { FetchCirclesShape } from "@/queries/circle";

export function ReleaseLine({
	release,
}: {
	release: FetchCirclesShape["circles"][number]["releases"][number];
}) {
	const tracks = release.tracks;

	return (
		<li className="collection-tree-item flex flex-col gap-y-0.5 py-1">
			<a
				href={release.megaLink}
				target="_blank"
				rel="noopener noreferrer"
				className="w-fit hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
			>
				{release.name}
			</a>
			{tracks && tracks.length > 0 && (
				<ul className="collection-tree">
					{tracks.map((track) => (
						<li
							key={track.id}
							className="collection-tree-item py-0.5 text-muted-foreground"
						>
							{track.name}
						</li>
					))}
				</ul>
			)}
		</li>
	);
}
