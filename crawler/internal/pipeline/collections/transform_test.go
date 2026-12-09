package collections

import (
	"context"
	"errors"
	"io"
	"net"
	"slices"
	"testing"

	"github.com/Curstantine/dcidxr/crawler/internal/mega"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
)

func TestCollectGroups(t *testing.T) {
	messages := []model.DiscordMessage{
		{
			ID:      "100",
			Content: "**Circle A**\nStatus: Completed [FLAC] - Last Update: 01/02/2025\nLinks:\nhttps://mega.nz/folder/aaa#111\nMissing: https://discord.com/channels/1/790914061066829824/999\n\n**Circle B**\nStatus: Incomplete\nhttps://mega.nz/folder/bbb#222",
		},
		{
			ID:      "101",
			Content: "**Circle A**\nLinks:\nhttps://mega.nz/folder/aaa#111\nhttps://mega.nz/folder/aaa2#333",
		},
	}

	groups, err := CollectGroups(t.Context(), messages)
	if err != nil {
		t.Fatalf("CollectGroups error: %v", err)
	}
	if len(groups) != 2 {
		t.Fatalf("expected 2 groups, got %d", len(groups))
	}

	a := groups[0]
	if a.Circle != "Circle A" || !slices.Equal(a.Links, []string{"https://mega.nz/folder/aaa#111", "https://mega.nz/folder/aaa2#333"}) {
		t.Errorf("unexpected Circle A: %+v", a)
	}
	if a.Status == nil || *a.Status != "completed" || a.StatusMeta == nil || *a.StatusMeta != "FLAC" {
		t.Errorf("unexpected Circle A status: %v / %v", a.Status, a.StatusMeta)
	}
	if a.MissingMessageID == nil || *a.MissingMessageID != "999" {
		t.Errorf("unexpected Circle A missingMessageId: %v", a.MissingMessageID)
	}
}

func TestPushHelpersAndRetryableMegaErrors(t *testing.T) {
	if got := bytesToMB(0); got != 0 {
		t.Errorf("bytesToMB(0) = %d, want 0", got)
	}
	if got := bytesToMB(1); got != 1 {
		t.Errorf("bytesToMB(1) = %d, want 1", got)
	}
	if got := bytesToMB(1024*1024 + 1); got != 2 {
		t.Errorf("bytesToMB(1MiB+1) = %d, want 2", got)
	}

	if got := normalizeStatus(new("completed")); got != model.StatusComplete {
		t.Errorf("normalizeStatus(completed) = %q", got)
	}
	if got := buildStatusText(model.CrawledGroup{
		GroupBase: model.GroupBase{Status: new("Completed"), StatusMeta: new("FLAC")},
	}, model.StatusComplete); got != "Completed - [FLAC]" {
		t.Errorf("buildStatusText = %q", got)
	}

	if isRetryableMegaLoadError(mega.ErrHashcash) {
		t.Error("ErrHashcash should not be retryable")
	}
	if isRetryableMegaLoadError(context.Canceled) {
		t.Error("context.Canceled should not be retryable")
	}
	if !isRetryableMegaLoadError(&mega.APIError{Code: -3}) {
		t.Error("EAGAIN (-3) should be retryable")
	}
	if isRetryableMegaLoadError(&mega.APIError{Code: -9}) {
		t.Error("ENOENT (-9) should not be retryable")
	}
	if !isRetryableMegaLoadError(&mega.HTTPError{StatusCode: 502}) {
		t.Error("HTTP 502 should be retryable")
	}
	if !isRetryableMegaLoadError(io.EOF) {
		t.Error("io.EOF should be retryable")
	}
	var netErr error = &net.OpError{Op: "read", Err: errors.New("reset")}
	if !isRetryableMegaLoadError(netErr) {
		t.Error("net.Error should be retryable")
	}
}
