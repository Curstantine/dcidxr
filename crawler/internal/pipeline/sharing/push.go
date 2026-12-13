package sharing

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"path/filepath"
	"runtime"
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

const (
	syncConcurrency = 8
	pushBatchSize   = 500
	deleteChunkSize = 1000
)

var metaKeyByChannel = map[model.ShareChannel]model.ServerMetaKey{
	model.ShareMisc:   model.MetaLastMiscIndexed,
	model.ShareOST:    model.MetaLastOSTIndexed,
	model.ShareUpload: model.MetaLastUploadIndexed,
}

func buildUpsertSharedReleaseSQL(hasImagesIndex bool) string {
	imagesUpdateClause := ""
	if hasImagesIndex {
		imagesUpdateClause = "images = EXCLUDED.images,"
	}
	return fmt.Sprintf(`
		INSERT INTO shared_release (
			channel, message_id, created_at, author_name, title,
			event, artist, album, catalog, format, format_kind, genre,
			download_links, info_links, images, notes, modified_at, search_vector
		) VALUES (
			$1::share_channel, $2, $3, $4, $5,
			$6, $7, $8, $9, $10, $11::share_format_kind, $12,
			$13::jsonb, $14::jsonb, $15, $16, $17, %s
		)
		ON CONFLICT (channel, message_id) DO UPDATE SET
			created_at = EXCLUDED.created_at,
			author_name = EXCLUDED.author_name,
			title = EXCLUDED.title,
			event = EXCLUDED.event,
			artist = EXCLUDED.artist,
			album = EXCLUDED.album,
			catalog = EXCLUDED.catalog,
			format = EXCLUDED.format,
			format_kind = EXCLUDED.format_kind,
			genre = EXCLUDED.genre,
			download_links = EXCLUDED.download_links,
			info_links = EXCLUDED.info_links,
			%s
			notes = EXCLUDED.notes,
			modified_at = COALESCE(EXCLUDED.modified_at, shared_release.modified_at),
			search_vector = EXCLUDED.search_vector
	`, db.SearchVectorSQLExpr("$18", "$19", "$20", "$21", "$22", "$23"), imagesUpdateClause)
}

var (
	upsertSharedWithImagesSQL    = buildUpsertSharedReleaseSQL(true)
	upsertSharedWithoutImagesSQL = buildUpsertSharedReleaseSQL(false)
)

type existingSharedRow struct {
	id            int32
	messageID     string
	createdAt     time.Time
	authorName    *string
	title         string
	event         *string
	artist        *string
	album         *string
	catalog       *string
	format        *string
	formatKind    model.ShareFormatKind
	genre         *string
	downloadLinks []byte
	infoLinks     []byte
	images        []string
	notes         *string
	modifiedAt    *time.Time
}

type changedEntry struct {
	entry      model.SharedReleaseEntry
	dlJSON     []byte
	inJSON     []byte
	images     []string
	modifiedAt *time.Time
}

func loadExistingSharedRows(ctx context.Context, pool *pgxpool.Pool, channel model.ShareChannel) ([]existingSharedRow, map[string]existingSharedRow, error) {
	rows, err := pool.Query(ctx, `
		SELECT id, message_id, created_at, author_name, title, event, artist, album,
		       catalog, format, format_kind::text, genre, download_links, info_links, images, notes, modified_at
		FROM shared_release
		WHERE channel = $1::share_channel
	`, string(channel))
	if err != nil {
		return nil, nil, err
	}

	existingRows, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (existingSharedRow, error) {
		var r existingSharedRow
		var fk string
		err := row.Scan(
			&r.id, &r.messageID, &r.createdAt, &r.authorName, &r.title, &r.event, &r.artist, &r.album,
			&r.catalog, &r.format, &fk, &r.genre, &r.downloadLinks, &r.infoLinks, &r.images, &r.notes, &r.modifiedAt,
		)
		r.formatKind = model.ShareFormatKind(fk)
		return r, err
	})
	if err != nil {
		return nil, nil, err
	}

	existingByMsgID := make(map[string]existingSharedRow, len(existingRows))
	for _, r := range existingRows {
		existingByMsgID[r.messageID] = r
	}
	return existingRows, existingByMsgID, nil
}

