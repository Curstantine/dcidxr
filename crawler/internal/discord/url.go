package discord

import (
	"net/url"
	"regexp"
	"strings"
)

type ExtractedURL struct {
	URL      string
	Label    *string
	RawMatch string
}

type URLParts struct {
	Hostname string
	Pathname string
}

var (
	urlTokenRe     = regexp.MustCompile(`\[([^\]\n]+)\]\((https?://[^\s<>)]+)\)|<(https?://[^\s<>]+)>|(https?://[^\s<>]+)`)
	httpPrefixRe   = regexp.MustCompile(`(?i)^https?://`)
	wwwPrefixRe    = regexp.MustCompile(`(?i)^www\.`)
	fallbackHostRe = regexp.MustCompile(`(?i)^https?://(?:www\.)?([^/?#\s]+)`)
	fallbackPathRe = regexp.MustCompile(`(?i)^https?://[^/?#\s]+(/[^?#\s]*)?`)
	specialDLHostRe = regexp.MustCompile(`(?i)^(?:disk\.yandex\.[a-z.]+|fileditch\.[a-z.]+)$`)
	vkDocOrShareRe  = regexp.MustCompile(`^/(?:doc|s/)`)
)

var downloadExactHosts = map[string]struct{}{
	"mega.nz":                     {},
	"mega.co.nz":                  {},
	"pixeldrain.com":              {},
	"pixeldra.in":                 {},
	"mediafire.com":               {},
	"drive.google.com":            {},
	"docs.google.com":             {},
	"gofile.io":                   {},
	"we.tl":                       {},
	"wetransfer.com":              {},
	"go.wetransfer.com":           {},
	"1drv.ms":                     {},
	"dropbox.com":                 {},
	"catbox.moe":                  {},
	"files.catbox.moe":            {},
	"litter.catbox.moe":           {},
	"krakenfiles.com":             {},
	"terabox.com":                 {},
	"1024terabox.com":             {},
	"teraboxapp.com":              {},
	"workupload.com":              {},
	"sendspace.com":               {},
	"zippyshare.com":              {},
	"anonfiles.com":               {},
	"bayfiles.com":                {},
	"buzzheavier.com":             {},
	"file.euph-za.top":            {},
	"xgf.nu":                      {},
	"yadi.sk":                     {},
	"pan.baidu.com":               {},
	"1fichier.com":                {},
	"rapidgator.net":              {},
	"katfile.com":                 {},
	"swisstransfer.com":           {},
	"filebin.net":                 {},
	"fromsmash.com":               {},
	"pcloud.link":                 {},
	"u.pcloud.link":               {},
	"icedrive.net":                {},
	"koofr.net":                   {},
	"cloud.mail.ru":               {},
	"this.stuffandotherstuff.xyz": {},
}

var downloadHostSuffixes = []string{
	".sharepoint.com",
	".your-storageshare.de",
	".workers.dev",
}

var infoExactHosts = map[string]struct{}{
	"youtube.com":               {},
	"youtu.be":                  {},
	"music.youtube.com":         {},
	"soundcloud.com":            {},
	"vgmdb.net":                 {},
	"vocadb.net":                {},
	"discogs.com":               {},
	"bandcamp.com":              {},
	"booth.pm":                  {},
	"nicovideo.jp":              {},
	"spotify.com":               {},
	"open.spotify.com":          {},
	"music.apple.com":           {},
	"itunes.apple.com":          {},
	"store.steampowered.com":    {},
	"x.com":                     {},
	"twitter.com":               {},
	"ototoy.jp":                 {},
	"mora.jp":                   {},
	"amazon.co.jp":              {},
	"amazon.com":                {},
	"cdjapan.co.jp":             {},
	"melonbooks.co.jp":          {},
	"dlsite.com":                {},
	"thwiki.cc":                 {},
	"en.touhouwiki.net":         {},
	"web.archive.org":           {},
	"discord.com":               {},
	"discord.gg":                {},
	"linkco.re":                 {},
	"diverse.direct":            {},
	"konamistyle.jp":            {},
	"store.universal-music.co.jp": {},
	"animategames.jp":           {},
}

