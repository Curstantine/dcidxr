package mega

import (
	"errors"
	"fmt"
	"net/url"
	"strings"
)

// ErrInvalidURL indicates a malformed or non-MEGA public URL.
var ErrInvalidURL = errors.New("mega: invalid URL")

type ParsedURL struct {
	DownloadID string
	Key        string
	Directory  bool
	LoadedFile string
}

// ParseURL parses modern (/folder/..., /file/...) and legacy (#F!..., #!...) MEGA public URLs.
func ParseURL(rawURL string) (ParsedURL, error) {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return ParsedURL{}, fmt.Errorf("%w: %w", ErrInvalidURL, err)
	}
	host := strings.TrimPrefix(strings.ToLower(u.Hostname()), "www.")
	switch host {
	case "mega.nz", "mega.co.nz":
	default:
		return ParsedURL{}, fmt.Errorf("%w: hostname %q", ErrInvalidURL, u.Hostname())
	}
	if u.Fragment == "" {
		return ParsedURL{}, fmt.Errorf("%w: no hash", ErrInvalidURL)
	}

	if strings.Contains(u.Path, "/file/") || strings.Contains(u.Path, "/folder/") {
		isDir := strings.Contains(u.Path, "/folder/")
		idx := strings.LastIndex(u.Path, "/")
		if idx < 0 || idx+1 >= len(u.Path) {
			return ParsedURL{}, fmt.Errorf("%w: missing handle", ErrInvalidURL)
		}
		handle := u.Path[idx+1:]
		key, loadedFile, _ := strings.Cut(u.Fragment, "/file/")
		if handle == "" || key == "" {
			return ParsedURL{}, fmt.Errorf("%w: too few arguments", ErrInvalidURL)
		}
		return ParsedURL{
			DownloadID: handle,
			Key:        key,
			Directory:  isDir,
			LoadedFile: loadedFile,
		}, nil
	}

	// Legacy format: #!<id>!<key> or #F!<id>!<key>[!<loadedFile>]
	split := strings.Split(u.Fragment, "!")
	if len(split) < 3 {
		return ParsedURL{}, fmt.Errorf("%w: too few arguments", ErrInvalidURL)
	}
	prefix := split[0]
	if prefix != "" && prefix != "F" {
		return ParsedURL{}, fmt.Errorf("%w: format not recognized", ErrInvalidURL)
	}
	isDir := prefix == "F"
	if (!isDir && len(split) >= 4) || (isDir && len(split) >= 5) {
		return ParsedURL{}, fmt.Errorf("%w: too many arguments", ErrInvalidURL)
	}
	if split[1] == "" || split[2] == "" {
		return ParsedURL{}, fmt.Errorf("%w: too few arguments", ErrInvalidURL)
	}
	var loadedFile string
	if isDir && len(split) == 4 {
		loadedFile = split[3]
	}
	return ParsedURL{
		DownloadID: split[1],
		Key:        split[2],
		Directory:  isDir,
		LoadedFile: loadedFile,
	}, nil
}
