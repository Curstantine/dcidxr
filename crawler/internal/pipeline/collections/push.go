package collections

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/config"
	"github.com/Curstantine/dcidxr/crawler/internal/db"
	"github.com/Curstantine/dcidxr/crawler/internal/jsonfile"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
	"github.com/Curstantine/dcidxr/crawler/internal/work"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	circleTxChunkSize      = 250
	chunkTrackBudget       = 15000
	releaseInsertChunkSize = 2000
)

var (
	bulkInsertCirclesSQL = fmt.Sprintf(`
		INSERT INTO collection_circle (source, name, mega_links, status, status_text, message_id, created_at, modified_at, search_vector)
		SELECT
			'discord'::entry_source,
			v.name,
			ARRAY(SELECT jsonb_array_elements_text(v.mega_links::jsonb)),
			v.status::circle_status,
			v.status_text,
			v.message_id,
			COALESCE(v.created_at, now()),
			v.modified_at,
			%s
		FROM unnest(
			$1::text[],
			$2::text[],
			$3::text[],
			$4::text[],
			$5::text[],
			$6::timestamptz[],
			$7::timestamptz[],
			$8::text[],
			$9::text[],
			$10::text[],
			$11::text[],
			$12::text[],
			$13::text[]
		) AS v(name, mega_links, status, status_text, message_id, created_at, modified_at, a_text, a_romaji, b_text, b_romaji, c_text, c_romaji)
		RETURNING id, name
	`, db.SearchVectorSQLExprPrefix("v"))

	bulkUpdateCirclesSQL = fmt.Sprintf(`
		UPDATE collection_circle AS c
		SET name = v.name,
			mega_links = ARRAY(SELECT jsonb_array_elements_text(v.mega_links::jsonb)),
			status = v.status::circle_status,
			status_text = v.status_text,
			message_id = v.message_id,
			created_at = COALESCE(v.created_at, c.created_at),
			modified_at = COALESCE(v.modified_at, c.modified_at),
			search_vector = CASE WHEN v.update_sv THEN %s ELSE c.search_vector END
		FROM unnest(
			$1::int4[],
			$2::text[],
			$3::text[],
			$4::text[],
			$5::text[],
			$6::text[],
			$7::timestamptz[],
			$8::timestamptz[],
			$9::bool[],
			$10::text[],
			$11::text[],
			$12::text[],
			$13::text[],
			$14::text[],
			$15::text[]
		) AS v(id, name, mega_links, status, status_text, message_id, created_at, modified_at, update_sv, a_text, a_romaji, b_text, b_romaji, c_text, c_romaji)
		WHERE c.id = v.id AND c.source = 'discord'::entry_source
	`, db.SearchVectorSQLExprPrefix("v"))
)

type existingCircleRow struct {
	id         int32
	source     model.EntrySource
	name       string
	megaLinks  []string
	status     model.CircleStatus
	statusText string
	messageID  *string
	createdAt  time.Time
	modifiedAt *time.Time
}

type existingReleaseRow struct {
	ID       int32
	Name     string
	MegaLink string
	CircleID int32
	Images   []string
}

type releaseInsertItem struct {
	name   string
	link   string
	images []string
	files  []model.ReleaseFile
}

type releaseUpdateItem struct {
	id           int32
	name         string
	images       []string
	updateImages bool
}

type trackInsertItem struct {
	name      string
	circleID  int32
	releaseID int32
}

type preparedCirclePlan struct {
	circleID            int32
	circleName          string
	isNew               bool
	circleNameChanged   bool
	toDeleteIDs         []int32
	toDeleteNames       []string
	releasesToInsert    []releaseInsertItem
	releasesToUpdate    []releaseUpdateItem
	releaseIDsClearTrk  []int32
	tracksForUpdatedRel []trackInsertItem
	nextLinks           []string
	nextLinksJSON       string
	nextStatus          model.CircleStatus
	nextStatusText      string
	nextMessageID       *string
	nextCreatedAt       *time.Time
	nextModifiedAt      *time.Time
	metaChanged         bool
	searchChanged       bool
	modifiedAtOnly      bool
	createdAtOnly       bool
	search              db.WeightedSearchFields
}

type chunkStat struct {
	inserted                int
	updated                 int
	deleted                 int
	modAtUpdated            int
	hasCircleIdentityChange bool
	releaseEvents           []db.CircleReleaseEvent
}

type pendingReleaseInsert struct {
	circleID int32
	item     releaseInsertItem
}

type releaseTrackApplyInput struct {
	deleteReleaseIDs    []int32
	releasesToUpdate    []releaseUpdateItem
	clearTrackRelIDs    []int32
	pendingReleases     []pendingReleaseInsert
	tracksForUpdatedRel []trackInsertItem
}

type releaseTrackApplyResult struct {
	inserted int
	updated  int
	deleted  int
}

func normalizeStringPtr(s *string) *string {
	if s == nil {
		return nil
	}
	return normalizeStr(*s)
}

func normalizeStr(s string) *string {
	trimmed := strings.TrimSpace(s)
	if trimmed == "" {
		return nil
	}
	return new(trimmed)
}

func normalizeStatus(status *string) model.CircleStatus {
	if status == nil {
		return model.StatusIncomplete
	}
	switch *status {
	case "missing":
		return model.StatusMissing
	case "complete", "completed":
		return model.StatusComplete
	case "incomplete":
		return model.StatusIncomplete
	default:
		return model.StatusIncomplete
	}
}

