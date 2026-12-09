package collections

import (
	"context"
	"errors"
	"fmt"
	"log"
	"runtime"
	"sort"
	"sync/atomic"

	"github.com/Curstantine/dcidxr/crawler-go/internal/config"
	"github.com/Curstantine/dcidxr/crawler-go/internal/db"
	"github.com/Curstantine/dcidxr/crawler-go/internal/model"
	"github.com/Curstantine/dcidxr/crawler-go/internal/util"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	defaultSyncConcurrency = 8
	chunkSize              = 1000
	circleTxChunkSize      = 10
)

type existingCircleRow struct {
	id         int32
	name       string
	megaLinks  []string
	status     model.CircleStatus
	statusText string
	messageID  *string
}

type existingReleaseRow struct {
	id       int32
	name     string
	sizeMB   int32
	megaLink string
	circleID int32
}

type releaseInsertItem struct {
	name   string
	link   string
	sizeMB int32
	files  []model.ReleaseFile
}

type releaseUpdateItem struct {
	id     int32
	name   string
	sizeMB int32
}

type trackInsertItem struct {
	name      string
	circleID  int32
	releaseID int32
}

type preparedCirclePlan struct {
	circleID            int32
	circleName          string
	toDeleteIDs         []int32
	releasesToInsert    []releaseInsertItem
	releasesToUpdate    []releaseUpdateItem
	releaseIDsClearTrk  []int32
	tracksForUpdatedRel []trackInsertItem
	nextLinks           []string
	nextStatus          model.CircleStatus
	nextStatusText      string
	nextMessageID       *string
	metaChanged         bool
	search              db.WeightedSearchFields
}

func normalizeCircle(c model.CrawledGroup) (model.CrawledGroup, error) {
	namePtr := util.NormalizeStr(c.Circle)
	if namePtr == nil {
		return model.CrawledGroup{}, errors.New("invalid group: expected non-empty 'circle' name")
	}

	var links []string
	for _, raw := range c.Links {
		if norm := util.NormalizeStr(raw); norm != nil {
			links = append(links, *norm)
		}
	}
	links = util.DedupeByKey(links, func(s string) string { return s })
	releases := util.DedupeByKey(c.Releases, func(r model.Release) string { return r.Link })

	errs := c.Errors
	if errs == nil {
		errs = []string{}
	}

	return model.CrawledGroup{
		GroupBase: model.GroupBase{
			Circle:           *namePtr,
			Links:            links,
			MessageID:        util.NormalizeString(c.MessageID),
			MissingMessageID: util.NormalizeString(c.MissingMessageID),
			Status:           util.NormalizeString(c.Status),
			StatusMeta:       util.NormalizeString(c.StatusMeta),
		},
		Releases: releases,
		Errors:   errs,
	}, nil
}

func sameSortedStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	sa := append([]string(nil), a...)
	sb := append([]string(nil), b...)
	sort.Strings(sa)
	sort.Strings(sb)
	return util.StringSlicesEqual(sa, sb)
}