func trimBareURL(rawURL string) string {
	u := strings.TrimSpace(rawURL)
	for len(u) > 0 {
		last := u[len(u)-1]
		if last == '.' || last == ',' || last == ';' || last == '!' || last == '?' {
			u = u[:len(u)-1]
		} else {
			break
		}
	}
	for strings.HasSuffix(u, ")") {
		if strings.Count(u, ")") > strings.Count(u, "(") {
			u = u[:len(u)-1]
		} else {
			break
		}
	}
	return u
}

func ExtractURLsWithContext(line string) []ExtractedURL {
	matches := urlTokenRe.FindAllStringSubmatch(line, -1)
	if len(matches) == 0 {
		return nil
	}
	results := make([]ExtractedURL, 0, len(matches))
	for _, m := range matches {
		var label *string
		if lbl := strings.TrimSpace(m[1]); lbl != "" {
			label = &lbl
		}
		rawURL := m[2]
		if rawURL == "" {
			rawURL = m[3]
		}
		if rawURL == "" {
			rawURL = m[4]
		}
		if rawURL == "" {
			continue
		}
		u := trimBareURL(rawURL)
		if !httpPrefixRe.MatchString(u) {
			continue
		}
		results = append(results, ExtractedURL{
			URL:      u,
			Label:    label,
			RawMatch: m[0],
		})
	}
	return results
}

func ParseURLParts(rawURL string) URLParts {
	if parsed, err := url.Parse(rawURL); err == nil && parsed.Host != "" {
		host := strings.ToLower(wwwPrefixRe.ReplaceAllString(parsed.Hostname(), ""))
		path := strings.ToLower(parsed.EscapedPath())
		if path == "" {
			path = "/"
		}
		return URLParts{Hostname: host, Pathname: path}
	}
	var host, path string
	if m := fallbackHostRe.FindStringSubmatch(rawURL); len(m) > 1 {
		host = strings.ToLower(m[1])
	}
	if m := fallbackPathRe.FindStringSubmatch(rawURL); len(m) > 1 && m[1] != "" {
		path = strings.ToLower(m[1])
	} else {
		path = "/"
	}
	return URLParts{Hostname: host, Pathname: path}
}

func GetHostname(rawURL string) string {
	return ParseURLParts(rawURL).Hostname
}

func IsDownloadHost(rawURL string, parsed ...URLParts) bool {
	var parts URLParts
	if len(parsed) > 0 {
		parts = parsed[0]
	} else {
		parts = ParseURLParts(rawURL)
	}
	host := parts.Hostname
	if host == "" {
		return false
	}
	if _, ok := downloadExactHosts[host]; ok {
		return true
	}
	for _, suffix := range downloadHostSuffixes {
		if strings.HasSuffix(host, suffix) {
			return true
		}
	}
	if specialDLHostRe.MatchString(host) {
		return true
	}
	if (host == "vk.com" || host == "vk.ru") && vkDocOrShareRe.MatchString(parts.Pathname) {
		return true
	}
	if host == "archive.org" && strings.HasPrefix(parts.Pathname, "/download/") {
		return true
	}
	return false
}

func IsInfoOnlyHost(rawURL string, parsed ...URLParts) bool {
	var parts URLParts
	if len(parsed) > 0 {
		parts = parsed[0]
	} else {
		parts = ParseURLParts(rawURL)
	}
	host := parts.Hostname
	if host == "" {
		return false
	}
	if _, ok := infoExactHosts[host]; ok {
		return true
	}
	if strings.HasSuffix(host, ".bandcamp.com") || strings.HasSuffix(host, ".booth.pm") {
		return true
	}
	return false
}
