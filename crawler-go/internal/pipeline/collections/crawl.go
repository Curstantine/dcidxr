package collections

import (
	"context"
	"errors"
	"fmt"
	"log"
	"path/filepath"
	"sort"
	"strings"
	"sync/atomic"
	"time"

	"github.com/Curstantine/dcidxr/crawler-go/internal/config"
	"github.com/Curstantine/dcidxr/crawler-go/internal/mega"
	"github.com/Curstantine/dcidxr/crawler-go/internal/model"
	"github.com/Curstantine/dcidxr/crawler-go/internal/util"
	"golang.org/x/text/collate"
	"golang.org/x/text/language"
)

const (
	defaultMegaConcurrency = 32
	megaLoadMaxAttempts    = 3
	megaRetryBaseDelay     = 750 * time.Millisecond
	megaRetryMaxDelay      = 5 * time.Second
)

var audioExtensions = map[string]struct{}{
	".aac":  {},
	".aif":  {},
	".aiff": {},
	".alac": {},
	".ape":  {},
	".dsf":  {},
	".flac": {},
	".m4a":  {},
	".mp3":  {},
	".ogg":  {},
	".opus": {},
	".wav":  {},
	".wma":  {},
}

var retryableMegaTokens = []string{
	"fetch failed",
	"network",
	"socket",
	"timeout",
	"timed out",
	"temporary failure",
	"connection reset",
	"invalid or expired user session",
	"eof",
}

func isRetryableMegaLoadError(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	if strings.Contains(msg, "x-hashcash") {
		return false
	}
	for _, tok := range retryableMegaTokens {
		if strings.Contains(msg, tok) {
			return true
		}
	}
	return false
}

func isAudioFileName(name string) bool {
	ext := strings.ToLower(filepath.Ext(name))
	_, ok := audioExtensions[ext]
	return ok
}

func collectLeafFilesInto(node *mega.Node, out *[]model.ReleaseFile) {
	name := util.NormalizeNodeName(node.Name, "Unknown")
	if !node.Directory && isAudioFileName(name) {
		*out = append(*out, model.ReleaseFile{
			Name:      name,
			SizeBytes: max(0, node.Size),
		})
		return
	}
	for _, child := range node.Children {
		collectLeafFilesInto(child, out)
	}
}

func buildRelease(node *mega.Node, rootLink string, isSingleFileRoot bool) model.Release {
	name := util.NormalizeNodeName(node.Name, "Unknown")
	var files []model.ReleaseFile
	if node.Directory {
		files = make([]model.ReleaseFile, 0)
		collectLeafFilesInto(node, &files)
	} else {
		files = []model.ReleaseFile{{Name: name, SizeBytes: max(0, node.Size)}}
	}

	var sizeBytes int64
	for _, f := range files {
		sizeBytes += f.SizeBytes
	}

	normRoot := strings.TrimRight(rootLink, "/")
	link := normRoot
	if !isSingleFileRoot {
		kind := "file"
		if node.Directory {
			kind = "folder"
		}
		link = fmt.Sprintf("%s/%s/%s", normRoot, kind, node.DownloadID[1])
	}

	return model.Release{
		Name:      name,
		Link:      link,
		Directory: node.Directory,
		SizeBytes: sizeBytes,
		Files:     files,
	}
}

func fetchReleasesFromLink(ctx context.Context, client *mega.Client, link string) ([]model.Release, error) {
	attempts := 0
	root, err := util.WithRetry(ctx, util.RetryOptions{
		MaxAttempts: megaLoadMaxAttempts,
		BaseDelay:   megaRetryBaseDelay,
		IsRetryable: isRetryableMegaLoadError,
		OnRetry: func(err error, nextAttempt int, delay time.Duration) {
			capped := min(delay, megaRetryMaxDelay)
			log.Printf("[retry %d/%d] Retrying MEGA load in %s: %s (%v)", nextAttempt, megaLoadMaxAttempts, capped.Round(time.Millisecond), link, err)
		},
	}, func(ctx context.Context) (*mega.Node, error) {
		attempts++
		return client.LoadPublicNode(ctx, link)
	})
	if err != nil {
		plural := "s"
		if attempts == 1 {
			plural = ""
		}
		return nil, fmt.Errorf("failed to load MEGA folder after %d attempt%s (%s): %w", attempts, plural, link, err)
	}

	name := util.NormalizeNodeName(root.Name, "Root")
	if !root.Directory {
		return []model.Release{buildRelease(root, link, true)}, nil
	}
	if len(root.Children) == 0 {
		return []model.Release{{
			Name:      name,
			Link:      link,
			Directory: true,
			SizeBytes: 0,
			Files:     []model.ReleaseFile{},
		}}, nil
	}

	releases := make([]model.Release, 0, len(root.Children))
	for _, child := range root.Children {
		releases = append(releases, buildRelease(child, link, false))
	}
	return releases, nil
}

