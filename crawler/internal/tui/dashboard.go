package tui

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/width"
)

const (
	defaultTermWidth = 100
	barWidth         = 22
	renderInterval   = 100 * time.Millisecond
)

var spinnerFrames = []rune{'⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'}

// ANSI style codes.
const (
	ansiReset   = "\x1b[0m"
	ansiBold    = "\x1b[1m"
	ansiDim     = "\x1b[2m"
	ansiRed     = "\x1b[31m"
	ansiGreen   = "\x1b[32m"
	ansiYellow  = "\x1b[33m"
	ansiCyan    = "\x1b[36m"
	ansiHideCur = "\x1b[?25l"
	ansiShowCur = "\x1b[?25h"
)

type rowStatus int

const (
	statusPending rowStatus = iota
	statusWaiting
	statusRunning
	statusDone
	statusSkipped
	statusFailed
)

type rowState struct {
	id         string
	label      string
	stage      string
	status     rowStatus
	current    int64
	total      int64
	detail     string
	startedAt  time.Time
	finishedAt time.Time
}

type guardedLogFile struct {
	mu     sync.Mutex
	f      *os.File
	closed bool
}

func (g *guardedLogFile) Write(p []byte) (int, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.closed || g.f == nil {
		return len(p), nil
	}
	return g.f.Write(p)
}

func (g *guardedLogFile) Close() error {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.closed || g.f == nil {
		return nil
	}
	g.closed = true
	return g.f.Close()
}

// Dashboard renders a live multi-row terminal progress UI and redirects slog output to a log file.
type Dashboard struct {
	out       *os.File
	color     bool
	command   string
	logPath   string
	logLabel  string
	logFile   *guardedLogFile
	startedAt time.Time
	restore   func()
	prevSlog  *slog.Logger

	mu        sync.Mutex
	rows      []*rowState
	rowByID   map[string]*rowState
	frameIdx  int
	prevLines int
	warnCount int
	errCount  int
	lastAlert string
	closed    bool

	stopCh chan struct{}
	doneCh chan struct{}
}

// Start activates the live progress dashboard when out is an interactive terminal.
// When out is not a TTY (e.g. CI or piped output), it returns nil and a no-op finish func,
// leaving normal slog text output untouched.
func Start(baseDir, command string, out *os.File) (*Dashboard, func(error)) {
	ok, _, restore := enableTTY(out)
	if !ok {
		return nil, func(error) {}
	}

	rawLogFile, logPath, logLabel := openLogFile(baseDir)

	var logFile *guardedLogFile
	var fileWriter io.Writer = io.Discard
	if rawLogFile != nil {
		logFile = &guardedLogFile{f: rawLogFile}
		fileWriter = logFile
	}
	fileHandler := slog.NewTextHandler(fileWriter, &slog.HandlerOptions{Level: slog.LevelInfo})

	d := &Dashboard{
		out:       out,
		color:     os.Getenv("NO_COLOR") == "",
		command:   command,
		logPath:   logPath,
		logLabel:  logLabel,
		logFile:   logFile,
		startedAt: time.Now(),
		restore:   restore,
		prevSlog:  slog.Default(),
		rowByID:   make(map[string]*rowState),
		stopCh:    make(chan struct{}),
		doneCh:    make(chan struct{}),
	}

	slog.SetDefault(slog.New(&interceptHandler{
		dash: d,
		file: fileHandler,
	}))

	_, _ = io.WriteString(d.out, ansiHideCur)
	d.renderLockedWrapper()

	go d.loop()

	var once sync.Once
	finish := func(runErr error) {
		once.Do(func() {
			d.finish(runErr)
		})
	}
	return d, finish
}

func openLogFile(baseDir string) (*os.File, string, string) {
	rel := filepath.Join("dist", "logs", fmt.Sprintf("crawler-%s.log", time.Now().Format("20060102-150405")))
	full := filepath.Join(baseDir, rel)
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		return nil, "", ""
	}
	f, err := os.OpenFile(full, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return nil, "", ""
	}
	return f, full, filepath.ToSlash(rel)
}