func buildStatusText(group model.CrawledGroup, mapped model.CircleStatus) string {
	sourceStatus := normalizeStringPtr(group.Status)
	statusMeta := normalizeStringPtr(group.StatusMeta)

	var parts []string
	if sourceStatus != nil {
		parts = append(parts, *sourceStatus)
	}
	if statusMeta != nil {
		parts = append(parts, fmt.Sprintf("[%s]", *statusMeta))
	}
	if len(parts) > 0 {
		return strings.Join(parts, " - ")
	}

	switch mapped {
	case model.StatusComplete:
		return "Completed"
	case model.StatusMissing:
		return "Missing releases"
	default:
		return "Incomplete"
	}
}

func normalizeMegaLinks(raw []string) []string {
	var cleaned []string
	for _, s := range raw {
		if norm := normalizeStr(s); norm != nil {
			cleaned = append(cleaned, *norm)
		}
	}
	return work.DedupeByKey(cleaned, func(s string) string { return s })
}

func normalizeCircle(c model.CrawledGroup) (model.CrawledGroup, error) {
	namePtr := normalizeStr(c.Circle)
	if namePtr == nil {
		return model.CrawledGroup{}, errors.New("collections: invalid group: expected non-empty 'circle' name")
	}

	links := normalizeMegaLinks(c.Links)
	releases := work.DedupeByKey(c.Releases, func(r model.Release) string { return r.Link })

	errs := c.Errors
	if errs == nil {
		errs = []string{}
	}

	return model.CrawledGroup{
		GroupBase: model.GroupBase{
			Circle:           *namePtr,
			Links:            links,
			MessageID:        normalizeStringPtr(c.MessageID),
			MissingMessageID: normalizeStringPtr(c.MissingMessageID),
			Status:           normalizeStringPtr(c.Status),
			StatusMeta:       normalizeStringPtr(c.StatusMeta),
			CreatedAt:        normalizeStringPtr(c.CreatedAt),
			ModifiedAt:       normalizeStringPtr(c.ModifiedAt),
		},
		Releases: releases,
		Errors:   errs,
	}, nil
}

func sameSortedStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	if len(a) == 0 {
		return true
	}
	if len(a) == 1 {
		return a[0] == b[0]
	}
	if slices.Equal(a, b) {
		return true
	}
	sa := slices.Clone(a)
	sb := slices.Clone(b)
	slices.Sort(sa)
	slices.Sort(sb)
	return slices.Equal(sa, sb)
}

func sharesAnyString(a, b []string) bool {
	if len(a) == 0 || len(b) == 0 {
		return false
	}
	if len(a)*len(b) <= 64 {
		for _, s := range a {
			if slices.Contains(b, s) {
				return true
			}
		}
		return false
	}
	small, large := a, b
	if len(b) < len(a) {
		small, large = b, a
	}
	set := make(map[string]struct{}, len(small))
	for _, s := range small {
		set[s] = struct{}{}
	}
	for _, s := range large {
		if _, ok := set[s]; ok {
			return true
		}
	}
	return false
}

func matchExistingCircles(circles []model.CrawledGroup, existingByName map[string]existingCircleRow) map[string]existingCircleRow {
	matched := make(map[string]existingCircleRow, len(circles))
	claimedIDs := make(map[int32]bool, len(circles))

	// Pass 1: exact name matches always claim their existing circle row first.
	for _, g := range circles {
		if row, ok := existingByName[g.Circle]; ok {
			matched[g.Circle] = row
			claimedIDs[row.id] = true
		}
	}

	// Pass 2: match newly qualified circles against unclaimed base-name rows
	// when confirmed by a shared MEGA link or Discord message ID.
	type renameCandidate struct {
		circle string
		row    existingCircleRow
		prio   int
	}
	candidatesByID := make(map[int32][]renameCandidate)
	var candidateOrder []int32

	for _, g := range circles {
		if _, ok := matched[g.Circle]; ok {
			continue
		}
		for _, base := range db.CircleBaseNames(g.Circle) {
			row, ok := existingByName[base]
			if !ok || claimedIDs[row.id] {
				continue
			}
			linkMatch := sharesAnyString(row.megaLinks, g.Links)
			msgMatch := row.messageID != nil && g.MessageID != nil && *row.messageID == *g.MessageID
			if !linkMatch && !msgMatch {
				continue
			}
			prio := 1
			if linkMatch {
				prio = 2
			}
			if _, exists := candidatesByID[row.id]; !exists {
				candidateOrder = append(candidateOrder, row.id)
			}
			candidatesByID[row.id] = append(candidatesByID[row.id], renameCandidate{
				circle: g.Circle,
				row:    row,
				prio:   prio,
			})
			break
		}
	}

	for _, rowID := range candidateOrder {
		cands := candidatesByID[rowID]
		best := cands[0]
		for _, c := range cands[1:] {
			if c.prio > best.prio {
				best = c
			}
		}
		matched[best.circle] = best.row
		claimedIDs[rowID] = true
	}

	return matched
}

