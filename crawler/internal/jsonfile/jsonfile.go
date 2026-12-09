package jsonfile

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

// Read reads and unmarshals a JSON file into T.
func Read[T any](path string) (T, error) {
	var zero T
	raw, err := os.ReadFile(path)
	if err != nil {
		return zero, err
	}
	var out T
	if err := json.Unmarshal(raw, &out); err != nil {
		return zero, fmt.Errorf("invalid JSON in %s: %w", path, err)
	}
	return out, nil
}

// ReadOptional reads a JSON file if it exists, returning (zero, false, nil) when missing.
func ReadOptional[T any](path string) (T, bool, error) {
	out, err := Read[T](path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			var zero T
			return zero, false, nil
		}
		var zero T
		return zero, false, err
	}
	return out, true, nil
}

// Write writes value as compact JSON atomically via a temporary file + rename.
func Write(path string, value any) error {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(value); err != nil {
		return err
	}
	return WriteBytesAtomic(path, buf.Bytes())
}

// WriteBytesAtomic writes raw bytes atomically via a temporary file + rename.
func WriteBytesAtomic(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}

	tmp, err := os.CreateTemp(dir, ".tmp-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()

	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()

	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, path); err != nil {
		return err
	}
	cleanup = false
	return nil
}
