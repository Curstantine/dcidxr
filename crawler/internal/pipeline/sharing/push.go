package sharing

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"path/filepath"
	"slices"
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

const pushBatchSize = 500

var metaKeyByChannel = map[model.ShareChannel]model.ServerMetaKey{
	model.ShareMisc:   model.MetaLastMiscIndexed,
	model.ShareOST:    model.MetaLastOSTIndexed,
	model.ShareUpload: model.MetaLastUploadIndexed,
}

func buildBulkUpsertSharedReleaseSQL(hasImagesIndex bool) string {
	imagesUpdateClause := ""
	if hasImagesIndex {
		imagesUpdateClause = "images = EXCLUDED.images,"
	}
	return fmt.Sprintf(`
		INSERT INTO shared_release (
			channel, source, message_id, created_at, author_name, title,
			event, artist, catalog, format, format_kind, genre,
			download_links, link_status, info_links, images, notes, modified_at, search_vector
		)
		SELECT
			$1::share_channel,
			'discord'::entry_source,
			v.message_id,
			v.created_at,
			v.author_name,
			v.title,
			v.event,
			v.artist,
			v.catalog,
			v.format,
			v.format_kind::share_format_kind,
			v.genre,
			v.download_links::jsonb,
			v.link_status::share_link_status,
			v.info_links::jsonb,
			ARRAY(SELECT jsonb_array_elements_text(v.images::jsonb)),
			v.notes,
			v.modified_at,
			%s
		FROM unnest(
			$2::text[],
			$3::timestamptz[],
			$4::text[],
			$5::text[],
			$6::text[],
			$7::text[],
			$8::text[],
			$9::text[],
			$10::text[],
			$11::text[],
			$12::text[],
			$13::text[],
			$14::text[],
			$15::text[],
			$16::text[],
			$17::timestamptz[],
			$18::text[],
			$19::text[],
			$20::text[],
			$21::text[],
			$22::text[],
			$23::text[],
			$24::text[],
			$25::text[]
		) AS v(
			message_id, created_at, author_name, title,
			event, artist, catalog, format, format_kind, genre,
			download_links, link_status, info_links, images, notes, modified_at,
			a_text, a_romaji, b_text, b_romaji, c_text, c_romaji, d_text, d_romaji
		)
		ON CONFLICT (channel, message_id) DO UPDATE SET
			created_at = EXCLUDED.created_at,
			author_name = EXCLUDED.author_name,
			title = EXCLUDED.title,
			event = EXCLUDED.event,
			artist = EXCLUDED.artist,
			catalog = EXCLUDED.catalog,
			format = EXCLUDED.format,
			format_kind = EXCLUDED.format_kind,
			genre = EXCLUDED.genre,
			download_links = EXCLUDED.download_links,
			link_status = EXCLUDED.link_status,
			info_links = EXCLUDED.info_links,
			%s
			notes = EXCLUDED.notes,
			modified_at = COALESCE(EXCLUDED.modified_at, shared_release.modified_at),
			search_vector = EXCLUDED.search_vector
		WHERE shared_release.source = 'discord'::entry_source
	`, db.SearchVectorSQLExprPrefix4("v"), imagesUpdateClause)
}

var (
	upsertSharedWithImagesSQL    = buildBulkUpsertSharedReleaseSQL(true)
	upsertSharedWithoutImagesSQL = buildBulkUpsertSharedReleaseSQL(false)
)

type existingSharedRow struct {
	id            int32
	source        model.EntrySource
	messageID     *string
	createdAt     time.Time
	authorName    *string
	title         string
	event         *string
	artist        *string
	catalog       *string
	format        *string
	formatKind    model.ShareFormatKind
	genre         *string
	downloadLinks []model.SharedDownloadLinkEntry
	infoLinks     []model.SharedInfoLinkEntry
	images        []string
	notes         *string
	modifiedAt    *time.Time
}

func equalDownloadLinks(a, b []model.SharedDownloadLinkEntry) bool {
	return slices.EqualFunc(a, b, func(x, y model.SharedDownloadLinkEntry) bool {
		return work.PtrEqual(x.Label, y.Label) && x.URL == y.URL && x.Host == y.Host
	})
}