func loadExistingCircles(ctx context.Context, pool *pgxpool.Pool) (map[string]existingCircleRow, error) {
	slog.Info("loading existing circles")
	rows, err := pool.Query(ctx, `
		SELECT id, source::text, name, mega_links, status::text, status_text, message_id, created_at, modified_at
		FROM collection_circle
	`)
	if err != nil {
		return nil, err
	}
	collected, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (existingCircleRow, error) {
		var r existingCircleRow
		var src, st string
		err := row.Scan(&r.id, &src, &r.name, &r.megaLinks, &st, &r.statusText, &r.messageID, &r.createdAt, &r.modifiedAt)
		r.source = model.EntrySource(src)
		r.status = model.CircleStatus(st)
		return r, err
	})
	if err != nil {
		return nil, err
	}

	existingByName := make(map[string]existingCircleRow, len(collected))
	for _, r := range collected {
		existingByName[r.name] = r
	}
	return existingByName, nil
}

func loadChunkReleasesAndTracks(ctx context.Context, pool *pgxpool.Pool, circleIDs []int32) (map[int32][]existingReleaseRow, map[int32][]string, error) {
	releasesByCircle := make(map[int32][]existingReleaseRow)
	tracksByRelease := make(map[int32][]string)
	if len(circleIDs) == 0 {
		return releasesByCircle, tracksByRelease, nil
	}

	batch := &pgx.Batch{}
	batch.Queue(`
		SELECT id, name, mega_link, circle_id, images
		FROM collection_release
		WHERE circle_id = ANY($1::int4[])
	`, circleIDs)
	batch.Queue(`
		SELECT release_id, name
		FROM collection_track
		WHERE circle_id = ANY($1::int4[])
	`, circleIDs)

	br := pool.SendBatch(ctx, batch)
	defer br.Close()

	relRows, err := br.Query()
	if err != nil {
		return nil, nil, err
	}
	collectedRels, err := pgx.CollectRows(relRows, pgx.RowToStructByPos[existingReleaseRow])
	if err != nil {
		return nil, nil, err
	}
	for _, r := range collectedRels {
		releasesByCircle[r.CircleID] = append(releasesByCircle[r.CircleID], r)
	}

	tRows, err := br.Query()
	if err != nil {
		return nil, nil, err
	}
	type trackRow struct {
		ReleaseID int32
		Name      string
	}
	collectedTracks, err := pgx.CollectRows(tRows, pgx.RowToStructByPos[trackRow])
	if err != nil {
		return nil, nil, err
	}
	for _, t := range collectedTracks {
		tracksByRelease[t.ReleaseID] = append(tracksByRelease[t.ReleaseID], t.Name)
	}

	if err := br.Close(); err != nil {
		return nil, nil, err
	}
	return releasesByCircle, tracksByRelease, nil
}

type releaseDiff struct {
	toDeleteIDs         []int32
	toDeleteNames       []string
	releasesToInsert    []releaseInsertItem
	releasesToUpdate    []releaseUpdateItem
	releaseIDsClearTrk  []int32
	tracksForUpdatedRel []trackInsertItem
	relNameChanged      bool
}

func (d releaseDiff) hasChanges() bool {
	return len(d.toDeleteIDs) > 0 ||
		len(d.releasesToInsert) > 0 ||
		len(d.releasesToUpdate) > 0 ||
		len(d.releaseIDsClearTrk) > 0
}

func diffReleasesAndTracks(
	circleID int32,
	incomingReleases []model.Release,
	existing []existingReleaseRow,
	tracksByRelease map[int32][]string,
	hasCoversIndex bool,
	coversByReleaseLink map[string][]string,
) releaseDiff {
	existingByLink := make(map[string]existingReleaseRow, len(existing))
	for _, r := range existing {
		existingByLink[r.MegaLink] = r
	}
	incoming := make(map[string]struct{}, len(incomingReleases))
	for _, r := range incomingReleases {
		incoming[r.Link] = struct{}{}
	}

	var diff releaseDiff
	for _, r := range existing {
		if _, ok := incoming[r.MegaLink]; !ok {
			diff.toDeleteIDs = append(diff.toDeleteIDs, r.ID)
			diff.toDeleteNames = append(diff.toDeleteNames, r.Name)
		}
	}

	for _, item := range incomingReleases {
		var nextImages []string
		if hasCoversIndex {
			nextImages = coversByReleaseLink[item.Link]
			if nextImages == nil {
				nextImages = []string{}
			}
		}

		current, ok := existingByLink[item.Link]
		if !ok {
			diff.releasesToInsert = append(diff.releasesToInsert, releaseInsertItem{
				name:   item.Name,
				link:   item.Link,
				images: nextImages,
				files:  item.Files,
			})
			continue
		}

		relNameChanged := current.Name != item.Name
		if relNameChanged {
			diff.relNameChanged = true
		}
		imagesChanged := hasCoversIndex && !slices.Equal(current.Images, nextImages)

		tracksChanged := false
		prevTracks := tracksByRelease[current.ID]
		if len(prevTracks) != len(item.Files) {
			tracksChanged = true
		} else if len(item.Files) > 0 {
			nextTrackNames := make([]string, len(item.Files))
			for i, f := range item.Files {
				nextTrackNames[i] = f.Name
			}
			tracksChanged = !sameSortedStrings(prevTracks, nextTrackNames)
		}

		if relNameChanged || imagesChanged {
			diff.releasesToUpdate = append(diff.releasesToUpdate, releaseUpdateItem{
				id:           current.ID,
				name:         item.Name,
				images:       nextImages,
				updateImages: imagesChanged,
			})
		}
		if tracksChanged {
			diff.releaseIDsClearTrk = append(diff.releaseIDsClearTrk, current.ID)
			for _, f := range item.Files {
				diff.tracksForUpdatedRel = append(diff.tracksForUpdatedRel, trackInsertItem{
					name:      f.Name,
					circleID:  circleID,
					releaseID: current.ID,
				})
			}
		}
	}

	return diff
}

