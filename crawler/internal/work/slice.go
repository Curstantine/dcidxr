package work

import (
	"iter"
	"strings"
)

// DedupeByKey preserves the first occurrence of each distinct key in items.
func DedupeByKey[T any, K comparable](items []T, keyFn func(T) K) []T {
	seen := make(map[K]struct{}, len(items))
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

// PtrEqual compares two optional comparable pointers for value equality.
func PtrEqual[T comparable](a, b *T) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

// Lines yields each line of s split on "\n" with any trailing "\r" removed,
// matching regexp `\r?\n` splitting without allocating a slice.
func Lines(s string) iter.Seq[string] {
	return func(yield func(string) bool) {
		for line := range strings.SplitSeq(s, "\n") {
			if !yield(strings.TrimSuffix(line, "\r")) {
				return
			}
		}
	}
}