type linkTask struct {
	groupIndex int
	circle     string
	link       string
}

type linkResult struct {
	groupIndex int
	releases   []model.Release
	errMsg     string
}

func Crawl(ctx context.Context, baseDir, inputArg, outputArg string) error {
	inputPath := config.ResolvePath(baseDir, inputArg, "dist/collections/transformed.json")
	outputPath := config.ResolvePath(baseDir, outputArg, "dist/collections/releases.json")

	input, err := util.ReadJSONFile[model.TransformOutputPayload](inputPath)
	if err != nil {
		return err
	}
	if input.Groups == nil {
		return errors.New("invalid input JSON: expected top-level 'groups' array")
	}

	var tasks []linkTask
	for idx, g := range input.Groups {
		for _, link := range g.Links {
			tasks = append(tasks, linkTask{
				groupIndex: idx,
				circle:     g.Circle,
				link:       link,
			})
		}
	}

	totalLinks := len(tasks)
	concurrency := config.ParsePositiveIntEnv("MEGA_CONCURRENCY", defaultMegaConcurrency)
	client := mega.NewClient()
	var processed atomic.Int64

	results, err := util.MapConcurrent(ctx, tasks, concurrency, 0, nil, func(ctx context.Context, task linkTask, _ int) (linkResult, error) {
		n := processed.Add(1)
		log.Printf("[%d/%d] Crawling %s: %s", n, totalLinks, task.circle, task.link)

		releases, err := fetchReleasesFromLink(ctx, client, task.link)
		if err != nil {
			return linkResult{
				groupIndex: task.groupIndex,
				errMsg:     fmt.Sprintf("%s: %v", task.link, err),
			}, nil
		}
		return linkResult{
			groupIndex: task.groupIndex,
			releases:   releases,
		}, nil
	})
	if err != nil {
		return err
	}

	type accum struct {
		releases []model.Release
		errors   []string
	}
	accums := make([]accum, len(input.Groups))
	for _, res := range results {
		a := &accums[res.groupIndex]
		a.releases = append(a.releases, res.releases...)
		if res.errMsg != "" {
			a.errors = append(a.errors, res.errMsg)
		}
	}

	coll := collate.New(language.English)
	outputGroups := make([]model.CrawledGroup, len(input.Groups))
	totalReleases := 0

	for i, g := range input.Groups {
		a := accums[i]
		deduped := util.DedupeByKey(a.releases, func(r model.Release) string {
			return fmt.Sprintf("%s::%s::%d", r.Name, r.Link, r.SizeBytes)
		})
		sort.Slice(deduped, func(x, y int) bool {
			return coll.CompareString(deduped[x].Name, deduped[y].Name) < 0
		})
		errs := a.errors
		if errs == nil {
			errs = []string{}
		}
		if g.Links == nil {
			g.Links = []string{}
		}
		outputGroups[i] = model.CrawledGroup{
			GroupBase: g,
			Releases:  deduped,
			Errors:    errs,
		}
		totalReleases += len(deduped)
	}

	if err := util.WriteJSONFile(outputPath, model.CrawlOutputPayload{Groups: outputGroups}); err != nil {
		return err
	}
	log.Printf("Wrote %d groups, %d MEGA links, and %d releases to %s", len(outputGroups), totalLinks, totalReleases, outputPath)
	return nil
}