func planCircleSync(
	group model.CrawledGroup,
	currentCircle existingCircleRow,
	existing []existingReleaseRow,
	tracksByRelease map[int32][]string,
	isNew bool,
	hasCoversIndex bool,
	coversByReleaseLink map[string][]string,
) (*preparedCirclePlan, error) {
	id := currentCircle.id
	diff := diffReleasesAndTracks(id, group.Releases, existing, tracksByRelease, hasCoversIndex, coversByReleaseLink)

	nextStatus := normalizeStatus(group.Status)
	nextStatusText := buildStatusText(group, nextStatus)
	circleNameChanged := isNew || currentCircle.name != group.Circle
	metaChanged := circleNameChanged ||
		currentCircle.status != nextStatus ||
		currentCircle.statusText != nextStatusText ||
		!work.PtrEqual(currentCircle.messageID, group.MessageID) ||
		!sameSortedStrings(currentCircle.megaLinks, group.Links)

	nextCreatedAt := db.ParseTimestamp(group.CreatedAt)
	nextModAt := db.ParseTimestamp(group.ModifiedAt)
	hasRelChanges := diff.hasChanges()
	if !isNew && !metaChanged && !hasRelChanges {
		needsMod := db.NeedsModifiedAtUpdate(currentCircle.modifiedAt, nextModAt)
		needsCreated := db.NeedsCreatedAtUpdate(currentCircle.createdAt, nextCreatedAt)
		if needsMod || needsCreated {
			return &preparedCirclePlan{
				circleID:       id,
				circleName:     group.Circle,
				nextCreatedAt:  nextCreatedAt,
				nextModifiedAt: nextModAt,
				modifiedAtOnly: needsMod,
				createdAtOnly:  needsCreated,
			}, nil
		}
		return nil, nil
	}

	searchChanged := isNew ||
		currentCircle.name != group.Circle ||
		len(diff.toDeleteIDs) > 0 ||
		len(diff.releasesToInsert) > 0 ||
		diff.relNameChanged ||
		len(diff.releaseIDsClearTrk) > 0

	var search db.WeightedSearchFields
	if searchChanged {
		releaseNames := make([]string, len(group.Releases))
		var trackNames []string
		for i, r := range group.Releases {
			releaseNames[i] = r.Name
			for _, f := range r.Files {
				trackNames = append(trackNames, f.Name)
			}
		}
		var err error
		search, err = db.PrepareWeightedSearchVector([]string{group.Circle}, releaseNames, trackNames)
		if err != nil {
			return nil, err
		}
	}

	linksJSON, err := db.MarshalStringArrayJSON(group.Links)
	if err != nil {
		return nil, err
	}

	return &preparedCirclePlan{
		circleID:            id,
		circleName:          group.Circle,
		isNew:               isNew,
		circleNameChanged:   circleNameChanged,
		toDeleteIDs:         diff.toDeleteIDs,
		toDeleteNames:       diff.toDeleteNames,
		releasesToInsert:    diff.releasesToInsert,
		releasesToUpdate:    diff.releasesToUpdate,
		releaseIDsClearTrk:  diff.releaseIDsClearTrk,
		tracksForUpdatedRel: diff.tracksForUpdatedRel,
		nextLinks:           group.Links,
		nextLinksJSON:       linksJSON,
		nextStatus:          nextStatus,
		nextStatusText:      nextStatusText,
		nextMessageID:       group.MessageID,
		nextCreatedAt:       nextCreatedAt,
		nextModifiedAt:      nextModAt,
		metaChanged:         metaChanged,
		searchChanged:       searchChanged,
		search:              search,
	}, nil
}

