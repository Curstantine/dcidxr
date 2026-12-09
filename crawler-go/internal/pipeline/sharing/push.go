package sharing

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"path/filepath"
	"runtime"
	"sync/atomic"
	"time"

	"github.com/Curstantine/dcidxr/crawler-go/internal/config"
	"github.com/Curstantine/dcidxr/crawler-go/internal/db"
	"github.com/Curstantine/dcidxr/crawler-go/internal/model"
	"github.com/Curstantine/dcidxr/crawler-go/internal/util"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	defaultSyncConcurrency = 8
	pushBatchSize          = 500
	deleteChunkSize        = 1000
)

var metaKeyByChannel = map[model.ShareChannel]model.ServerMetaKey{
	model.ShareMisc:   model.MetaLastMiscIndexed,
	model.ShareOST:    model.MetaLastOSTIndexed,
	model.ShareUpload: model.MetaLastUploadIndexed,
}

type existingSharedRow struct {
	id            int32
	messageID     string
	postedAt      time.Time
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
}

func Push(ctx context.Context, baseDir string, channel model.ShareChannel, inputArg string, existingPool *pgxpool.Pool) error {
	inputPath := config.ResolvePath(baseDir, inputArg, fmt.Sprintf("dist/%s/transformed.json", channel))
	imagesIndexPath := filepath.Join(filepath.Dir(inputPath), "images.json")

	input, err := util.ReadJSONFile[model.SharingTransformOutputPayload](inputPath)
	if err != nil {
		return err
	}
	if input.Releases == nil {
		return errors.New("invalid input JSON: expected top-level 'releases' array")
	}

	var imagesByMessageID map[string][]string
	hasImagesIndex := false
	if idxPayload, ok, err := util.ReadOptionalJSONFile[model.SharingImagesIndexPayload](imagesIndexPath); err != nil {
		return err
	} else if ok {
		hasImagesIndex = true
		imagesByMessageID = idxPayload.ImagesByMessageID
		if imagesByMessageID == nil {
			imagesByMessageID = make(map[string][]string)
		}
	} else {
		log.Printf("No images.json found at %s; preserving existing DB images for updated rows.", imagesIndexPath)
	}

	entries := util.DedupeByKey(input.Releases, func(r model.SharedReleaseEntry) string { return r.MessageID })
	if len(entries) == 0 {
		log.Printf("No %s releases found. Nothing to sync.", channel)
		return nil
	}

	return db.WithPool(ctx, existingPool, func(pool *pgxpool.Pool) error {
		rows, err := pool.Query(ctx, `
			SELECT id, message_id, posted_at, author_name, title, event, artist, album,
			       catalog, format, format_kind::text, genre, download_links, info_links, images, notes
			FROM shared_release
			WHERE channel = $1::share_channel
		`, string(channel))
		if err != nil {
			return err
		}

		var existingRows []existingSharedRow
		existingByMsgID := make(map[string]existingSharedRow)
		for rows.Next() {
			var r existingSharedRow
			var fk string
			if err := rows.Scan(
				&r.id, &r.messageID, &r.postedAt, &r.authorName, &r.title, &r.event, &r.artist, &r.album,
				&r.catalog, &r.format, &fk, &r.genre, &r.downloadLinks, &r.infoLinks, &r.images, &r.notes,
			); err != nil {
				rows.Close()
				return err
			}
			r.formatKind = model.ShareFormatKind(fk)
			existingRows = append(existingRows, r)
			existingByMsgID[r.messageID] = r
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		rows.Close()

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

		type changedEntry struct {
			entry  model.SharedReleaseEntry
			dlJSON []byte
			inJSON []byte
			images []string
		}

		var changedEntries []changedEntry
		for _, entry := range entries {
			dlJSON, err := json.Marshal(entry.DownloadLinks)
			if err != nil {
				return err
			}
			inJSON, err := json.Marshal(entry.InfoLinks)
			if err != nil {
				return err
			}

			var nextImages []string
			if hasImagesIndex {
				nextImages = imagesByMessageID[entry.MessageID]
				if nextImages == nil {
					nextImages = []string{}
				}
			}

			existing, ok := existingByMsgID[entry.MessageID]
			if !ok {
				if nextImages == nil {
					nextImages = []string{}
				}
				changedEntries = append(changedEntries, changedEntry{entry: entry, dlJSON: dlJSON, inJSON: inJSON, images: nextImages})
				continue
			}

			if !hasImagesIndex {
				nextImages = existing.images
				if nextImages == nil {
					nextImages = []string{}
				}
			}

			postedAt, _ := time.Parse(time.RFC3339Nano, entry.PostedAt)
			if !existing.postedAt.Equal(postedAt) ||
				!util.StrPtrEq(existing.authorName, entry.AuthorName) ||
				existing.title != entry.Title ||
				!util.StrPtrEq(existing.event, entry.Event) ||
				!util.StrPtrEq(existing.artist, entry.Artist) ||
				!util.StrPtrEq(existing.album, entry.Album) ||
				!util.StrPtrEq(existing.catalog, entry.Catalog) ||
				!util.StrPtrEq(existing.format, entry.Format) ||
				existing.formatKind != entry.FormatKind ||
				!util.StrPtrEq(existing.genre, entry.Genre) ||
				!util.StrPtrEq(existing.notes, entry.Notes) ||
				string(existing.downloadLinks) != string(dlJSON) ||
				string(existing.infoLinks) != string(inJSON) ||
				!util.StringSlicesEqual(existing.images, nextImages) {
				changedEntries = append(changedEntries, changedEntry{entry: entry, dlJSON: dlJSON, inJSON: inJSON, images: nextImages})
			}
		}

		batches := util.ChunkSlice(changedEntries, pushBatchSize)
		syncConcurrency := config.ParsePositiveIntEnv("DB_SYNC_CONCURRENCY", defaultSyncConcurrency)
		var processed atomic.Int64

		_, err = util.MapConcurrent(ctx, batches, syncConcurrency, 3, nil, func(ctx context.Context, batch []changedEntry, _ int) (struct{}, error) {
			type preparedRow struct {
				item     changedEntry
				postedAt time.Time
				search   db.WeightedSearchFields
			}

			prepared, err := util.MapConcurrent(ctx, batch, max(1, runtime.GOMAXPROCS(0)), 0, nil, func(_ context.Context, item changedEntry, _ int) (preparedRow, error) {
				postedAt, err := time.Parse(time.RFC3339Nano, item.entry.PostedAt)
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
				return preparedRow{item: item, postedAt: postedAt, search: search}, nil
			})
			if err != nil {
				return struct{}{}, err
			}

			imagesUpdateClause := ""
			if hasImagesIndex {
				imagesUpdateClause = "images = EXCLUDED.images,"
			}

			upsertSQL := fmt.Sprintf(`
				INSERT INTO shared_release (
					channel, message_id, posted_at, author_name, title,
					event, artist, album, catalog, format, format_kind, genre,
					download_links, info_links, images, notes, search_vector
				) VALUES (
					$1::share_channel, $2, $3, $4, $5,
					$6, $7, $8, $9, $10, $11::share_format_kind, $12,
					$13::jsonb, $14::jsonb, $15, $16, %s
				)
				ON CONFLICT (channel, message_id) DO UPDATE SET
					posted_at = EXCLUDED.posted_at,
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
					search_vector = EXCLUDED.search_vector
			`, db.SearchVectorSQLExpr("$17", "$18", "$19", "$20", "$21", "$22"), imagesUpdateClause)

			pgBatch := &pgx.Batch{}
			for _, p := range prepared {
				pgBatch.Queue(upsertSQL,
					string(channel),
					p.item.entry.MessageID,
					p.postedAt,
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
					return struct{}{}, err
				}
			}
			if err := br.Close(); err != nil {
				return struct{}{}, err
			}

			n := processed.Add(int64(len(batch)))
			log.Printf("[%d/%d] Synchronized %s releases", n, len(changedEntries), channel)
			return struct{}{}, nil
		})
		if err != nil {
			return err
		}

		if err := db.UpdateServerMeta(ctx, pool, metaKeyByChannel[channel]); err != nil {
			return err
		}

		log.Printf("Synchronized %d %s releases (%d changed, %d stale deleted).",
			len(entries), channel, len(changedEntries), deletedCount)
		return nil
	})
}