func mergePreservedLinkStatuses(incoming, existing []model.SharedDownloadLinkEntry) []model.SharedDownloadLinkEntry {
	if len(incoming) == 0 {
		return []model.SharedDownloadLinkEntry{}
	}
	byURL := make(map[string]model.SharedDownloadLinkEntry, len(existing))
	for _, ex := range existing {
		if ex.Status != "" {
			byURL[ex.URL] = ex
		}
	}
	merged := make([]model.SharedDownloadLinkEntry, len(incoming))
	for i, link := range incoming {
		merged[i] = link
		if link.Status == "" {
			if prev, ok := byURL[link.URL]; ok {
				merged[i].Status = prev.Status
				merged[i].CheckedAt = prev.CheckedAt
				merged[i].Reason = prev.Reason
			}
		}
	}
	return merged
}

type changedEntry struct {
	entry      model.SharedReleaseEntry
	dlJSON     []byte
	linkStatus model.ShareLinkStatus
	inJSON     []byte
	images     []string
	modifiedAt *time.Time
}

func loadExistingSharedRows(ctx context.Context, pool *pgxpool.Pool, channel model.ShareChannel) ([]existingSharedRow, map[string]existingSharedRow, error) {
	rows, err := pool.Query(ctx, `
		SELECT id, source::text, message_id, created_at, author_name, title, event, artist,
		       catalog, format, format_kind::text, genre, download_links, info_links, images, notes, modified_at
		FROM shared_release
		WHERE channel = $1::share_channel
	`, string(channel))
	if err != nil {
		return nil, nil, err
	}

	existingRows, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (existingSharedRow, error) {
		var r existingSharedRow
		var src, fk string
		err := row.Scan(
			&r.id, &src, &r.messageID, &r.createdAt, &r.authorName, &r.title, &r.event, &r.artist,
			&r.catalog, &r.format, &fk, &r.genre, &r.downloadLinks, &r.infoLinks, &r.images, &r.notes, &r.modifiedAt,
		)
		r.source = model.EntrySource(src)
		r.formatKind = model.ShareFormatKind(fk)
		return r, err
	})
	if err != nil {
		return nil, nil, err
	}

	existingByMsgID := make(map[string]existingSharedRow, len(existingRows))
	for _, r := range existingRows {
		if r.messageID != nil {
			existingByMsgID[*r.messageID] = r
		}
	}
	return existingRows, existingByMsgID, nil
}

func diffSharedEntries(
	entries []model.SharedReleaseEntry,
	existingByMsgID map[string]existingSharedRow,
	hasImagesIndex bool,
	imagesByMessageID map[string][]string,
	forceFull bool,
) ([]changedEntry, []db.TimestampUpdate, int, error) {
	var changed []changedEntry
	var modAtOnly []db.TimestampUpdate
	skipped := 0

	for _, entry := range entries {
		existing, ok := existingByMsgID[entry.MessageID]
		if ok && existing.source != model.SourceDiscord {
			skipped++
			continue
		}
		if ok && db.ShouldSkipByModifiedAt(existing.modifiedAt, entry.ModifiedAt, forceFull) {
			skipped++
			continue
		}

		mergedLinks := entry.DownloadLinks
		if ok {
			mergedLinks = mergePreservedLinkStatuses(entry.DownloadLinks, existing.downloadLinks)
		}
		linkStatus := model.DeriveReleaseLinkStatus(mergedLinks)

		dlJSON, err := json.Marshal(mergedLinks)
		if err != nil {
			return nil, nil, 0, err
		}
		inJSON, err := json.Marshal(entry.InfoLinks)
		if err != nil {
			return nil, nil, 0, err
		}

		var nextImages []string
		if hasImagesIndex {
			nextImages = imagesByMessageID[entry.MessageID]
			if nextImages == nil {
				nextImages = []string{}
			}
		}

		nextModAt := db.ParseTimestamp(entry.ModifiedAt)
		if !ok {
			if nextImages == nil {
				nextImages = []string{}
			}
			changed = append(changed, changedEntry{entry: entry, dlJSON: dlJSON, linkStatus: linkStatus, inJSON: inJSON, images: nextImages, modifiedAt: nextModAt})
			continue
		}

		if !hasImagesIndex {
			nextImages = existing.images
			if nextImages == nil {
				nextImages = []string{}
			}
		}

		createdAt, _ := time.Parse(time.RFC3339Nano, entry.CreatedAt)
		if !existing.createdAt.Equal(createdAt) ||
			!work.PtrEqual(existing.authorName, entry.AuthorName) ||
			existing.title != entry.Title ||
			!work.PtrEqual(existing.event, entry.Event) ||
			!work.PtrEqual(existing.artist, entry.Artist) ||
			!work.PtrEqual(existing.catalog, entry.Catalog) ||
			!work.PtrEqual(existing.format, entry.Format) ||
			existing.formatKind != entry.FormatKind ||
			!work.PtrEqual(existing.genre, entry.Genre) ||
			!work.PtrEqual(existing.notes, entry.Notes) ||
			!equalDownloadLinks(existing.downloadLinks, entry.DownloadLinks) ||
			!slices.Equal(existing.infoLinks, entry.InfoLinks) ||
			!slices.Equal(existing.images, nextImages) {
			changed = append(changed, changedEntry{entry: entry, dlJSON: dlJSON, linkStatus: linkStatus, inJSON: inJSON, images: nextImages, modifiedAt: nextModAt})
		} else if db.NeedsModifiedAtUpdate(existing.modifiedAt, nextModAt) {
			modAtOnly = append(modAtOnly, db.TimestampUpdate{ID: existing.id, Time: *nextModAt})
		}
	}
	return changed, modAtOnly, skipped, nil
}