func applyReleaseAndTrackDiffs(ctx context.Context, tx pgx.Tx, in releaseTrackApplyInput) (releaseTrackApplyResult, error) {
	var res releaseTrackApplyResult

	// Step B: Bulk delete removed releases.
	if len(in.deleteReleaseIDs) > 0 {
		res.deleted += len(in.deleteReleaseIDs)
		if err := db.DeleteByIDsInChunks(ctx, tx, "collection_release", "id", in.deleteReleaseIDs, db.DefaultChunkSize); err != nil {
			return res, err
		}
	}

	// Step C: Bulk update changed releases.
	if len(in.releasesToUpdate) > 0 {
		res.updated += len(in.releasesToUpdate)
		for uChunk := range slices.Chunk(in.releasesToUpdate, db.DefaultChunkSize) {
			uIDs := make([]int32, len(uChunk))
			uNames := make([]string, len(uChunk))
			uImagesJSON := make([]string, len(uChunk))
			uUpdateImages := make([]bool, len(uChunk))
			for i, u := range uChunk {
				uIDs[i] = u.id
				uNames[i] = u.name
				uUpdateImages[i] = u.updateImages
				imgJSON, err := db.MarshalStringArrayJSON(u.images)
				if err != nil {
					return res, err
				}
				uImagesJSON[i] = imgJSON
			}
			if _, err := tx.Exec(ctx, `
				UPDATE collection_release AS r
				SET name = v.name,
				    images = CASE WHEN v.update_images THEN ARRAY(SELECT jsonb_array_elements_text(v.images::jsonb)) ELSE r.images END
				FROM unnest($1::int4[], $2::text[], $3::text[], $4::bool[]) AS v(id, name, images, update_images)
				WHERE r.id = v.id
			`, uIDs, uNames, uImagesJSON, uUpdateImages); err != nil {
				return res, err
			}
		}
	}

	// Step D: Bulk delete tracks for updated releases.
	if len(in.clearTrackRelIDs) > 0 {
		if err := db.DeleteByIDsInChunks(ctx, tx, "collection_track", "release_id", in.clearTrackRelIDs, db.DefaultChunkSize); err != nil {
			return res, err
		}
	}

	// Step E: Bulk insert new releases.
	allTracksToInsert := slices.Clone(in.tracksForUpdatedRel)
	res.inserted += len(allTracksToInsert)

	type releaseKey struct {
		circleID int32
		link     string
	}
	for rChunk := range slices.Chunk(in.pendingReleases, releaseInsertChunkSize) {
		cIDs := make([]int32, len(rChunk))
		rNames := make([]string, len(rChunk))
		rLinks := make([]string, len(rChunk))
		rImagesJSON := make([]string, len(rChunk))
		for i, pr := range rChunk {
			cIDs[i] = pr.circleID
			rNames[i] = pr.item.name
			rLinks[i] = pr.item.link
			imgJSON, err := db.MarshalStringArrayJSON(pr.item.images)
			if err != nil {
				return res, err
			}
			rImagesJSON[i] = imgJSON
		}
		rows, err := tx.Query(ctx, `
			INSERT INTO collection_release (circle_id, name, mega_link, images)
			SELECT v.circle_id, v.name, v.mega_link, ARRAY(SELECT jsonb_array_elements_text(v.images::jsonb))
			FROM unnest($1::int4[], $2::text[], $3::text[], $4::text[]) AS v(circle_id, name, mega_link, images)
			RETURNING id, circle_id, mega_link
		`, cIDs, rNames, rLinks, rImagesJSON)
		if err != nil {
			return res, err
		}
		type insertedRel struct {
			ID       int32
			CircleID int32
			Link     string
		}
		inserted, err := pgx.CollectRows(rows, pgx.RowToStructByPos[insertedRel])
		if err != nil {
			return res, err
		}
		idMap := make(map[releaseKey]int32, len(inserted))
		for _, r := range inserted {
			idMap[releaseKey{circleID: r.CircleID, link: r.Link}] = r.ID
		}
		res.inserted += len(inserted)

		for _, pr := range rChunk {
			rID, ok := idMap[releaseKey{circleID: pr.circleID, link: pr.item.link}]
			if !ok {
				return res, fmt.Errorf("collections: missing inserted release id for circle %d link %q", pr.circleID, pr.item.link)
			}
			if len(pr.item.files) == 0 {
				continue
			}
			res.inserted += len(pr.item.files)
			for _, f := range pr.item.files {
				allTracksToInsert = append(allTracksToInsert, trackInsertItem{
					name:      f.Name,
					circleID:  pr.circleID,
					releaseID: rID,
				})
			}
		}
	}

	// Step F: Single bulk CopyFrom for all tracks.
	if len(allTracksToInsert) > 0 {
		if _, err := tx.CopyFrom(
			ctx,
			pgx.Identifier{"collection_track"},
			[]string{"name", "circle_id", "release_id"},
			pgx.CopyFromSlice(len(allTracksToInsert), func(i int) ([]any, error) {
				t := allTracksToInsert[i]
				return []any{t.name, t.circleID, t.releaseID}, nil
			}),
		); err != nil {
			return res, err
		}
	}

	return res, nil
}

func collectCircleReleaseEvent(circleID int32, circleName string, releasesToInsert []releaseInsertItem, toDeleteNames []string) (db.CircleReleaseEvent, bool) {
	if len(releasesToInsert) == 0 {
		return db.CircleReleaseEvent{}, false
	}
	insertedNames := make([]string, len(releasesToInsert))
	for i, r := range releasesToInsert {
		insertedNames[i] = r.name
	}
	added := db.FilterTrulyNewReleases(insertedNames, toDeleteNames)
	if len(added) == 0 {
		return db.CircleReleaseEvent{}, false
	}
	return db.CircleReleaseEvent{
		CircleID:      circleID,
		CircleName:    circleName,
		AddedReleases: added,
	}, true
}

func notifyCircleReleaseEvents(ctx context.Context, cfg config.Config, pool *pgxpool.Pool, events []db.CircleReleaseEvent, label string) int64 {
	if cfg.SkipNotifications || len(events) == 0 {
		return 0
	}
	insertedNotifs, notifErr := db.InsertCircleReleaseNotifications(ctx, pool, events)
	if notifErr != nil {
		slog.Error("failed to insert "+label+" release notifications", "events", len(events), "err", notifErr)
		return 0
	}
	if insertedNotifs > 0 {
		if dispatchErr := db.DispatchNotifications(ctx, cfg, nil); dispatchErr != nil {
			slog.Error("failed to dispatch "+label+" push notifications", "notifications", insertedNotifs, "err", dispatchErr)
		}
	}
	return insertedNotifs
}