func diffSharedEntries(
	entries []model.SharedReleaseEntry,
	existingByMsgID map[string]existingSharedRow,
	hasImagesIndex bool,
	imagesByMessageID map[string][]string,
	forceFull bool,
) ([]changedEntry, []db.ModifiedAtUpdate, int, error) {
	var changed []changedEntry
	var modAtOnly []db.ModifiedAtUpdate
	skipped := 0

	for _, entry := range entries {
		existing, ok := existingByMsgID[entry.MessageID]
		if ok && db.ShouldSkipByModifiedAt(existing.modifiedAt, entry.ModifiedAt, forceFull) {
			skipped++
			continue
		}

		dlJSON, err := json.Marshal(entry.DownloadLinks)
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

		nextModAt := db.ParseModifiedAt(entry.ModifiedAt)
		if !ok {
			if nextImages == nil {
				nextImages = []string{}
			}
			changed = append(changed, changedEntry{entry: entry, dlJSON: dlJSON, inJSON: inJSON, images: nextImages, modifiedAt: nextModAt})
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
			!work.PtrEqual(existing.album, entry.Album) ||
			!work.PtrEqual(existing.catalog, entry.Catalog) ||
			!work.PtrEqual(existing.format, entry.Format) ||
			existing.formatKind != entry.FormatKind ||
			!work.PtrEqual(existing.genre, entry.Genre) ||
			!work.PtrEqual(existing.notes, entry.Notes) ||
			!bytes.Equal(existing.downloadLinks, dlJSON) ||
			!bytes.Equal(existing.infoLinks, inJSON) ||
			!slices.Equal(existing.images, nextImages) {
			changed = append(changed, changedEntry{entry: entry, dlJSON: dlJSON, inJSON: inJSON, images: nextImages, modifiedAt: nextModAt})
		} else if db.NeedsModifiedAtUpdate(existing.modifiedAt, nextModAt) {
			modAtOnly = append(modAtOnly, db.ModifiedAtUpdate{ID: existing.id, ModifiedAt: *nextModAt})
		}
	}
	return changed, modAtOnly, skipped, nil
}

func syncSharedBatch(ctx context.Context, pool *pgxpool.Pool, channel model.ShareChannel, batch []changedEntry, upsertSQL string) error {
	type preparedRow struct {
		item      changedEntry
		createdAt time.Time
		search    db.WeightedSearchFields
	}

	prepared, err := work.Map(ctx, batch, max(1, runtime.GOMAXPROCS(0)), func(_ context.Context, item changedEntry) (preparedRow, error) {
		createdAt, err := time.Parse(time.RFC3339Nano, item.entry.CreatedAt)
		if err != nil {
			return preparedRow{}, err
		}
		var meta []string
		for _, p := range []*string{item.entry.Artist, item.entry.Album, item.entry.Event, item.entry.Catalog, item.entry.Genre} {
			if p != nil && *p != "" {
				meta = append(meta, *p)
			}
		}
		var notes []string
		if item.entry.Notes != nil && *item.entry.Notes != "" {
			notes = []string{*item.entry.Notes}
		}
		search, err := db.PrepareWeightedSearchVector([]string{item.entry.Title}, meta, notes)
		if err != nil {
			return preparedRow{}, err
		}
		return preparedRow{item: item, createdAt: createdAt, search: search}, nil
	})
	if err != nil {
		return err
	}

	pgBatch := &pgx.Batch{}
	for _, p := range prepared {
		pgBatch.Queue(upsertSQL,
			string(channel),
			p.item.entry.MessageID,
			p.createdAt,
			p.item.entry.AuthorName,
			p.item.entry.Title,
			p.item.entry.Event,
			p.item.entry.Artist,
			p.item.entry.Album,
			p.item.entry.Catalog,
			p.item.entry.Format,
			string(p.item.entry.FormatKind),
			p.item.entry.Genre,
			string(p.item.dlJSON),
			string(p.item.inJSON),
			p.item.images,
			p.item.entry.Notes,
			p.item.modifiedAt,
			p.search.AText,
			p.search.ARomaji,
			p.search.BText,
			p.search.BRomaji,
			p.search.CText,
			p.search.CRomaji,
		)
	}

	br := pool.SendBatch(ctx, pgBatch)
	for range prepared {
		if _, err := br.Exec(); err != nil {
			_ = br.Close()
			return err
		}
	}
	return br.Close()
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

		staleRows := make([]db.StaleRow, len(existingRows))
		for i, r := range existingRows {
			_, keep := incomingIDs[r.messageID]
			staleRows[i] = db.StaleRow{ID: r.id, MessageID: r.messageID, Keep: keep}
		}
		deletedCount, err := db.DeleteStaleNonManualRows(ctx, pool, "shared_release", "id", staleRows, deleteChunkSize)
		if err != nil {
			return err
		}

		changedEntries, modAtOnly, skippedCount, err := diffSharedEntries(entries, existingByMsgID, hasImagesIndex, imagesByMessageID, cfg.ForceFull)
		if err != nil {
			return err
		}

		if err := db.BatchUpdateModifiedAt(ctx, pool, "shared_release", "id", modAtOnly, deleteChunkSize); err != nil {
			return err
		}

		upsertSQL := upsertSharedWithoutImagesSQL
		if hasImagesIndex {
			upsertSQL = upsertSharedWithImagesSQL
		}

		batches := slices.Collect(slices.Chunk(changedEntries, pushBatchSize))
		var processed atomic.Int64

		err = work.ForEach(ctx, batches, syncConcurrency, func(ctx context.Context, batch []changedEntry) error {
			return work.Do(ctx, work.RetryOptions{
				MaxAttempts: 3,
				BaseDelay:   time.Second,
			}, func(ctx context.Context) error {
				if err := syncSharedBatch(ctx, pool, channel, batch, upsertSQL); err != nil {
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
