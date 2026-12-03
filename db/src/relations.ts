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
	collectionRelease: {
		circle: r.one.collectionCircle({
			from: r.collectionRelease.circleId,
			to: r.collectionCircle.id,
		}),
		tracks: r.many.collectionTrack(),
	},
	collectionTrack: {
		circle: r.one.collectionCircle({
			from: r.collectionTrack.circleId,
			to: r.collectionCircle.id,
		}),
		release: r.one.collectionRelease({
			from: r.collectionTrack.releaseId,
			to: r.collectionRelease.id,
		}),
	},
	collectionCircle: {
		releases: r.many.collectionRelease(),
		tracks: r.many.collectionTrack(),
		missingDiscographies: r.many.missingDiscography(),
		changeLogs: r.many.changeLog(),
	},
	missingDiscography: {
		circle: r.one.collectionCircle({
			from: r.missingDiscography.circleId,
			to: r.collectionCircle.id,
		}),
		releases: r.many.missingRelease(),
	},
	missingRelease: {
		discography: r.one.missingDiscography({
			from: r.missingRelease.discographyId,
			to: r.missingDiscography.id,
		}),
	},
	changeLog: {
		circle: r.one.collectionCircle({ from: r.changeLog.circleId, to: r.collectionCircle.id }),
	},
}));