func applyCirclePlans(ctx context.Context, pool *pgxpool.Pool, plans []*preparedCirclePlan) (chunkStat, error) {
	var stat chunkStat
	err := db.WithFastTx(ctx, pool, func(tx pgx.Tx) error {
		stat = chunkStat{}

		circleIDs := make([]int32, len(plans))
		var newPlanIndices []int
		var existingPlanIndices []int
		for i, plan := range plans {
			if plan.isNew {
				newPlanIndices = append(newPlanIndices, i)
			} else {
				circleIDs[i] = plan.circleID
				existingPlanIndices = append(existingPlanIndices, i)
			}
		}

		// Step A: Bulk insert new circles with search_vector and modified_at in one statement.
		if len(newPlanIndices) > 0 {
			n := len(newPlanIndices)
			names := make([]string, n)
			linksJSON := make([]string, n)
			statuses := make([]string, n)
			statusTexts := make([]string, n)
			messageIDs := make([]*string, n)
			createdAts := make([]*time.Time, n)
			modifiedAts := make([]*time.Time, n)
			searchCols := db.NewWeightedSearchColumns(n)

			for j, idx := range newPlanIndices {
				p := plans[idx]
				names[j] = p.circleName
				linksJSON[j] = p.nextLinksJSON
				statuses[j] = string(p.nextStatus)
				statusTexts[j] = p.nextStatusText
				messageIDs[j] = p.nextMessageID
				createdAts[j] = p.nextCreatedAt
				modifiedAts[j] = p.nextModifiedAt
				searchCols.Set(j, p.search)
			}

			rows, err := tx.Query(ctx, bulkInsertCirclesSQL,
				names, linksJSON, statuses, statusTexts, messageIDs, createdAts, modifiedAts,
				searchCols.AText, searchCols.ARomaji, searchCols.BText, searchCols.BRomaji, searchCols.CText, searchCols.CRomaji,
			)
			if err != nil {
				return err
			}
			type insertedCircle struct {
				ID   int32
				Name string
			}
			inserted, err := pgx.CollectRows(rows, pgx.RowToStructByPos[insertedCircle])
			if err != nil {
				return err
			}
			idByName := make(map[string]int32, len(inserted))
			for _, ic := range inserted {
				idByName[ic.Name] = ic.ID
			}
			for _, idx := range newPlanIndices {
				id, ok := idByName[plans[idx].circleName]
				if !ok {
					return fmt.Errorf("collections: missing inserted circle id for %q", plans[idx].circleName)
				}
				circleIDs[idx] = id
			}
			stat.inserted += n
		}

		// Steps B-F: Apply release and track diffs across all plans.
		var applyIn releaseTrackApplyInput
		for i, plan := range plans {
			cid := circleIDs[i]
			if plan.circleNameChanged {
				stat.hasCircleIdentityChange = true
			}
			applyIn.deleteReleaseIDs = append(applyIn.deleteReleaseIDs, plan.toDeleteIDs...)
			applyIn.releasesToUpdate = append(applyIn.releasesToUpdate, plan.releasesToUpdate...)
			applyIn.clearTrackRelIDs = append(applyIn.clearTrackRelIDs, plan.releaseIDsClearTrk...)
			applyIn.tracksForUpdatedRel = append(applyIn.tracksForUpdatedRel, plan.tracksForUpdatedRel...)
			for _, r := range plan.releasesToInsert {
				applyIn.pendingReleases = append(applyIn.pendingReleases, pendingReleaseInsert{circleID: cid, item: r})
			}
		}
		rtRes, err := applyReleaseAndTrackDiffs(ctx, tx, applyIn)
		if err != nil {
			return err
		}
		stat.inserted += rtRes.inserted
		stat.updated += rtRes.updated
		stat.deleted += rtRes.deleted

		// Step G: Bulk update existing circles in one statement.
		if len(existingPlanIndices) > 0 {
			n := len(existingPlanIndices)
			ids := make([]int32, n)
			names := make([]string, n)
			linksJSON := make([]string, n)
			statuses := make([]string, n)
			statusTexts := make([]string, n)
			messageIDs := make([]*string, n)
			createdAts := make([]*time.Time, n)
			modifiedAts := make([]*time.Time, n)
			updateSV := make([]bool, n)
			searchCols := db.NewWeightedSearchColumns(n)

			for j, idx := range existingPlanIndices {
				p := plans[idx]
				if p.metaChanged {
					stat.updated++
				}
				ids[j] = circleIDs[idx]
				names[j] = p.circleName
				linksJSON[j] = p.nextLinksJSON
				statuses[j] = string(p.nextStatus)
				statusTexts[j] = p.nextStatusText
				messageIDs[j] = p.nextMessageID
				createdAts[j] = p.nextCreatedAt
				modifiedAts[j] = p.nextModifiedAt
				updateSV[j] = p.searchChanged
				searchCols.Set(j, p.search)
			}

			if _, err := tx.Exec(ctx, bulkUpdateCirclesSQL,
				ids, names, linksJSON, statuses, statusTexts, messageIDs, createdAts, modifiedAts, updateSV,
				searchCols.AText, searchCols.ARomaji, searchCols.BText, searchCols.BRomaji, searchCols.CText, searchCols.CRomaji,
			); err != nil {
				return err
			}
		}

		return nil
	})
	if err == nil {
		for _, plan := range plans {
			if plan.isNew {
				continue
			}
			if ev, ok := collectCircleReleaseEvent(plan.circleID, plan.circleName, plan.releasesToInsert, plan.toDeleteNames); ok {
				stat.releaseEvents = append(stat.releaseEvents, ev)
			}
		}
	}
	return stat, err
}

