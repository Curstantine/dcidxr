import { defineRelations } from "drizzle-orm";

import * as schema from "./schema.ts";

export const relations = defineRelations(schema, (r) => ({
	account: {
		user: r.one.user({ from: r.account.userId, to: r.user.id }),
	},
	session: {
		user: r.one.user({ from: r.session.userId, to: r.user.id }),
	},
	user: {
		accounts: r.many.account(),
		sessions: r.many.session(),
	},
	release: {
		circle: r.one.circle({ from: r.release.circleId, to: r.circle.id }),
		tracks: r.many.track(),
	},
	track: {
		circle: r.one.circle({ from: r.track.circleId, to: r.circle.id }),
		release: r.one.release({ from: r.track.releaseId, to: r.release.id }),
	},
	circle: {
		releases: r.many.release(),
		tracks: r.many.track(),
		missingDiscographies: r.many.missingDiscography(),
		changeLogEntries: r.many.changeLogEntry(),
	},
	missingDiscography: {
		circle: r.one.circle({ from: r.missingDiscography.circleId, to: r.circle.id }),
		releases: r.many.missingRelease(),
	},
	missingRelease: {
		discography: r.one.missingDiscography({
			from: r.missingRelease.discographyId,
			to: r.missingDiscography.id,
		}),
	},
	changeLogEntry: {
		circle: r.one.circle({ from: r.changeLogEntry.circleId, to: r.circle.id }),
	},
}));
