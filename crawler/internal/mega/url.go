package mega

import (
	"fmt"
	"net/url"
	"strings"
)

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
		return ParsedURL{}, fmt.Errorf("invalid MEGA URL: %w", err)
	}
	host := strings.ToLower(u.Hostname())
	if host != "mega.nz" && host != "mega.co.nz" && host != "www.mega.nz" && host != "www.mega.co.nz" {
		return ParsedURL{}, fmt.Errorf("invalid URL: wrong hostname %q", u.Hostname())
	}
	if u.Fragment == "" {
		return ParsedURL{}, fmt.Errorf("invalid URL: no hash")
	}

	if strings.Contains(u.Path, "/file/") || strings.Contains(u.Path, "/folder/") {
		isDir := strings.Contains(u.Path, "/folder/")
		idx := strings.LastIndex(u.Path, "/")
		if idx < 0 || idx+1 >= len(u.Path) {
			return ParsedURL{}, fmt.Errorf("invalid URL: missing handle")
		}
		handle := u.Path[idx+1:]
		parts := strings.SplitN(u.Fragment, "/file/", 2)
		key := parts[0]
		var loadedFile string
		if len(parts) > 1 {
			loadedFile = parts[1]
		}
		if handle == "" || key == "" {
			return ParsedURL{}, fmt.Errorf("invalid URL: too few arguments")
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
		return ParsedURL{}, fmt.Errorf("invalid URL: too few arguments")
	}
	prefix := split[0]
	if prefix != "" && prefix != "F" {
		return ParsedURL{}, fmt.Errorf("invalid URL: format not recognized")
	}
	isDir := prefix == "F"
	if (!isDir && len(split) >= 4) || (isDir && len(split) >= 5) {
		return ParsedURL{}, fmt.Errorf("invalid URL: too many arguments")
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