func groupWeight(g model.CrawledGroup) int {
	weight := len(g.Releases)
	for _, r := range g.Releases {
		weight += len(r.Files)
	}
	return weight
}

func buildWeightedChunks(groups []model.CrawledGroup, maxCircles, maxWeight int) [][]model.CrawledGroup {
	if len(groups) == 0 {
		return nil
	}
	if maxCircles <= 0 {
		maxCircles = len(groups)
	}
	if maxWeight <= 0 {
		maxWeight = 1
	}

	sorted := slices.Clone(groups)
	slices.SortFunc(sorted, func(a, b model.CrawledGroup) int {
		if c := cmp.Compare(groupWeight(b), groupWeight(a)); c != 0 {
			return c
		}
		return cmp.Compare(a.Circle, b.Circle)
	})

	var chunks [][]model.CrawledGroup
	var cur []model.CrawledGroup
	curWeight := 0

	for _, g := range sorted {
		w := groupWeight(g)
		if len(cur) > 0 && (len(cur) >= maxCircles || curWeight+w > maxWeight) {
			chunks = append(chunks, cur)
			cur = nil
			curWeight = 0
		}
		cur = append(cur, g)
		curWeight += w
	}
	if len(cur) > 0 {
		chunks = append(chunks, cur)
	}
	return chunks
}