// Seed pre-populates rows in display order so the dashboard shows every expected channel up front.
func (d *Dashboard) Seed(rowIDs []string) {
	if d == nil {
		return
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, id := range rowIDs {
		r := d.ensureRowLocked(id)
		if r.status == statusPending {
			r.status = statusWaiting
			r.stage = "waiting"
		}
	}
}

func (d *Dashboard) loop() {
	defer close(d.doneCh)
	ticker := time.NewTicker(renderInterval)
	defer ticker.Stop()

	for {
		select {
		case <-ticker.C:
			d.mu.Lock()
			if d.closed {
				d.mu.Unlock()
				return
			}
			d.frameIdx++
			d.renderLocked(false)
			d.mu.Unlock()
		case <-d.stopCh:
			return
		}
	}
}

func (d *Dashboard) renderLockedWrapper() {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.renderLocked(false)
}

func (d *Dashboard) finish(runErr error) {
	close(d.stopCh)
	<-d.doneCh

	d.mu.Lock()
	d.closed = true
	now := time.Now()
	for _, r := range d.rows {
		if r.status == statusRunning || r.status == statusWaiting {
			r.finishedAt = now
			if runErr != nil {
				r.status = statusFailed
				if r.stage == "waiting" {
					r.stage = "aborted"
				}
			} else if r.status == statusRunning {
				r.status = statusDone
				r.stage = "done"
				if r.total > 0 {
					r.current = r.total
				}
			} else {
				r.status = statusSkipped
				r.stage = "skipped"
			}
		}
	}
	d.renderLocked(true)
	_, _ = io.WriteString(d.out, ansiShowCur)
	logLabel := d.logLabel
	warns := d.warnCount
	errs := d.errCount
	elapsed := formatDuration(now.Sub(d.startedAt))
	d.mu.Unlock()

	if d.prevSlog != nil {
		slog.SetDefault(d.prevSlog)
	}
	if d.logFile != nil {
		_ = d.logFile.Close()
	}
	if d.restore != nil {
		d.restore()
	}

	if runErr == nil {
		var parts []string
		parts = append(parts, d.styled(ansiGreen, "✓")+" done in "+elapsed)
		if warns > 0 {
			parts = append(parts, d.styled(ansiYellow, fmt.Sprintf("%d warnings", warns)))
		}
		if errs > 0 {
			parts = append(parts, d.styled(ansiRed, fmt.Sprintf("%d errors", errs)))
		}
		if logLabel != "" {
			parts = append(parts, d.styled(ansiDim, "log: "+logLabel))
		}
		_, _ = fmt.Fprintln(d.out, "  "+strings.Join(parts, "  ·  "))
	} else if logLabel != "" {
		_, _ = fmt.Fprintln(d.out, "  "+d.styled(ansiDim, "full log: "+logLabel))
	}
}

func (d *Dashboard) ensureRowLocked(id string) *rowState {
	if r, ok := d.rowByID[id]; ok {
		return r
	}
	r := &rowState{
		id:     id,
		label:  id,
		status: statusPending,
	}
	d.rowByID[id] = r
	d.rows = append(d.rows, r)
	return r
}

func (r *rowState) start(stage string, now time.Time) {
	if r.startedAt.IsZero() {
		r.startedAt = now
	}
	r.finishedAt = time.Time{}
	r.status = statusRunning
	r.stage = stage
}

func (r *rowState) finish(status rowStatus, stage string, now time.Time) {
	if r.startedAt.IsZero() {
		r.startedAt = now
	}
	r.finishedAt = now
	r.status = status
	if stage != "" {
		r.stage = stage
	}
}

func (d *Dashboard) ingest(rec slog.Record) {
	var attrs map[string]slog.Value
	loadAttrs := func() {
		if attrs != nil {
			return
		}
		attrs = make(map[string]slog.Value, rec.NumAttrs())
		rec.Attrs(func(a slog.Attr) bool {
			attrs[a.Key] = a.Value.Resolve()
			return true
		})
	}

	getStr := func(key string) string {
		loadAttrs()
		if v, ok := attrs[key]; ok {
			return v.String()
		}
		return ""
	}
	getGroup := func() string {
		if g := getStr("group"); g != "" {
			return g
		}
		return getStr("channel")
	}
	getInt := func(key string) (int64, bool) {
		loadAttrs()
		v, ok := attrs[key]
		if !ok {
			return 0, false
		}
		switch v.Kind() {
		case slog.KindInt64:
			return v.Int64(), true
		case slog.KindUint64:
			return int64(v.Uint64()), true
		case slog.KindFloat64:
			return int64(v.Float64()), true
		case slog.KindString:
			n, err := strconv.ParseInt(v.String(), 10, 64)
			return n, err == nil
		default:
			return 0, false
		}
	}

	d.mu.Lock()
	defer d.mu.Unlock()

	now := rec.Time
	if now.IsZero() {
		now = time.Now()
	}

	if rec.Level >= slog.LevelError {
		d.errCount++
		d.lastAlert = rec.Message
	} else if rec.Level >= slog.LevelWarn {
		d.warnCount++
		d.lastAlert = rec.Message
	}

	msg := rec.Message
	switch msg {
	// Database wakeup
	case "checking database connection (waking up if asleep)":
		r := d.ensureRowLocked("db")
		r.start("connect", now)
		r.detail = "waking up..."
	case "database is awake and ready":
		r := d.ensureRowLocked("db")
		r.finish(statusDone, "done", now)
		r.detail = "awake and ready"
	case "database ping failed, retrying in 1s":
		r := d.ensureRowLocked("db")
		r.start("connect", now)
		attempt, _ := getInt("attempt")
		maxAtt, _ := getInt("maxAttempts")
		r.detail = fmt.Sprintf("retrying (%d/%d)", attempt, maxAtt)

	// Discord fetch
	case "skipping Discord fetch (DISCORD_BOT_TOKEN not configured)":
		if group := getGroup(); group != "" {
			r := d.ensureRowLocked(group)
			r.start("transform", now)
			r.detail = "fetch skipped (no token)"
		}
	case "fetching Discord channel":
		if group := getGroup(); group != "" {
			r := d.ensureRowLocked(group)
			r.start("fetch", now)
			r.current = 0
			r.total = 0
			r.detail = "starting..."
		}
	case "fetched Discord messages":
		if group := getGroup(); group != "" {
			r := d.ensureRowLocked(group)
			r.start("fetch", now)
			if cnt, ok := getInt("count"); ok {
				r.current = cnt
				r.total = 0
				r.detail = formatInt(cnt) + " msgs"
			}
		}
	case "wrote Discord messages":
		if group := getGroup(); group != "" {
			r := d.ensureRowLocked(group)
			r.start("transform", now)
			if cnt, ok := getInt("count"); ok {
				r.current = cnt
				r.total = 0
				r.detail = formatInt(cnt) + " msgs"
			}
		}

	// Transforms
	case "wrote sharing releases":
		if channel := getStr("channel"); channel != "" {
			r := d.ensureRowLocked(channel)
			r.start("transform", now)
			rels, _ := getInt("releases")
			atts, _ := getInt("attachments")
			r.detail = fmt.Sprintf("%s releases · %s imgs", formatInt(rels), formatInt(atts))
		}
	case "wrote collections transform":
		r := d.ensureRowLocked("collections")
		r.start("transform", now)
		circles, _ := getInt("circles")
		links, _ := getInt("megaLinks")
		r.detail = fmt.Sprintf("%s circles · %s links", formatInt(circles), formatInt(links))
	case "wrote missing discographies":
		r := d.ensureRowLocked("missing")
		r.start("transform", now)
		disc, _ := getInt("discographies")
		r.detail = fmt.Sprintf("%s entries", formatInt(disc))
	case "wrote change-log entries":
		r := d.ensureRowLocked("change-log")
		r.start("transform", now)
		entries, _ := getInt("entries")
		r.detail = fmt.Sprintf("%s entries", formatInt(entries))

	// Collections crawl & push
	case "skipping unchanged circles during MEGA crawl":
		r := d.ensureRowLocked("collections")
		r.start("crawl", now)
		toCrawl, _ := getInt("toCrawl")
		skipped, _ := getInt("skipped")
		r.current = 0
		r.total = toCrawl
		r.detail = fmt.Sprintf("%s to crawl (%s skipped)", formatInt(toCrawl), formatInt(skipped))
	case "crawling MEGA link":
		r := d.ensureRowLocked("collections")
		r.start("crawl", now)
		prog, _ := getInt("progress")
		tot, _ := getInt("total")
		r.current = prog
		r.total = tot
		r.detail = fmt.Sprintf("%s/%s %s", formatInt(prog), formatInt(tot), truncatePlain(getStr("circle"), 20))
	case "wrote crawled collections":
		r := d.ensureRowLocked("collections")
		r.start("push", now)
		r.current = 0
		r.total = 0
		rels, _ := getInt("releases")
		r.detail = fmt.Sprintf("%s releases", formatInt(rels))
	case "synchronized collections chunk":
		r := d.ensureRowLocked("collections")
		r.start("push", now)
		prog, _ := getInt("progress")
		tot, _ := getInt("total")
		r.current = prog
		r.total = tot
		r.detail = fmt.Sprintf("%s/%s circles", formatInt(prog), formatInt(tot))
	case "synchronized collections":
		r := d.ensureRowLocked("collections")
		r.finish(statusDone, "done", now)
		circles, _ := getInt("circles")
		if circles > 0 {
			r.detail = fmt.Sprintf("%s circles synced", formatInt(circles))
		}

	// Waiting signals
	case "waiting for collections push":
		if group := getGroup(); group != "" {
			r := d.ensureRowLocked(group)
			if r.startedAt.IsZero() {
				r.startedAt = now
			}
			r.status = statusWaiting
			r.stage = "waiting"
			r.detail = "for collections push"
		}

	// Missing push
	case "no missing discographies found; nothing to push":
		r := d.ensureRowLocked("missing")
		r.finish(statusDone, "done", now)
		r.detail = "nothing to push"
	case "synchronized missing discographies":
		r := d.ensureRowLocked("missing")
		r.start("push", now)
		prog, _ := getInt("progress")
		tot, _ := getInt("total")
		r.current = prog
		r.total = tot
		r.detail = fmt.Sprintf("%s/%s", formatInt(prog), formatInt(tot))
	case "synchronized missing discographies complete":
		r := d.ensureRowLocked("missing")
		r.finish(statusDone, "done", now)
		disc, _ := getInt("discographies")
		r.detail = fmt.Sprintf("%s synced", formatInt(disc))

	// Change-log push
	case "no change-log entries found; nothing to push":
		r := d.ensureRowLocked("change-log")
		r.finish(statusDone, "done", now)
		r.detail = "nothing to push"
	case "synchronized change-log entries":
		r := d.ensureRowLocked("change-log")
		r.start("push", now)
		prog, _ := getInt("progress")
		tot, _ := getInt("total")
		r.current = prog
		r.total = tot
		r.detail = fmt.Sprintf("%s/%s", formatInt(prog), formatInt(tot))
	case "synchronized change-log complete":
		r := d.ensureRowLocked("change-log")
		r.finish(statusDone, "done", now)
		entries, _ := getInt("entries")
		r.detail = fmt.Sprintf("%s synced", formatInt(entries))

	// Sharing images
	case "skipping image download/upload (R2 env vars not configured)":
		if channel := getStr("channel"); channel != "" {
			r := d.ensureRowLocked(channel)
			r.start("push", now)
			r.detail = "images skipped (no R2)"
		}
	case "image download progress":
		if channel := getStr("channel"); channel != "" {
			r := d.ensureRowLocked(channel)
			r.start("download", now)
			prog, _ := getInt("progress")
			tot, _ := getInt("total")
			failed, _ := getInt("failed")
			r.current = prog
			r.total = tot
			if failed > 0 {
				r.detail = fmt.Sprintf("%s/%s (%d fail)", formatInt(prog), formatInt(tot), failed)
			} else {
				r.detail = fmt.Sprintf("%s/%s imgs", formatInt(prog), formatInt(tot))
			}
		}
	case "completed image download":
		if channel := getStr("channel"); channel != "" {
			r := d.ensureRowLocked(channel)
			r.start("upload", now)
			dl, _ := getInt("downloaded")
			sk, _ := getInt("skipped")
			fl, _ := getInt("failed")
			r.current = 0
			r.total = 0
			if fl > 0 {
				r.detail = fmt.Sprintf("%s new · %s skip · %s fail", formatInt(dl), formatInt(sk), formatInt(fl))
			} else {
				r.detail = fmt.Sprintf("%s new · %s skip", formatInt(dl), formatInt(sk))
			}
		}
	case "listed existing R2 objects":
		if channel := getStr("channel"); channel != "" {
			r := d.ensureRowLocked(channel)
			r.start("upload", now)
			cnt, _ := getInt("count")
			r.detail = fmt.Sprintf("%s in R2", formatInt(cnt))
		}
	case "R2 upload progress":
		if channel := getStr("channel"); channel != "" {
			r := d.ensureRowLocked(channel)
			r.start("upload", now)
			prog, _ := getInt("progress")
			tot, _ := getInt("total")
			failed, _ := getInt("failed")
			r.current = prog
			r.total = tot
			if failed > 0 {
				r.detail = fmt.Sprintf("%s/%s (%d fail)", formatInt(prog), formatInt(tot), failed)
			} else {
				r.detail = fmt.Sprintf("%s/%s imgs", formatInt(prog), formatInt(tot))
			}
		}
	case "completed R2 upload":
		if channel := getStr("channel"); channel != "" {
			r := d.ensureRowLocked(channel)
			r.start("push", now)
			up, _ := getInt("uploaded")
			r.current = 0
			r.total = 0
			r.detail = fmt.Sprintf("%s uploaded", formatInt(up))
		}

	// Sharing push
	case "no sharing releases found; nothing to sync":
		if channel := getStr("channel"); channel != "" {
			r := d.ensureRowLocked(channel)
			r.finish(statusDone, "done", now)
			r.detail = "nothing to sync"
		}
	case "synchronized sharing releases":
		if channel := getStr("channel"); channel != "" {
			r := d.ensureRowLocked(channel)
			r.start("push", now)
			prog, _ := getInt("progress")
			tot, _ := getInt("total")
			r.current = prog
			r.total = tot
			r.detail = fmt.Sprintf("%s/%s releases", formatInt(prog), formatInt(tot))
		}
	case "synchronized sharing channel complete":
		if channel := getStr("channel"); channel != "" {
			r := d.ensureRowLocked(channel)
			r.finish(statusDone, "done", now)
			rels, _ := getInt("releases")
			ins, _ := getInt("inserted")
			upd, _ := getInt("updated")
			if ins > 0 || upd > 0 {
				r.detail = fmt.Sprintf("%s total (+%s / ~%s)", formatInt(rels), formatInt(ins), formatInt(upd))
			} else if rels > 0 {
				r.detail = fmt.Sprintf("%s up to date", formatInt(rels))
			} else {
				r.detail = "up to date"
			}
		}

	// Link checking
	case "skipping sharing link check (--skip-link-check)":
		r := d.ensureRowLocked("links")
		r.finish(statusSkipped, "skipped", now)
		r.detail = "--skip-link-check"
	case "starting sharing link check":
		r := d.ensureRowLocked("links")
		r.start("check", now)
		tot, _ := getInt("toCheck")
		r.current = 0
		r.total = tot
		r.detail = fmt.Sprintf("%s URLs due", formatInt(tot))
	case "link check progress":
		r := d.ensureRowLocked("links")
		r.start("check", now)
		prog, _ := getInt("progress")
		tot, _ := getInt("total")
		alive, _ := getInt("alive")
		dead, _ := getInt("dead")
		unk, _ := getInt("unknown")
		r.current = prog
		r.total = tot
		r.detail = fmt.Sprintf("%s/%s · %s ok · %s dead · %s unk", formatInt(prog), formatInt(tot), formatInt(alive), formatInt(dead), formatInt(unk))
	case "completed sharing link check":
		r := d.ensureRowLocked("links")
		r.finish(statusDone, "done", now)
		checked, _ := getInt("checked")
		alive, _ := getInt("alive")
		dead, _ := getInt("dead")
		r.detail = fmt.Sprintf("%s checked · %s ok · %s dead", formatInt(checked), formatInt(alive), formatInt(dead))
	case "no sharing links due for check":
		r := d.ensureRowLocked("links")
		r.finish(statusDone, "done", now)
		r.detail = "no links due"
	}
}

func (d *Dashboard) renderLocked(final bool) {
	width := currentWidth(d.out)
	if width < 40 {
		width = 40
	}
	now := time.Now()
	lines := d.buildFrameLines(width, now, final)

	var buf strings.Builder
	if d.prevLines > 0 {
		fmt.Fprintf(&buf, "\x1b[%dA", d.prevLines)
	}
	for _, line := range lines {
		clamped := truncateANSI(line, width-1)
		buf.WriteString("\r\x1b[K")
		buf.WriteString(clamped)
		buf.WriteByte('\n')
	}
	buf.WriteString("\x1b[J")
	_, _ = io.WriteString(d.out, buf.String())
	d.prevLines = len(lines)
}

func (d *Dashboard) buildFrameLines(width int, now time.Time, final bool) []string {
	sepWidth := min(max(width-4, 24), 108)
	sep := d.styled(ansiDim, "  "+strings.Repeat("─", sepWidth))

	elapsed := formatDuration(now.Sub(d.startedAt))
	headerLeft := d.styled(ansiBold, "dcidxr") + " " + d.styled(ansiCyan, d.command)
	headerRight := d.styled(ansiDim, elapsed)
	gap := max(sepWidth-visibleLen(headerLeft)-visibleLen(headerRight), 2)
	header := "  " + headerLeft + strings.Repeat(" ", gap) + headerRight

	lines := make([]string, 0, len(d.rows)+4)
	lines = append(lines, header, sep)

	for _, r := range d.rows {
		lines = append(lines, d.formatRow(r, now))
	}

	lines = append(lines, sep)
	if !final {
		lines = append(lines, d.formatFooter())
	}
	return lines
}

func (d *Dashboard) formatRow(r *rowState, now time.Time) string {
	var icon string
	var barColor string
	switch r.status {
	case statusRunning:
		icon = d.styled(ansiCyan, string(spinnerFrames[d.frameIdx%len(spinnerFrames)]))
		barColor = ansiCyan
	case statusWaiting, statusPending:
		icon = d.styled(ansiYellow, "·")
		barColor = ansiDim
	case statusDone:
		icon = d.styled(ansiGreen, "✓")
		barColor = ansiGreen
	case statusSkipped:
		icon = d.styled(ansiDim, "–")
		barColor = ansiDim
	case statusFailed:
		icon = d.styled(ansiRed, "✗")
		barColor = ansiRed
	}

	label := fmt.Sprintf("%-11s", r.label)
	if r.status == statusWaiting || r.status == statusPending || r.status == statusSkipped {
		label = d.styled(ansiDim, label)
	}

	bar := d.renderBar(r, barColor)

	var pct string
	switch {
	case r.total > 0 && (r.status == statusRunning || r.status == statusDone || r.status == statusFailed):
		p := min(int((r.current*100)/r.total), 100)
		pct = fmt.Sprintf("%3d%%", p)
	case r.status == statusDone:
		pct = "100%"
	default:
		pct = "    "
	}
	if r.status == statusDone {
		pct = d.styled(ansiGreen, pct)
	} else if r.status == statusRunning {
		pct = d.styled(ansiCyan, pct)
	}

	stage := fmt.Sprintf("%-9s", r.stage)
	if r.status == statusWaiting || r.status == statusPending || r.status == statusSkipped {
		stage = d.styled(ansiDim, stage)
	}

	detail := r.detail
	if r.status == statusWaiting || r.status == statusSkipped {
		detail = d.styled(ansiDim, detail)
	}

	var dur string
	if !r.startedAt.IsZero() {
		end := now
		if !r.finishedAt.IsZero() {
			end = r.finishedAt
		}
		dur = d.styled(ansiDim, formatDuration(end.Sub(r.startedAt)))
	}

	parts := []string{" ", icon, label, bar, pct, stage}
	if detail != "" {
		parts = append(parts, detail)
	}
	if dur != "" {
		parts = append(parts, dur)
	}
	return strings.Join(parts, " ")
}

func (d *Dashboard) renderBar(r *rowState, color string) string {
	switch r.status {
	case statusDone:
		return d.styled(color, strings.Repeat("█", barWidth))
	case statusSkipped:
		return d.styled(ansiDim, strings.Repeat("─", barWidth))
	case statusWaiting, statusPending:
		return d.styled(ansiDim, strings.Repeat("░", barWidth))
	case statusRunning:
		if r.total > 0 {
			filled := min(int((r.current*barWidth)/r.total), barWidth)
			return d.styled(color, strings.Repeat("█", filled)) + d.styled(ansiDim, strings.Repeat("░", barWidth-filled))
		}
		// Animated sliding pulse for indeterminate stages like Discord fetch.
		pos := d.frameIdx % (barWidth + 4)
		var b strings.Builder
		curColor := ""
		switchColor := func(next string) {
			if next == curColor {
				return
			}
			if curColor != "" && d.color {
				b.WriteString(ansiReset)
			}
			curColor = next
			if curColor != "" && d.color {
				b.WriteString(curColor)
			}
		}
		for i := range barWidth {
			dist := i - (pos - 2)
			switch dist {
			case 0, 1:
				switchColor(color)
				b.WriteString("█")
			case -1, 2:
				switchColor(color)
				b.WriteString("▓")
			default:
				switchColor(ansiDim)
				b.WriteString("░")
			}
		}
		switchColor("")
		return b.String()
	case statusFailed:
		if r.total > 0 {
			filled := min(int((r.current*barWidth)/r.total), barWidth)
			return d.styled(ansiRed, strings.Repeat("█", filled)) + d.styled(ansiDim, strings.Repeat("░", barWidth-filled))
		}
		return d.styled(ansiRed, strings.Repeat("▓", barWidth))
	default:
		return d.styled(ansiDim, strings.Repeat("░", barWidth))
	}
}

func (d *Dashboard) formatFooter() string {
	var parts []string
	if d.warnCount > 0 {
		parts = append(parts, d.styled(ansiYellow, fmt.Sprintf("warnings: %d", d.warnCount)))
	}
	if d.errCount > 0 {
		parts = append(parts, d.styled(ansiRed, fmt.Sprintf("errors: %d", d.errCount)))
	}
	if d.lastAlert != "" && (d.warnCount > 0 || d.errCount > 0) {
		parts = append(parts, d.styled(ansiDim, "last: "+truncatePlain(d.lastAlert, 48)))
	}
	if d.logLabel != "" {
		parts = append(parts, d.styled(ansiDim, "log: "+d.logLabel))
	}
	if len(parts) == 0 {
		return ""
	}
	return "  " + strings.Join(parts, "  ·  ")
}

func (d *Dashboard) styled(code, s string) string {
	if !d.color || s == "" {
		return s
	}
	return code + s + ansiReset
}

type interceptHandler struct {
	dash  *Dashboard
	file  slog.Handler
	attrs []slog.Attr
}

func (h *interceptHandler) Enabled(_ context.Context, _ slog.Level) bool {
	return true
}

func (h *interceptHandler) Handle(ctx context.Context, rec slog.Record) error {
	// Combine any pre-bound attrs with record attrs for dashboard ingestion.
	if len(h.attrs) > 0 {
		cloned := slog.NewRecord(rec.Time, rec.Level, rec.Message, rec.PC)
		cloned.AddAttrs(h.attrs...)
		rec.Attrs(func(a slog.Attr) bool {
			cloned.AddAttrs(a)
			return true
		})
		h.dash.ingest(cloned)
	} else {
		h.dash.ingest(rec)
	}

	if h.file != nil && h.file.Enabled(ctx, rec.Level) {
		return h.file.Handle(ctx, rec)
	}
	return nil
}

func (h *interceptHandler) WithAttrs(attrs []slog.Attr) slog.Handler {
	merged := make([]slog.Attr, 0, len(h.attrs)+len(attrs))
	merged = append(merged, h.attrs...)
	merged = append(merged, attrs...)
	var nextFile slog.Handler
	if h.file != nil {
		nextFile = h.file.WithAttrs(attrs)
	}
	return &interceptHandler{
		dash:  h.dash,
		file:  nextFile,
		attrs: merged,
	}
}

func (h *interceptHandler) WithGroup(name string) slog.Handler {
	var nextFile slog.Handler
	if h.file != nil {
		nextFile = h.file.WithGroup(name)
	}
	return &interceptHandler{
		dash:  h.dash,
		file:  nextFile,
		attrs: h.attrs,
	}
}

func formatInt(n int64) string {
	neg := n < 0
	if neg {
		n = -n
	}
	s := strconv.FormatInt(n, 10)
	if len(s) <= 3 {
		if neg {
			return "-" + s
		}
		return s
	}
	var b strings.Builder
	if neg {
		b.WriteByte('-')
	}
	rem := len(s) % 3
	if rem > 0 {
		b.WriteString(s[:rem])
		if len(s) > rem {
			b.WriteByte(',')
		}
	}
	for i := rem; i < len(s); i += 3 {
		if i > rem {
			b.WriteByte(',')
		}
		b.WriteString(s[i : i+3])
	}
	return b.String()
}

func formatDuration(d time.Duration) string {
	if d < 0 {
		d = 0
	}
	d = d.Round(time.Second)
	m := int(d.Minutes())
	s := int(d.Seconds()) % 60
	if m > 0 {
		return fmt.Sprintf("%dm%02ds", m, s)
	}
	return fmt.Sprintf("%ds", s)
}

func truncatePlain(s string, maxRunes int) string {
	if utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	runes := []rune(s)
	if maxRunes <= 1 {
		return string(runes[:maxRunes])
	}
	return string(runes[:maxRunes-1]) + "…"
}

// skipCSISequence returns the length in bytes of the ANSI CSI sequence starting at s[i],
// or 0 if s[i:] does not start with ESC [.
func skipCSISequence(s string, i int) int {
	if s[i] != '\x1b' || i+1 >= len(s) || s[i+1] != '[' {
		return 0
	}
	j := i + 2
	for j < len(s) {
		c := s[j]
		j++
		if (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') {
			return j - i
		}
	}
	return len(s) - i
}

func runeDisplayWidth(r rune) int {
	if unicode.Is(unicode.Mn, r) || unicode.Is(unicode.Me, r) || unicode.Is(unicode.Cf, r) {
		return 0
	}
	switch width.LookupRune(r).Kind() {
	case width.EastAsianWide, width.EastAsianFullwidth:
		return 2
	default:
		return 1
	}
}

func visibleLen(s string) int {
	cols := 0
	for i := 0; i < len(s); {
		if n := skipCSISequence(s, i); n > 0 {
			i += n
			continue
		}
		r, size := utf8.DecodeRuneInString(s[i:])
		cols += runeDisplayWidth(r)
		i += size
	}
	return cols
}

func truncateANSI(s string, maxCols int) string {
	if maxCols <= 0 {
		return ""
	}
	var b strings.Builder
	cols := 0
	truncated := false
	for i := 0; i < len(s); {
		if n := skipCSISequence(s, i); n > 0 {
			b.WriteString(s[i : i+n])
			i += n
			continue
		}
		r, size := utf8.DecodeRuneInString(s[i:])
		w := runeDisplayWidth(r)
		if cols+w > maxCols {
			truncated = true
			break
		}
		b.WriteRune(r)
		cols += w
		i += size
	}
	if truncated {
		b.WriteString(ansiReset)
	}
	return b.String()
}