func syncSharedBatch(ctx context.Context, pool *pgxpool.Pool, channel model.ShareChannel, batch []changedEntry, upsertSQL string, prepConcurrency int) error {
	type preparedRow struct {
		item      changedEntry
		createdAt time.Time
		search    db.WeightedSearchFields
	}

	prepared, err := work.Map(ctx, batch, prepConcurrency, func(_ context.Context, item changedEntry) (preparedRow, error) {
		createdAt, err := time.Parse(time.RFC3339Nano, item.entry.CreatedAt)
		if err != nil {
			return preparedRow{}, err
		}
		var artist []string
		if item.entry.Artist != nil && *item.entry.Artist != "" {
			artist = []string{*item.entry.Artist}
		}
		var event []string
		if item.entry.Event != nil && *item.entry.Event != "" {
			event = []string{*item.entry.Event}
		}
		var extra []string
		for _, p := range []*string{item.entry.Catalog, item.entry.Genre, item.entry.Notes} {
			if p != nil && *p != "" {
				extra = append(extra, *p)
			}
		}
		search, err := db.PrepareWeightedSearchVector4([]string{item.entry.Title}, artist, event, extra)
		if err != nil {
			return preparedRow{}, err
		}
		return preparedRow{item: item, createdAt: createdAt, search: search}, nil
	})
	if err != nil {
		return err
	}

	n := len(prepared)
	messageIDs := make([]string, n)
	createdAts := make([]time.Time, n)
	authorNames := make([]*string, n)
	titles := make([]string, n)
	events := make([]*string, n)
	artists := make([]*string, n)
	catalogs := make([]*string, n)
	formats := make([]*string, n)
	formatKinds := make([]string, n)
	genres := make([]*string, n)
	dlJSONs := make([]string, n)
	linkStatuses := make([]string, n)
	inJSONs := make([]string, n)
	imagesJSONs := make([]string, n)
	notes := make([]*string, n)
	modifiedAts := make([]*time.Time, n)
	searchCols := db.NewWeightedSearchColumns(n)

	for i, p := range prepared {
		imgJSON, err := db.MarshalStringArrayJSON(p.item.images)
		if err != nil {
			return err
		}
		messageIDs[i] = p.item.entry.MessageID
		createdAts[i] = p.createdAt
		authorNames[i] = p.item.entry.AuthorName
		titles[i] = p.item.entry.Title
		events[i] = p.item.entry.Event
		artists[i] = p.item.entry.Artist
		catalogs[i] = p.item.entry.Catalog
		formats[i] = p.item.entry.Format
		formatKinds[i] = string(p.item.entry.FormatKind)
		genres[i] = p.item.entry.Genre
		dlJSONs[i] = string(p.item.dlJSON)
		linkStatuses[i] = string(p.item.linkStatus)
		inJSONs[i] = string(p.item.inJSON)
		imagesJSONs[i] = imgJSON
		notes[i] = p.item.entry.Notes
		modifiedAts[i] = p.item.modifiedAt
		searchCols.Set(i, p.search)
	}

	return db.WithFastTx(ctx, pool, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, upsertSQL,
			string(channel),
			messageIDs,
			createdAts,
			authorNames,
			titles,
			events,
			artists,
			catalogs,
			formats,
			formatKinds,
			genres,
			dlJSONs,
			linkStatuses,
			inJSONs,
			imagesJSONs,
			notes,
			modifiedAts,
			searchCols.AText,
			searchCols.ARomaji,
			searchCols.BText,
			searchCols.BRomaji,
			searchCols.CText,
			searchCols.CRomaji,
			searchCols.DText,
			searchCols.DRomaji,
		)
		return err
	})
}

