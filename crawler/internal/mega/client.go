package mega

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
)

const (
	defaultGateway = "https://g.api.mega.co.nz/"
	maxEAgainRetry = 4
	userAgent      = "dcidxr-crawler-go/1.0"
)

var megaErrors = map[int]string{
	1:   "EINTERNAL (-1): Internal error",
	2:   "EARGS (-2): Invalid arguments",
	3:   "EAGAIN (-3): Temporary congestion or server malfunction",
	4:   "ERATELIMIT (-4): Rate limit exceeded",
	5:   "EFAILED (-5): Operation failed",
	6:   "ETOOMANY (-6): Too many concurrent IP addresses",
	7:   "ERANGE (-7): Out of range",
	8:   "EEXPIRED (-8): Expired",
	9:   "ENOENT (-9): Object not found",
	10:  "ECIRCULAR (-10): Circular linkage",
	11:  "EACCESS (-11): Access violation",
	12:  "EEXIST (-12): Already exists",
	13:  "EINCOMPLETE (-13): Incomplete resource",
	14:  "EKEY (-14): Decryption failed",
	15:  "ESID (-15): Invalid or expired user session",
	16:  "EBLOCKED (-16): User blocked",
	17:  "EOVERQUOTA (-17): Request over quota",
	18:  "ETEMPUNAVAIL (-18): Resource temporarily unavailable",
	19:  "ETOOMANYCONNECTIONS (-19)",
	24:  "EGOINGOVERQUOTA (-24)",
	25:  "EROLLEDBACK (-25)",
	26:  "EMFAREQUIRED (-26)",
	400: "ETOOERR (-400)",
	401: "ESHAREROVERQUOTA (-401)",
}

type Node struct {
	Handle     string
	DownloadID [2]string // [folderID, nodeID] for folder children, or ["", downloadID]
	Name       string
	Size       int64
	Directory  bool
	Children   []*Node
}

type apiNode struct {
	H string `json:"h"`
	P string `json:"p"`
	T int    `json:"t"`
	S int64  `json:"s"`
	A string `json:"a"`
	K string `json:"k"`
}

type folderResponse struct {
	F []apiNode `json:"f"`
}

type fileResponse struct {
	S  int64  `json:"s"`
	AT string `json:"at"`
}

type Client struct {
	http      *http.Client
	counterID atomic.Int64
}

func NewClient() *Client {
	c := &Client{
		http: &http.Client{
			Timeout: 30 * time.Second,
			Transport: &http.Transport{
				MaxIdleConns:        128,
				MaxIdleConnsPerHost: 64,
				IdleConnTimeout:     90 * time.Second,
				ForceAttemptHTTP2:   true,
			},
		},
	}
	c.counterID.Store(rand.Int64N(10_000_000_000))
	return c
}

