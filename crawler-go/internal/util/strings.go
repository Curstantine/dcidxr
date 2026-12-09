package util

import (
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/Curstantine/dcidxr/crawler-go/internal/model"
)

func NormalizeString(s *string) *string {
	if s == nil {
		return nil
	}
	trimmed := strings.TrimSpace(*s)
	if trimmed == "" {
		return nil
	}
	return &trimmed
}

func NormalizeStr(s string) *string {
	trimmed := strings.TrimSpace(s)
	if trimmed == "" {
		return nil
	}
	return &trimmed
}

func NormalizeNodeName(name string, fallback string) string {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" {
		return fallback
	}
	return trimmed
}

func NormalizeStatus(status *string) model.CircleStatus {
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

func BuildStatusText(group model.CrawledGroup, mapped model.CircleStatus) string {
	sourceStatus := NormalizeString(group.Status)
	statusMeta := NormalizeString(group.StatusMeta)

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

func BytesToMB(sizeBytes int64) int32 {
	if sizeBytes <= 0 {
		return 0
	}
	mb := int32(math.Ceil(float64(sizeBytes) / (1024 * 1024)))
	if mb < 1 {
		return 1
	}
	return mb
}

func FormatDuration(d time.Duration) string {
	ms := float64(d.Nanoseconds()) / 1e6
	type unit struct {
		name string
		ms   float64
	}
	units := []unit{
		{"hr", 3_600_000},
		{"min", 60_000},
		{"s", 1_000},
		{"ms", 1},
	}
	for _, u := range units {
		if ms >= u.ms {
			val := ms / u.ms
			if val == math.Trunc(val) {
				return fmt.Sprintf("%d %s", int64(val), u.name)
			}
			return fmt.Sprintf("%.1f %s", val, u.name)
		}
	}
	return fmt.Sprintf("%.2f ms", ms)
}

func DedupeByKey[T any](items []T, keyFn func(T) string) []T {
	seen := make(map[string]struct{}, len(items))
	out := make([]T, 0, len(items))
	for _, item := range items {
		k := keyFn(item)
		if _, ok := seen[k]; ok {
			continue
		}
		seen[k] = struct{}{}
		out = append(out, item)
	}
	return out
}

func ChunkSlice[T any](items []T, size int) [][]T {
	if size <= 0 || len(items) == 0 {
		return nil
	}
	chunks := make([][]T, 0, (len(items)+size-1)/size)
	for i := 0; i < len(items); i += size {
		end := i + size
		if end > len(items) {
			end = len(items)
		}
		chunks = append(chunks, items[i:end])
	}
	return chunks
}

func StrPtrEq(a, b *string) bool {
	if a == nil && b == nil {
		return true
	}
	if a == nil || b == nil {
		return false
	}
	return *a == *b
}

func Int32PtrEq(a, b *int32) bool {
	if a == nil && b == nil {
		return true
	}
	if a == nil || b == nil {
		return false
	}
	return *a == *b
}

func StringSlicesEqual(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}
