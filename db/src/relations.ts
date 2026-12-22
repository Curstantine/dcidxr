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
		submissions: r.many.sharedReleaseSubmission({ alias: "submitted_by" }),
		reviewedSubmissions: r.many.sharedReleaseSubmission({ alias: "reviewed_by" }),
		uploadRequests: r.many.uploadRequest(),
		favoriteCircles: r.many.userFavoriteCircle(),
		pushSubscriptions: r.many.pushSubscription(),
		notificationPreference: r.one.userNotificationPreference({
			from: r.user.id,
			to: r.userNotificationPreference.userId,
		}),
		notifications: r.many.userNotification(),
	},
	sharedRelease: {
		submissions: r.many.sharedReleaseSubmission(),
		fulfilledRequests: r.many.uploadRequest(),
	},
	sharedReleaseSubmission: {
		submittedBy: r.one.user({
			from: r.sharedReleaseSubmission.submittedByUserId,
			to: r.user.id,
			alias: "submitted_by",
		}),
		reviewedBy: r.one.user({
			from: r.sharedReleaseSubmission.reviewedByUserId,
			to: r.user.id,
			alias: "reviewed_by",
		}),
		approvedRelease: r.one.sharedRelease({
			from: r.sharedReleaseSubmission.approvedReleaseId,
			to: r.sharedRelease.id,
		}),
		uploadRequest: r.one.uploadRequest({
			from: r.sharedReleaseSubmission.requestId,
			to: r.uploadRequest.id,
		}),
	},
	uploadRequest: {
		requestedBy: r.one.user({
			from: r.uploadRequest.requestedByUserId,
			to: r.user.id,
		}),
		fulfilledRelease: r.one.sharedRelease({
			from: r.uploadRequest.fulfilledReleaseId,
			to: r.sharedRelease.id,
		}),
		submissions: r.many.sharedReleaseSubmission(),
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
		favoritedBy: r.many.userFavoriteCircle(),
		notifications: r.many.userNotification(),
	},
	userFavoriteCircle: {
		user: r.one.user({
			from: r.userFavoriteCircle.userId,
			to: r.user.id,
		}),
		circle: r.one.collectionCircle({
			from: r.userFavoriteCircle.circleId,
			to: r.collectionCircle.id,
		}),
	},
	pushSubscription: {
		user: r.one.user({
			from: r.pushSubscription.userId,
			to: r.user.id,
		}),
	},
	userNotificationPreference: {
		user: r.one.user({
			from: r.userNotificationPreference.userId,
			to: r.user.id,
		}),
	},
	userNotification: {
		user: r.one.user({
			from: r.userNotification.userId,
			to: r.user.id,
		}),
		circle: r.one.collectionCircle({
			from: r.userNotification.circleId,
			to: r.collectionCircle.id,
		}),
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