func Push(ctx context.Context, cfg config.Config, channel model.ShareChannel, inputArg string, existingPool *pgxpool.Pool) error {
	inputPath := cfg.ResolvePath(inputArg, fmt.Sprintf("dist/%s/transformed.json", channel))
	imagesIndexPath := filepath.Join(filepath.Dir(inputPath), "images.json")

	input, err := jsonfile.Read[model.SharingTransformOutputPayload](inputPath)
	if err != nil {
		return err
	}
	if input.Releases == nil {
		return errors.New("sharing: invalid input JSON: expected top-level 'releases' array")
	}

	var imagesByMessageID map[string][]string
	hasImagesIndex := false
	if idxPayload, ok, err := jsonfile.ReadOptional[model.SharingImagesIndexPayload](imagesIndexPath); err != nil {
		return err
	} else if ok {
		hasImagesIndex = true
		imagesByMessageID = idxPayload.ImagesByMessageID
		if imagesByMessageID == nil {
			imagesByMessageID = make(map[string][]string)
		}
	} else {
		slog.Info("no images.json found; preserving existing DB images for updated rows", "path", imagesIndexPath)
	}

	entries := work.DedupeByKey(input.Releases, func(r model.SharedReleaseEntry) string { return r.MessageID })
	if len(entries) == 0 {
		slog.Info("no sharing releases found; nothing to sync", "channel", channel)
		return nil
	}

	return db.WithPool(ctx, existingPool, cfg.DatabaseURL, func(pool *pgxpool.Pool) error {
		existingRows, existingByMsgID, err := loadExistingSharedRows(ctx, pool, channel)
		if err != nil {
			return err
		}

		incomingIDs := make(map[string]struct{}, len(entries))
		for _, e := range entries {
			incomingIDs[e.MessageID] = struct{}{}
		}

		deletedCount, err := db.DeleteStaleDiscord(ctx, pool, "shared_release", "id", existingRows, incomingIDs, func(r existingSharedRow) (int32, model.EntrySource, string) {
			if r.messageID == nil {
				return r.id, r.source, ""
			}
			return r.id, r.source, *r.messageID
		}, db.DefaultChunkSize)
		if err != nil {
			return err
		}

		changedEntries, modAtOnly, skippedCount, err := diffSharedEntries(entries, existingByMsgID, hasImagesIndex, imagesByMessageID, cfg.ForceFull)
		if err != nil {
			return err
		}

		if err := db.BatchUpdateModifiedAt(ctx, pool, "shared_release", "id", modAtOnly, db.DefaultChunkSize); err != nil {
			return err
		}

		upsertSQL := upsertSharedWithoutImagesSQL
		if hasImagesIndex {
			upsertSQL = upsertSharedWithImagesSQL
		}

		batches := slices.Collect(slices.Chunk(changedEntries, pushBatchSize))
		prepConcurrency := work.SubConcurrency(min(db.SyncConcurrency, max(1, len(batches))))
		var processed atomic.Int64

		err = work.ForEach(ctx, batches, db.SyncConcurrency, func(ctx context.Context, batch []changedEntry) error {
			return work.Do(ctx, db.BatchRetryOptions, func(ctx context.Context) error {
				if err := syncSharedBatch(ctx, pool, channel, batch, upsertSQL, prepConcurrency); err != nil {
					return err
				}
				n := processed.Add(int64(len(batch)))
				slog.Info("synchronized sharing releases", "progress", n, "total", len(changedEntries), "channel", channel)
				return nil
			})
		})
		if err != nil {
			return err
		}

		if err := db.UpdateServerMeta(ctx, pool, metaKeyByChannel[channel]); err != nil {
			return err
		}

		slog.Info("synchronized sharing channel complete",
			"channel", channel,
			"releases", len(entries),
			"skipped", skippedCount,
			"modifiedAtUpdated", len(modAtOnly),
			"changed", len(changedEntries),
			"staleDeleted", deletedCount,
		)
		return nil
	})
}