func Push(ctx context.Context, cfg config.Config, inputArg string, existingPool *pgxpool.Pool) error {
	inputPath := cfg.ResolvePath(inputArg, "dist/collections/releases.json")
	coversIndexPath := filepath.Join(filepath.Dir(inputPath), "images.json")

	input, err := jsonfile.Read[model.CrawlOutputPayload](inputPath)
	if err != nil {
		return err
	}
	if input.Groups == nil {
		return errors.New("collections: invalid input JSON: expected top-level 'groups' array")
	}

	var coversByReleaseLink map[string][]string
	hasCoversIndex := false
	if idxPayload, ok, err := jsonfile.ReadOptional[model.CollectionCoversIndexPayload](coversIndexPath); err != nil {
		return err
	} else if ok {
		hasCoversIndex = true
		coversByReleaseLink = idxPayload.CoversByReleaseLink
		if coversByReleaseLink == nil {
			coversByReleaseLink = make(map[string][]string)
		}
	} else {
		slog.Info("no images.json found; preserving existing DB images for collection releases", "path", coversIndexPath)
	}

	circles := make([]model.CrawledGroup, 0, len(input.Groups))
	for _, g := range input.Groups {
		norm, err := normalizeCircle(g)
		if err != nil {
			return err
		}
		circles = append(circles, norm)
	}
	circles = work.DedupeByKey(circles, func(c model.CrawledGroup) string { return c.Circle })
	if len(circles) == 0 {
		slog.Info("no groups found; nothing to push")
		return nil
	}

	return db.WithPool(ctx, existingPool, cfg.DatabaseURL, func(pool *pgxpool.Pool) error {
		existingByName, err := loadExistingCircles(ctx, pool)
		if err != nil {
			return err
		}
		matchedExisting := matchExistingCircles(circles, existingByName)

		toSync := make([]model.CrawledGroup, 0, len(circles))
		var skippedCreatedAt []db.TimestampUpdate
		skippedCount := 0
		for _, g := range circles {
			if existing, ok := matchedExisting[g.Circle]; ok {
				if existing.source != model.SourceDiscord {
					skippedCount++
					continue
				}
				if existing.name == g.Circle && db.ShouldSkipByModifiedAt(existing.modifiedAt, g.ModifiedAt, cfg.ForceFull) {
					skippedCount++
					if srcCreatedAt := db.ParseTimestamp(g.CreatedAt); db.NeedsCreatedAtUpdate(existing.createdAt, srcCreatedAt) {
						skippedCreatedAt = append(skippedCreatedAt, db.TimestampUpdate{ID: existing.id, Time: *srcCreatedAt})
					}
					continue
				}
			}
			toSync = append(toSync, g)
		}
		if err := work.Do(ctx, db.BatchRetryOptions, func(ctx context.Context) error {
			return db.BatchUpdateCreatedAt(ctx, pool, "collection_circle", "id", skippedCreatedAt, db.DefaultChunkSize)
		}); err != nil {
			return err
		}

		circleChunks := buildWeightedChunks(toSync, circleTxChunkSize, chunkTrackBudget)
		activeWorkers := min(db.SyncConcurrency, max(1, len(circleChunks)))
		planConcurrency := work.SubConcurrency(activeWorkers)
		var processed atomic.Int64
		var modAtUpdated atomic.Int64

		stats, err := work.Map(ctx, circleChunks, db.SyncConcurrency, func(ctx context.Context, chunk []model.CrawledGroup) (chunkStat, error) {
			type chunkLoaded struct {
				releasesByCircle map[int32][]existingReleaseRow
				tracksByRelease  map[int32][]string
			}
			existingCircleIDs := make([]int32, 0, len(chunk))
			for _, g := range chunk {
				if row, ok := matchedExisting[g.Circle]; ok {
					existingCircleIDs = append(existingCircleIDs, row.id)
				}
			}

			loaded, err := work.DoValue(ctx, db.BatchRetryOptions, func(ctx context.Context) (chunkLoaded, error) {
				rels, tracks, loadErr := loadChunkReleasesAndTracks(ctx, pool, existingCircleIDs)
				return chunkLoaded{releasesByCircle: rels, tracksByRelease: tracks}, loadErr
			})
			if err != nil {
				return chunkStat{}, err
			}

			maybePlans, err := work.Map(ctx, chunk, planConcurrency, func(_ context.Context, group model.CrawledGroup) (*preparedCirclePlan, error) {
				currentCircle, exists := matchedExisting[group.Circle]
				var existingRels []existingReleaseRow
				if exists {
					existingRels = loaded.releasesByCircle[currentCircle.id]
				}
				return planCircleSync(group, currentCircle, existingRels, loaded.tracksByRelease, !exists, hasCoversIndex, coversByReleaseLink)
			})
			if err != nil {
				return chunkStat{}, err
			}

			var modAtOnly []db.TimestampUpdate
			var createdAtOnly []db.TimestampUpdate
			var plans []*preparedCirclePlan
			for _, p := range maybePlans {
				if p == nil {
					continue
				}
				if p.modifiedAtOnly || p.createdAtOnly {
					if p.modifiedAtOnly && p.nextModifiedAt != nil {
						modAtOnly = append(modAtOnly, db.TimestampUpdate{ID: p.circleID, Time: *p.nextModifiedAt})
					}
					if p.createdAtOnly && p.nextCreatedAt != nil {
						createdAtOnly = append(createdAtOnly, db.TimestampUpdate{ID: p.circleID, Time: *p.nextCreatedAt})
					}
					continue
				}
				plans = append(plans, p)
			}

			if err := work.Do(ctx, db.BatchRetryOptions, func(ctx context.Context) error {
				return db.BatchUpdateModifiedAt(ctx, pool, "collection_circle", "id", modAtOnly, db.DefaultChunkSize)
			}); err != nil {
				return chunkStat{}, err
			}
			if err := work.Do(ctx, db.BatchRetryOptions, func(ctx context.Context) error {
				return db.BatchUpdateCreatedAt(ctx, pool, "collection_circle", "id", createdAtOnly, db.DefaultChunkSize)
			}); err != nil {
				return chunkStat{}, err
			}

			var stat chunkStat
			if len(plans) > 0 {
				stat, err = work.DoValue(ctx, db.BatchRetryOptions, func(ctx context.Context) (chunkStat, error) {
					return applyCirclePlans(ctx, pool, plans)
				})
				if err != nil {
					return chunkStat{}, err
				}
			}
			stat.modAtUpdated = len(modAtOnly)

			if stat.modAtUpdated > 0 {
				modAtUpdated.Add(int64(stat.modAtUpdated))
			}
			n := processed.Add(int64(len(chunk)))
			slog.Info("synchronized collections chunk",
				"progress", n,
				"total", len(toSync),
				"circles", len(chunk),
				"inserted", stat.inserted,
				"updated", stat.updated,
				"deleted", stat.deleted,
			)
			return stat, nil
		})
		if err != nil {
			return err
		}

		var iCount, uCount, dCount int
		var hasCircleIdentityChange bool
		var releaseEvents []db.CircleReleaseEvent
		for _, s := range stats {
			iCount += s.inserted
			uCount += s.updated
			dCount += s.deleted
			if s.hasCircleIdentityChange {
				hasCircleIdentityChange = true
			}
			releaseEvents = append(releaseEvents, s.releaseEvents...)
		}

		var postErrs []error
		if hasCircleIdentityChange {
			mLinked, cLinked, linkErr := db.LinkUnlinkedCircleReferences(ctx, pool)
			if linkErr != nil {
				postErrs = append(postErrs, fmt.Errorf("link unlinked circle references: %w", linkErr))
			} else if mLinked > 0 || cLinked > 0 {
				slog.Info("linked unlinked circle references", "missing", mLinked, "changeLog", cLinked)
			}
		}

		if err := db.UpdateServerMeta(ctx, pool, model.MetaLastIndexed); err != nil {
			slog.Warn("failed to update last indexed meta", "err", err)
			postErrs = append(postErrs, fmt.Errorf("update meta %s: %w", model.MetaLastIndexed, err))
		}

		notifiedCount := notifyCircleReleaseEvents(ctx, cfg, pool, releaseEvents, "collection")

		var relCount, errCount int
		for _, c := range circles {
			relCount += len(c.Releases)
			errCount += len(c.Errors)
		}
		slog.Info("synchronized collections",
			"circles", len(circles),
			"skipped", skippedCount,
			"modifiedAtUpdated", modAtUpdated.Load(),
			"releases", relCount,
			"errors", errCount,
			"insertions", iCount,
			"updates", uCount,
			"deletions", dCount,
			"notifications", notifiedCount,
		)
		return errors.Join(postErrs...)
	})
}
