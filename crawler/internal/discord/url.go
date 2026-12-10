package discord

import (
	"cmp"
	"net/url"
	"regexp"
	"slices"
	"strings"
)

type ExtractedURL struct {
	URL      string
	Label    *string
	RawMatch string
	Start    int
	End      int
}

type URLParts struct {
	Hostname string
	Pathname string
}

var (
	urlTokenRe      = regexp.MustCompile(`(?i)\[((?:[^\[\]\n]|\[[^\[\]\n]*\])+)\]\(<(https?://[^\s<>]+)>(?:\s+"[^"\n]*"|\s+'[^'\n]*')?\)|\[((?:[^\[\]\n]|\[[^\[\]\n]*\])+)\]\((https?://(?:[^\s<>()]+|\([^\s<>()]*\))+)(?:\s+"[^"\n]*"|\s+'[^'\n]*')?\)|<(https?://[^\s<>]+)>|(https?://[^\s<>]+)`)
	httpPrefixRe    = regexp.MustCompile(`(?i)^https?://`)
	fallbackHostRe  = regexp.MustCompile(`(?i)^https?://(?:www\.)?([^/?#\s]+)`)
	fallbackPathRe  = regexp.MustCompile(`(?i)^https?://[^/?#\s]+(/[^?#\s]*)?`)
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
	"youtube.com":                 {},
	"youtu.be":                    {},
	"music.youtube.com":           {},
	"soundcloud.com":              {},
	"vgmdb.net":                   {},
	"vocadb.net":                  {},
	"discogs.com":                 {},
	"bandcamp.com":                {},
	"booth.pm":                    {},
	"nicovideo.jp":                {},
	"spotify.com":                 {},
	"open.spotify.com":            {},
	"music.apple.com":             {},
	"itunes.apple.com":            {},
	"store.steampowered.com":      {},
	"x.com":                       {},
	"twitter.com":                 {},
	"ototoy.jp":                   {},
	"mora.jp":                     {},
	"amazon.co.jp":                {},
	"amazon.com":                  {},
	"cdjapan.co.jp":               {},
	"melonbooks.co.jp":            {},
	"dlsite.com":                  {},
	"thwiki.cc":                   {},
	"en.touhouwiki.net":           {},
	"web.archive.org":             {},
	"discord.com":                 {},
	"discord.gg":                  {},
	"linkco.re":                   {},
	"diverse.direct":              {},
	"konamistyle.jp":              {},
	"store.universal-music.co.jp": {},
	"animategames.jp":             {},
}

var pairedMarkdownDelims = []string{"***", "**", "__", "~~", "||", "*", "_", "`"}

func stripPairedMarkdown(s string) string {
	for {
		trimmed := strings.TrimSpace(s)
		changed := trimmed != s
		s = trimmed
		for _, delim := range pairedMarkdownDelims {
			if len(s) > 2*len(delim) && strings.HasPrefix(s, delim) && strings.HasSuffix(s, delim) {
				s = s[len(delim) : len(s)-len(delim)]
				changed = true
				break
			}
		}
		if !changed {
			return s
		}
	}
}

func trimBareURL(rawURL string) string {
	u := strings.TrimRight(strings.TrimSpace(rawURL), ".,;!?")
	for strings.HasSuffix(u, ")") && strings.Count(u, ")") > strings.Count(u, "(") {
		u = u[:len(u)-1]
	}
	return u
}

func ExtractURLsWithContext(line string) []ExtractedURL {
	locs := urlTokenRe.FindAllStringSubmatchIndex(line, -1)
	if len(locs) == 0 {
		return nil
	}
	results := make([]ExtractedURL, 0, len(locs))
	for _, loc := range locs {
		var rawLabel string
		switch {
		case loc[2] >= 0:
			rawLabel = line[loc[2]:loc[3]]
		case loc[6] >= 0:
			rawLabel = line[loc[6]:loc[7]]
		}

		var label *string
		if lbl := stripPairedMarkdown(rawLabel); lbl != "" {
			label = new(lbl)
		}

		var u string
		switch {
		case loc[4] >= 0:
			u = strings.TrimSpace(line[loc[4]:loc[5]])
		case loc[8] >= 0:
			u = strings.TrimSpace(line[loc[8]:loc[9]])
		case loc[10] >= 0:
			u = strings.TrimSpace(line[loc[10]:loc[11]])
		case loc[12] >= 0:
			u = trimBareURL(line[loc[12]:loc[13]])
		}
		if !httpPrefixRe.MatchString(u) {
			continue
		}
		results = append(results, ExtractedURL{
			URL:      u,
			Label:    label,
			RawMatch: line[loc[0]:loc[1]],
			Start:    loc[0],
			End:      loc[1],
		})
	}
	return results
}

func ParseURLParts(rawURL string) URLParts {
	if parsed, err := url.Parse(rawURL); err == nil && parsed.Host != "" {
		host := strings.TrimPrefix(strings.ToLower(parsed.Hostname()), "www.")
		path := cmp.Or(strings.ToLower(parsed.EscapedPath()), "/")
		return URLParts{Hostname: host, Pathname: path}
	}
	var host string
	if m := fallbackHostRe.FindStringSubmatch(rawURL); len(m) > 1 {
		host = strings.ToLower(m[1])
	}
	path := "/"
	if m := fallbackPathRe.FindStringSubmatch(rawURL); len(m) > 1 && m[1] != "" {
		path = strings.ToLower(m[1])
	}
	return URLParts{Hostname: host, Pathname: path}
}

func Hostname(rawURL string) string {
	return ParseURLParts(rawURL).Hostname
}

func (p URLParts) IsDownloadHost() bool {
	host := p.Hostname
	if host == "" {
		return false
	}
	if _, ok := downloadExactHosts[host]; ok {
		return true
	}
	if slices.ContainsFunc(downloadHostSuffixes, func(suffix string) bool {
		return strings.HasSuffix(host, suffix)
	}) {
		return true
	}
	if specialDLHostRe.MatchString(host) {
		return true
	}
	if (host == "vk.com" || host == "vk.ru") && vkDocOrShareRe.MatchString(p.Pathname) {
		return true
	}
	return host == "archive.org" && strings.HasPrefix(p.Pathname, "/download/")
}

func (p URLParts) IsInfoOnlyHost() bool {
	host := p.Hostname
	if host == "" {
		return false
	}
	if _, ok := infoExactHosts[host]; ok {
		return true
	}
	return strings.HasSuffix(host, ".bandcamp.com") || strings.HasSuffix(host, ".booth.pm")
}

func IsDownloadHost(rawURL string) bool {
	return ParseURLParts(rawURL).IsDownloadHost()
}

func IsInfoOnlyHost(rawURL string) bool {
	return ParseURLParts(rawURL).IsInfoOnlyHost()
}