func (c *Client) apiRequest(ctx context.Context, payload any, qs map[string]string) ([]byte, error) {
	bodyBytes, err := json.Marshal([]any{payload})
	if err != nil {
		return nil, err
	}

	for retryNo := 0; ; retryNo++ {
		id := c.counterID.Add(1)
		q := url.Values{}
		q.Set("id", strconv.FormatInt(id, 10))
		for k, v := range qs {
			q.Set(k, v)
		}

		req, err := http.NewRequestWithContext(ctx, http.MethodPost, defaultGateway+"cs?"+q.Encode(), bytes.NewReader(bodyBytes))
		if err != nil {
			return nil, err
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("User-Agent", userAgent)

		resp, err := c.http.Do(req)
		if err != nil {
			return nil, err
		}

		hashcash := resp.Header.Get("X-Hashcash")
		respBody, readErr := io.ReadAll(resp.Body)
		resp.Body.Close()

		if hashcash != "" {
			return nil, errors.New("MEGA requested X-Hashcash challenge (not supported in native client)")
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return nil, fmt.Errorf("MEGA HTTP error %d", resp.StatusCode)
		}
		if readErr != nil {
			return nil, readErr
		}

		trimmed := bytes.TrimSpace(respBody)
		if len(trimmed) == 0 {
			return nil, errors.New("empty response from MEGA")
		}

		// Unwrap single-element JSON array if present
		var arr []json.RawMessage
		if trimmed[0] == '[' && json.Unmarshal(trimmed, &arr) == nil && len(arr) > 0 {
			trimmed = bytes.TrimSpace(arr[0])
		}

		var errCode int
		if json.Unmarshal(trimmed, &errCode) == nil && errCode < 0 {
			if errCode == -3 && retryNo < maxEAgainRetry {
				delay := time.Duration(1<<(retryNo+1)) * time.Second
				timer := time.NewTimer(delay)
				select {
				case <-ctx.Done():
					timer.Stop()
					return nil, ctx.Err()
				case <-timer.C:
				}
				continue
			}
			if msg, ok := megaErrors[-errCode]; ok {
				return nil, errors.New(msg)
			}
			return nil, fmt.Errorf("MEGA API error (%d)", errCode)
		}

		return trimmed, nil
	}
}

func decryptNodeAttributes(rawKey []byte, rawAttr string) (string, bool) {
	if len(rawKey) == 0 || rawAttr == "" {
		return "", false
	}
	cipherKey, err := unmergeKeyMac(rawKey)
	if err != nil {
		return "", false
	}
	buf, err := DecodeBase64(rawAttr)
	if err != nil {
		return "", false
	}
	if err := decryptCBC(cipherKey, buf); err != nil {
		return "", false
	}
	return unpackAttributes(buf)
}

func (c *Client) LoadPublicNode(ctx context.Context, rawLink string) (*Node, error) {
	parsed, err := ParseURL(rawLink)
	if err != nil {
		return nil, err
	}

	rootKey, err := DecodeBase64(parsed.Key)
	if err != nil {
		return nil, fmt.Errorf("invalid MEGA key: %w", err)
	}

	if !parsed.Directory {
		rawResp, err := c.apiRequest(ctx, map[string]any{
			"a": "g",
			"p": parsed.DownloadID,
		}, nil)
		if err != nil {
			return nil, err
		}
		var fr fileResponse
		if err := json.Unmarshal(rawResp, &fr); err != nil {
			return nil, err
		}
		name, ok := decryptNodeAttributes(rootKey, fr.AT)
		if !ok {
			return nil, errors.New("attributes could not be decrypted with provided key")
		}
		return &Node{
			DownloadID: [2]string{"", parsed.DownloadID},
			Name:       name,
			Size:       fr.S,
			Directory:  false,
		}, nil
	}

	rawResp, err := c.apiRequest(ctx, map[string]any{
		"a":  "f",
		"c":  1,
		"ca": 1,
		"r":  1,
	}, map[string]string{
		"n": parsed.DownloadID,
	})
	if err != nil {
		return nil, err
	}

	var fr folderResponse
	if err := json.Unmarshal(rawResp, &fr); err != nil {
		return nil, err
	}
	if len(fr.F) == 0 {
		return nil, errors.New("empty folder response from MEGA")
	}

	var rootFolder *apiNode
	for i := range fr.F {
		n := &fr.F[i]
		if n.K == "" {
			continue
		}
		for _, part := range strings.Split(n.K, "/") {
			colon := strings.IndexByte(part, ':')
			if colon > 0 && part[:colon] == n.H {
				rootFolder = n
				break
			}
		}
		if rootFolder != nil {
			break
		}
	}
	if rootFolder == nil {
		return nil, errors.New("root folder node not found in MEGA response")
	}

	if len(rootKey) < 16 {
		return nil, errors.New("invalid folder key length")
	}
	folderAESKey := rootKey[:16]

	rootNode := &Node{
		Handle:     rootFolder.H,
		DownloadID: [2]string{"", parsed.DownloadID},
		Size:       rootFolder.S,
		Directory:  true,
	}

	nodesByHandle := make(map[string]*Node, len(fr.F))
	nodesByHandle[rootFolder.H] = rootNode

	// Decrypt root folder attributes
	rootDecrypted := false
	for _, alt := range strings.Split(rootFolder.K, "/") {
		parts := strings.Split(alt, ":")
		nodeKey, err := DecodeBase64(parts[len(parts)-1])
		if err != nil || len(nodeKey) > 32 {
			continue
		}
		if err := decryptECB(folderAESKey, nodeKey); err != nil {
			continue
		}
		if name, ok := decryptNodeAttributes(nodeKey, rootFolder.A); ok {
			rootNode.Name = name
			rootDecrypted = true
			break
		}
	}
	if !rootDecrypted {
		return nil, errors.New("attributes could not be decrypted with provided key")
	}

	// Build child nodes
	for i := range fr.F {
		f := &fr.F[i]
		if f == rootFolder {
			continue
		}
		node := &Node{
			Handle:     f.H,
			DownloadID: [2]string{parsed.DownloadID, f.H},
			Size:       f.S,
			Directory:  f.T != 0,
		}
		if f.K != "" {
			for _, alt := range strings.Split(f.K, "/") {
				parts := strings.Split(alt, ":")
				nodeKey, err := DecodeBase64(parts[len(parts)-1])
				if err != nil || len(nodeKey) > 32 {
					continue
				}
				if err := decryptECB(folderAESKey, nodeKey); err != nil {
					continue
				}
				if name, ok := decryptNodeAttributes(nodeKey, f.A); ok {
					node.Name = name
					break
				}
			}
		}
		nodesByHandle[f.H] = node
	}

	// Link parent-child hierarchy
	for i := range fr.F {
		f := &fr.F[i]
		if f == rootFolder {
			continue
		}
		if parent, ok := nodesByHandle[f.P]; ok {
			if child, ok := nodesByHandle[f.H]; ok {
				parent.Children = append(parent.Children, child)
			}
		}
	}

	if parsed.LoadedFile != "" {
		target, ok := nodesByHandle[parsed.LoadedFile]
		if !ok {
			return nil, errors.New("node (file or folder) not found in folder")
		}
		return target, nil
	}

	return rootNode, nil
}
