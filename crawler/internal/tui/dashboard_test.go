package tui

import (
	"bytes"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func newTestDashboard() *Dashboard {
	return &Dashboard{
		color:     false,
		command:   "all",
		logLabel:  "dist/logs/test.log",
		startedAt: time.Now().Add(-15 * time.Second),
		rowByID:   make(map[string]*rowState),
	}
}

func TestIngestUpdatesRowsAndStages(t *testing.T) {
	d := newTestDashboard()
	d.Seed([]string{"db", "misc", "ost", "upload", "links"})

	log := func(level slog.Level, msg string, args ...any) {
		r := slog.NewRecord(time.Now(), level, msg, 0)
		r.Add(args...)
		d.ingest(r)
	}

	log(slog.LevelInfo, "checking database connection (waking up if asleep)")
	if d.rowByID["db"].status != statusRunning || d.rowByID["db"].stage != "connect" {
		t.Fatalf("unexpected db state: %+v", d.rowByID["db"])
	}
	log(slog.LevelInfo, "database is awake and ready")
	if d.rowByID["db"].status != statusDone {
		t.Fatalf("expected db done, got %+v", d.rowByID["db"])
	}

	log(slog.LevelDebug, "fetched Discord messages", "group", "misc", "count", 300)
	if r := d.rowByID["misc"]; r.status != statusRunning || r.stage != "fetch" || r.current != 300 || r.total != 0 {
		t.Fatalf("unexpected misc fetch state: %+v", r)
	}

	log(slog.LevelInfo, "image download progress", "channel", "ost", "progress", 500, "total", 1000, "failed", 2)
	if r := d.rowByID["ost"]; r.stage != "download" || r.current != 500 || r.total != 1000 || !strings.Contains(r.detail, "2 fail") {
		t.Fatalf("unexpected ost download state: %+v", r)
	}

	log(slog.LevelInfo, "synchronized sharing channel complete", "channel", "ost", "releases", 2006, "inserted", 5, "updated", 3)
	if r := d.rowByID["ost"]; r.status != statusDone || !strings.Contains(r.detail, "2,006") {
		t.Fatalf("unexpected ost done state: %+v", r)
	}

	log(slog.LevelInfo, "link check progress", "progress", 250, "total", 500, "alive", 200, "dead", 10, "unknown", 40)
	if r := d.rowByID["links"]; r.stage != "check" || r.current != 250 || r.total != 500 {
		t.Fatalf("unexpected links state: %+v", r)
	}

	log(slog.LevelWarn, "image download failed", "key", "abc")
	if d.warnCount != 1 || d.lastAlert != "image download failed" {
		t.Fatalf("expected warnCount=1, got %d (%q)", d.warnCount, d.lastAlert)
	}

	lines := d.buildFrameLines(100, time.Now(), false)
	joined := strings.Join(lines, "\n")
	for _, want := range []string{"dcidxr all", "awake and ready", "300 msgs", "2,006", "50%", "warnings: 1", "log: dist/logs/test.log"} {
		if !strings.Contains(joined, want) {
			t.Errorf("frame missing %q:\n%s", want, joined)
		}
	}
}

func TestInterceptHandlerFiltersDebugFromFile(t *testing.T) {
	var fileBuf bytes.Buffer
	d := newTestDashboard()
	h := &interceptHandler{
		dash: d,
		file: slog.NewTextHandler(&fileBuf, &slog.HandlerOptions{Level: slog.LevelInfo}),
	}

	rec := slog.NewRecord(time.Now(), slog.LevelDebug, "fetched Discord messages", 0)
	rec.Add("group", "upload", "count", 200)
	if err := h.Handle(t.Context(), rec); err != nil {
		t.Fatalf("Handle(debug) error = %v", err)
	}
	if fileBuf.Len() != 0 {
		t.Fatalf("expected debug message filtered from file, got %q", fileBuf.String())
	}
	if r := d.rowByID["upload"]; r == nil || r.current != 200 {
		t.Fatalf("expected dashboard to receive debug tick, got %+v", r)
	}

	infoRec := slog.NewRecord(time.Now(), slog.LevelInfo, "database is awake and ready", 0)
	if err := h.Handle(t.Context(), infoRec); err != nil {
		t.Fatalf("Handle(info) error = %v", err)
	}
	if !strings.Contains(fileBuf.String(), "database is awake and ready") {
		t.Fatalf("expected info message in file, got %q", fileBuf.String())
	}
}

func TestFormattingHelpers(t *testing.T) {
	if got := formatInt(0); got != "0" {
		t.Errorf("formatInt(0) = %q", got)
	}
	if got := formatInt(14200); got != "14,200" {
		t.Errorf("formatInt(14200) = %q", got)
	}
	if got := formatInt(-1234567); got != "-1,234,567" {
		t.Errorf("formatInt(-1234567) = %q", got)
	}
	if got := formatDuration(65 * time.Second); got != "1m05s" {
		t.Errorf("formatDuration(65s) = %q", got)
	}
	if got := visibleLen("\x1b[32mhello\x1b[0m"); got != 5 {
		t.Errorf("visibleLen = %d, want 5", got)
	}
	if got := truncateANSI("\x1b[32mabcdef\x1b[0m", 4); !strings.HasSuffix(got, ansiReset) || visibleLen(got) != 4 {
		t.Errorf("truncateANSI = %q (visible=%d)", got, visibleLen(got))
	}
	// CJK wide chars count as 2 columns, combining marks as 0.
	if got := visibleLen("\x1b[36m東方\x1b[0m"); got != 4 {
		t.Errorf("visibleLen(CJK) = %d, want 4", got)
	}
	if got := visibleLen("e\u0301"); got != 1 {
		t.Errorf("visibleLen(combining) = %d, want 1", got)
	}
	if got := truncateANSI("東方Project", 3); visibleLen(got) != 2 || !strings.HasSuffix(got, ansiReset) {
		t.Errorf("truncateANSI(CJK odd) = %q (visible=%d), want 2 cols with reset", got, visibleLen(got))
	}
}

func TestRenderBarBatchesANSI(t *testing.T) {
	d := newTestDashboard()
	d.color = true
	bar := d.renderBar(&rowState{status: statusRunning, total: 0}, ansiCyan)
	resets := strings.Count(bar, ansiReset)
	if resets > 4 {
		t.Errorf("renderBar emitted %d ANSI resets, expected batched runs (<= 4): %q", resets, bar)
	}
	if visibleLen(bar) != barWidth {
		t.Errorf("renderBar visibleLen = %d, want %d", visibleLen(bar), barWidth)
	}
}

func TestGuardedLogFileCloseRace(t *testing.T) {
	f, err := os.Create(filepath.Join(t.TempDir(), "test.log"))
	if err != nil {
		t.Fatal(err)
	}
	gl := &guardedLogFile{f: f}
	var wg sync.WaitGroup
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for range 20 {
				_, _ = gl.Write([]byte("line\n"))
			}
		}()
	}
	if err := gl.Close(); err != nil {
		t.Errorf("Close error: %v", err)
	}
	wg.Wait()
	if err := gl.Close(); err != nil {
		t.Errorf("second Close error: %v", err)
	}
}