func Push(ctx context.Context, baseDir, inputArg string, existingPool *pgxpool.Pool) error {
	inputPath := config.ResolvePath(baseDir, inputArg, "dist/collections/releases.json")
	input, err := util.ReadJSONFile[model.CrawlOutputPayload](inputPath)
	if err != nil {
		return err
	}
	if input.Groups == nil {
		return errors.New("invalid input JSON: expected top-level 'groups' array")
	}

	circles := make([]model.CrawledGroup, 0, len(input.Groups))
	for _, g := range input.Groups {
		norm, err := normalizeCircle(g)
		if err != nil {
			return err
		}
		circles = append(circles, norm)
	}
	if len(circles) == 0 {
		log.Println("No groups found. Nothing to push.")
		return nil
	}

	return db.WithPool(ctx, existingPool, func(pool *pgxpool.Pool) error {
		existingByName := make(map[string]existingCircleRow, len(circles))

		names := make([]string, len(circles))
		for i, c := range circles {
			names[i] = c.Circle
		}

		for _, chunk := range util.ChunkSlice(names, chunkSize) {
			log.Printf("Collecting data for %d circles", len(chunk))
			rows, err := pool.Query(ctx, `
				SELECT id, name, mega_links, status::text, status_text, message_id
				FROM collection_circle
				WHERE name = ANY($1::text[])
			`, chunk)
			if err != nil {
				return err
			}
			for rows.Next() {
				var r existingCircleRow
				var st string
				if err := rows.Scan(&r.id, &r.name, &r.megaLinks, &st, &r.statusText, &r.messageID); err != nil {
					rows.Close()
					return err
				}
				r.status = model.CircleStatus(st)
				existingByName[r.name] = r
			}
			if err := rows.Err(); err != nil {
				rows.Close()
				return err
			}
			rows.Close()
		}

		var missing []model.CrawledGroup
		for _, c := range circles {
			if _, ok := existingByName[c.Circle]; !ok {
				missing = append(missing, c)
			}
		}
		log.Printf("Inserting %d missing circles...", len(missing))

		for _, chunk := range util.ChunkSlice(missing, chunkSize) {
			cNames := make([]string, len(chunk))
			cLinks := make([][]string, len(chunk))
			cStatuses := make([]string, len(chunk))
			cStatusTexts := make([]string, len(chunk))
			cMsgIDs := make([]*string, len(chunk))

			for i, g := range chunk {
				st := util.NormalizeStatus(g.Status)
				cNames[i] = g.Circle
				cLinks[i] = g.Links
				cStatuses[i] = string(st)
				cStatusTexts[i] = util.BuildStatusText(g, st)
				cMsgIDs[i] = g.MessageID
			}

			// Note: unnest does not support 2D text[] directly in PG; insert missing circles via pgx.Batch.
			batch := &pgx.Batch{}
			for i := range chunk {
				batch.Queue(`
					INSERT INTO collection_circle (name, mega_links, status, status_text, message_id)
					VALUES ($1, $2, $3::circle_status, $4, $5)
					RETURNING id, name, mega_links, status::text, status_text, message_id
				`, cNames[i], cLinks[i], cStatuses[i], cStatusTexts[i], cMsgIDs[i])
			}
			br := pool.SendBatch(ctx, batch)
			for range chunk {
				var r existingCircleRow
				var st string
				if err := br.QueryRow().Scan(&r.id, &r.name, &r.megaLinks, &st, &r.statusText, &r.messageID); err != nil {
					_ = br.Close()
					return err
				}
				r.status = model.CircleStatus(st)
				existingByName[r.name] = r
			}
			if err := br.Close(); err != nil {
				return err
			}
		}

		circleChunks := util.ChunkSlice(circles, circleTxChunkSize)
		syncConcurrency := config.ParsePositiveIntEnv("DB_SYNC_CONCURRENCY", defaultSyncConcurrency)
		var processed atomic.Int64

		type chunkStat struct {
			inserted int
			updated  int
			deleted  int
		}

		stats, err := util.MapConcurrent(ctx, circleChunks, syncConcurrency, 3, nil, func(ctx context.Context, chunk []model.CrawledGroup, _ int) (chunkStat, error) {
			chunkCircleIDs := make([]int32, len(chunk))
			for i, g := range chunk {
				row, ok := existingByName[g.Circle]
				if !ok {
					return chunkStat{}, fmt.Errorf("couldn't find id for %s", g.Circle)
				}
				chunkCircleIDs[i] = row.id
			}

			relRows, err := pool.Query(ctx, `
				SELECT id, name, size_mb, mega_link, circle_id
				FROM collection_release
				WHERE circle_id = ANY($1::int4[])
			`, chunkCircleIDs)
			if err != nil {
				return chunkStat{}, err
			}
			releasesByCircle := make(map[int32][]existingReleaseRow)
			var existingReleaseIDs []int32
			for relRows.Next() {
				var r existingReleaseRow
				if err := relRows.Scan(&r.id, &r.name, &r.sizeMB, &r.megaLink, &r.circleID); err != nil {
					relRows.Close()
					return chunkStat{}, err
				}
				releasesByCircle[r.circleID] = append(releasesByCircle[r.circleID], r)
				existingReleaseIDs = append(existingReleaseIDs, r.id)
			}
			if err := relRows.Err(); err != nil {
				relRows.Close()
				return chunkStat{}, err
			}
			relRows.Close()

			tracksByRelease := make(map[int32][]string)
			for _, idChunk := range util.ChunkSlice(existingReleaseIDs, chunkSize) {
				tRows, err := pool.Query(ctx, `
					SELECT release_id, name
					FROM collection_track
					WHERE release_id = ANY($1::int4[])
				`, idChunk)
				if err != nil {
					return chunkStat{}, err
				}
				for tRows.Next() {
					var relID int32
					var tName string
					if err := tRows.Scan(&relID, &tName); err != nil {
						tRows.Close()
						return chunkStat{}, err
					}
					tracksByRelease[relID] = append(tracksByRelease[relID], tName)
				}
				if err := tRows.Err(); err != nil {
					tRows.Close()
					return chunkStat{}, err
				}
				tRows.Close()
			}

			// Compute diffs and prepare romaji search vectors in parallel across CPU workers.
			maybePlans, err := util.MapConcurrent(ctx, chunk, max(1, runtime.GOMAXPROCS(0)), 0, nil, func(_ context.Context, group model.CrawledGroup, _ int) (*preparedCirclePlan, error) {
				currentCircle := existingByName[group.Circle]
				id := currentCircle.id
				existing := releasesByCircle[id]

				existingByLink := make(map[string]existingReleaseRow, len(existing))
				for _, r := range existing {
					existingByLink[r.megaLink] = r
				}
				incoming := make(map[string]struct{}, len(group.Releases))
				for _, r := range group.Releases {
					incoming[r.Link] = struct{}{}
				}

				var toDeleteIDs []int32
				for _, r := range existing {
					if _, ok := incoming[r.megaLink]; !ok {
						toDeleteIDs = append(toDeleteIDs, r.id)
					}
				}

				var releasesToInsert []releaseInsertItem
				var releasesToUpdate []releaseUpdateItem
				var releaseIDsClearTrk []int32
				var tracksForUpdatedRel []trackInsertItem

				for _, item := range group.Releases {
					sizeMB := util.BytesToMB(item.SizeBytes)
					current, ok := existingByLink[item.Link]
					if !ok {
						releasesToInsert = append(releasesToInsert, releaseInsertItem{
							name:   item.Name,
							link:   item.Link,
							sizeMB: sizeMB,
							files:  item.Files,
						})
						continue
					}

					relMetaChanged := current.name != item.Name || current.sizeMB != sizeMB
					prevTracks := tracksByRelease[current.id]
					nextTrackNames := make([]string, len(item.Files))
					for i, f := range item.Files {
						nextTrackNames[i] = f.Name
					}
					tracksChanged := !sameSortedStrings(prevTracks, nextTrackNames)

					if relMetaChanged {
						releasesToUpdate = append(releasesToUpdate, releaseUpdateItem{
							id:     current.id,
							name:   item.Name,
							sizeMB: sizeMB,
						})
					}
					if relMetaChanged || tracksChanged {
						releaseIDsClearTrk = append(releaseIDsClearTrk, current.id)
						for _, f := range item.Files {
							tracksForUpdatedRel = append(tracksForUpdatedRel, trackInsertItem{
								name:      f.Name,
								circleID:  id,
								releaseID: current.id,
							})
						}
					}
				}

				nextStatus := util.NormalizeStatus(group.Status)
				nextStatusText := util.BuildStatusText(group, nextStatus)
				metaChanged := currentCircle.status != nextStatus ||
					currentCircle.statusText != nextStatusText ||
					!util.StrPtrEq(currentCircle.messageID, group.MessageID) ||
					!util.StringSlicesEqual(currentCircle.megaLinks, group.Links)

				hasRelChanges := len(toDeleteIDs) > 0 || len(releasesToInsert) > 0 || len(releasesToUpdate) > 0 || len(releaseIDsClearTrk) > 0
				if !metaChanged && !hasRelChanges {
					processed.Add(1)
					return nil, nil
				}

				releaseNames := make([]string, len(group.Releases))
				var trackNames []string
				for i, r := range group.Releases {
					releaseNames[i] = r.Name
					for _, f := range r.Files {
						trackNames = append(trackNames, f.Name)
					}
				}
				search, err := db.PrepareWeightedSearchVector([]string{group.Circle}, releaseNames, trackNames)
				if err != nil {
					return nil, err
				}

				return &preparedCirclePlan{
					circleID:            id,
					circleName:          group.Circle,
					toDeleteIDs:         toDeleteIDs,
					releasesToInsert:    releasesToInsert,
					releasesToUpdate:    releasesToUpdate,
					releaseIDsClearTrk:  releaseIDsClearTrk,
					tracksForUpdatedRel: tracksForUpdatedRel,
					nextLinks:           group.Links,
					nextStatus:          nextStatus,
					nextStatusText:      nextStatusText,
					nextMessageID:       group.MessageID,
					metaChanged:         metaChanged,
					search:              search,
				}, nil
			})
			if err != nil {
				return chunkStat{}, err
			}

			var plans []*preparedCirclePlan
			for _, p := range maybePlans {
				if p != nil {
					plans = append(plans, p)
				}
			}
			if len(plans) == 0 {
				return chunkStat{}, nil
			}

			var stat chunkStat
			err = pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
				for _, plan := range plans {
					if len(plan.toDeleteIDs) > 0 {
						stat.deleted += len(plan.toDeleteIDs)
						if err := db.DeleteByIDsInChunks(ctx, tx, "collection_release", "id", plan.toDeleteIDs, chunkSize); err != nil {
							return err
						}
					}

					if len(plan.releasesToUpdate) > 0 {
						stat.updated += len(plan.releasesToUpdate)
						uIDs := make([]int32, len(plan.releasesToUpdate))
						uNames := make([]string, len(plan.releasesToUpdate))
						uSizes := make([]int32, len(plan.releasesToUpdate))
						for i, u := range plan.releasesToUpdate {
							uIDs[i] = u.id
							uNames[i] = u.name
							uSizes[i] = u.sizeMB
						}
						if _, err := tx.Exec(ctx, `
							UPDATE collection_release AS r
							SET name = v.name, size_mb = v.size_mb
							FROM unnest($1::int4[], $2::text[], $3::int4[]) AS v(id, name, size_mb)
							WHERE r.id = v.id
						`, uIDs, uNames, uSizes); err != nil {
							return err
						}
					}

					if len(plan.releaseIDsClearTrk) > 0 {
						if err := db.DeleteByIDsInChunks(ctx, tx, "collection_track", "release_id", plan.releaseIDsClearTrk, chunkSize); err != nil {
							return err
						}
					}

					tracksToInsert := make([]trackInsertItem, 0, len(plan.tracksForUpdatedRel))
					tracksToInsert = append(tracksToInsert, plan.tracksForUpdatedRel...)
					stat.inserted += len(plan.tracksForUpdatedRel)

					if len(plan.releasesToInsert) > 0 {
						for _, rChunk := range util.ChunkSlice(plan.releasesToInsert, chunkSize) {
							cIDs := make([]int32, len(rChunk))
							rNames := make([]string, len(rChunk))
							rLinks := make([]string, len(rChunk))
							rSizes := make([]int32, len(rChunk))
							for i, r := range rChunk {
								cIDs[i] = plan.circleID
								rNames[i] = r.name
								rLinks[i] = r.link
								rSizes[i] = r.sizeMB
							}
							rows, err := tx.Query(ctx, `
								INSERT INTO collection_release (circle_id, name, mega_link, size_mb)
								SELECT * FROM unnest($1::int4[], $2::text[], $3::text[], $4::int4[])
								RETURNING id, mega_link
							`, cIDs, rNames, rLinks, rSizes)
							if err != nil {
								return err
							}
							idMap := make(map[string]int32, len(rChunk))
							for rows.Next() {
								var rID int32
								var link string
								if err := rows.Scan(&rID, &link); err != nil {
									rows.Close()
									return err
								}
								idMap[link] = rID
								stat.inserted++
							}
							if err := rows.Err(); err != nil {
								rows.Close()
								return err
							}
							rows.Close()

							for _, r := range rChunk {
								if rID, ok := idMap[r.link]; ok && len(r.files) > 0 {
									stat.inserted += len(r.files)
									for _, f := range r.files {
										tracksToInsert = append(tracksToInsert, trackInsertItem{
											name:      f.Name,
											circleID:  plan.circleID,
											releaseID: rID,
										})
									}
								}
							}
						}
					}

					if len(tracksToInsert) > 0 {
						_, err := tx.CopyFrom(
							ctx,
							pgx.Identifier{"collection_track"},
							[]string{"name", "circle_id", "release_id"},
							pgx.CopyFromSlice(len(tracksToInsert), func(i int) ([]any, error) {
								t := tracksToInsert[i]
								return []any{t.name, t.circleID, t.releaseID}, nil
							}),
						)
						if err != nil {
							return err
						}
					}

					if plan.metaChanged {
						stat.updated++
					}

					updateSQL := fmt.Sprintf(`
						UPDATE collection_circle
						SET mega_links = $1,
							status = $2::circle_status,
							status_text = $3,
							message_id = $4,
							search_vector = %s
						WHERE id = $5
					`, db.SearchVectorSQLExpr("$6", "$7", "$8", "$9", "$10", "$11"))

					if _, err := tx.Exec(ctx, updateSQL,
						plan.nextLinks,
						string(plan.nextStatus),
						plan.nextStatusText,
						plan.nextMessageID,
						plan.circleID,
						plan.search.AText,
						plan.search.ARomaji,
						plan.search.BText,
						plan.search.BRomaji,
						plan.search.CText,
						plan.search.CRomaji,
					); err != nil {
						return err
					}

					n := processed.Add(1)
					log.Printf("[%d/%d] Synchronized %s", n, len(circles), plan.circleName)
				}
				return nil
			})
			return stat, err
		})
		if err != nil {
			return err
		}

		var iCount, uCount, dCount int
		for _, s := range stats {
			iCount += s.inserted
			uCount += s.updated
			dCount += s.deleted
		}

		if err := db.UpdateServerMeta(ctx, pool, model.MetaLastIndexed); err != nil {
			return err
		}

		var relCount, errCount int
		for _, c := range circles {
			relCount += len(c.Releases)
			errCount += len(c.Errors)
		}
		log.Printf("Synchronized %d circles, %d releases, and found %d errors.\n  - insertions: %d\n  - updates: %d\n  - deletions: %d",
			len(circles), relCount, errCount, iCount, uCount, dCount)
		return nil
	})
}
