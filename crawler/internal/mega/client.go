package mega

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math/rand/v2"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/work"
)

const (
	defaultGateway    = "https://g.api.mega.co.nz/"
	maxEAgainRetry    = 4
	maxRespBytes      = 16 << 20 // 16 MiB for huge MEGA folders
	maxErrorRespBytes = 64 << 10 // 64 KiB for error/hashcash responses
	userAgent         = "dcidxr-crawler-go/1.0"
)

// ErrHashcash indicates MEGA responded with an unsupported X-Hashcash challenge.
var ErrHashcash = errors.New("mega: X-Hashcash challenge not supported")

// ErrBadKey indicates the MEGA URL decryption key is invalid or failed to decrypt node attributes.
var ErrBadKey = errors.New("mega: invalid or mismatched decryption key")

// ErrNodeNotFound indicates a referenced child node was not found inside the public folder.
var ErrNodeNotFound = errors.New("mega: node (file or folder) not found in folder")

// ErrEmptyFolder indicates a public MEGA folder contains no files.
var ErrEmptyFolder = errors.New("mega: folder contains no files")

// APIError represents a negative numeric error code returned by MEGA's API.
type APIError struct {
	Code    int
	Message string
}

func (e *APIError) Error() string {
	return e.Message
}

// HTTPError represents a non-2xx HTTP status code from MEGA.
type HTTPError struct {
	StatusCode int
	RetryAfter time.Duration
}

func (e *HTTPError) Error() string {
	return fmt.Sprintf("mega: HTTP error %d", e.StatusCode)
}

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

type fileRequest struct {
	Action string `json:"a"`
	Public string `json:"p"`
}

type folderRequest struct {
	Action string `json:"a"`
	C      int    `json:"c"`
	CA     int    `json:"ca"`
	R      int    `json:"r"`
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
	gateway   string
	counterID atomic.Int64
}

func NewClient() *Client {
	return NewClientWithGateway(work.NewHTTPClient(30*time.Second, 128, 64), defaultGateway)
}

// NewClientWithGateway constructs a Client using a custom HTTP client and MEGA API gateway URL.
func NewClientWithGateway(httpClient *http.Client, gateway string) *Client {
	if httpClient == nil {
		httpClient = work.NewHTTPClient(30*time.Second, 128, 64)
	}
	if gateway == "" {
		gateway = defaultGateway
	}
	if !strings.HasSuffix(gateway, "/") {
		gateway += "/"
	}
	c := &Client{
		http:    httpClient,
		gateway: gateway,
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

		req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.gateway+"cs?"+q.Encode(), bytes.NewReader(bodyBytes))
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
		retryAfterRaw := resp.Header.Get("Retry-After")

		if hashcash != "" {
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, maxErrorRespBytes))
			resp.Body.Close()
			return nil, ErrHashcash
		}
		if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, maxErrorRespBytes))
			resp.Body.Close()
			var retryAfter time.Duration
			if d, ok := work.ParseRetryAfterHeader(retryAfterRaw); ok && d > 0 {
				retryAfter = d
			}
			return nil, &HTTPError{StatusCode: resp.StatusCode, RetryAfter: retryAfter}
		}

		respBody, readErr := io.ReadAll(io.LimitReader(resp.Body, maxRespBytes+1))
		resp.Body.Close()
		if readErr != nil {
			return nil, readErr
		}
		if len(respBody) > maxRespBytes {
			return nil, fmt.Errorf("mega: response exceeds %d byte limit", maxRespBytes)
		}

		trimmed := bytes.TrimSpace(respBody)
		if len(trimmed) == 0 {
			return nil, errors.New("mega: empty response")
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
				if err := work.Sleep(ctx, delay); err != nil {
					return nil, err
				}
				continue
			}
			msg := megaErrors[-errCode]
			if msg == "" {
				msg = fmt.Sprintf("MEGA API error (%d)", errCode)
			}
			return nil, &APIError{Code: errCode, Message: msg}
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

func decryptNodeNameWithBlock(folderBlock cipher.Block, rawKeys, rawAttr string) (string, bool) {
	if rawKeys == "" {
		return "", false
	}
	for alt := range strings.SplitSeq(rawKeys, "/") {
		encodedKey := alt
		if idx := strings.LastIndexByte(alt, ':'); idx >= 0 {
			encodedKey = alt[idx+1:]
		}
		nodeKey, err := DecodeBase64(encodedKey)
		if err != nil || len(nodeKey) > 32 {
			continue
		}
		if err := decryptECBBlock(folderBlock, nodeKey); err != nil {
			continue
		}
		if name, ok := decryptNodeAttributes(nodeKey, rawAttr); ok {
			return name, true
		}
	}
	return "", false
}

func decryptNodeName(folderAESKey []byte, rawKeys, rawAttr string) (string, bool) {
	if len(folderAESKey) != 16 {
		return "", false
	}
	block, err := aes.NewCipher(folderAESKey)
	if err != nil {
		return "", false
	}
	return decryptNodeNameWithBlock(block, rawKeys, rawAttr)
}

func parsePublicLink(rawLink string) (ParsedURL, []byte, error) {
	parsed, err := ParseURL(rawLink)
	if err != nil {
		return ParsedURL{}, nil, err
	}
	rootKey, err := DecodeBase64(parsed.Key)
	if err != nil {
		return ParsedURL{}, nil, fmt.Errorf("%w: %w", ErrBadKey, err)
	}
	return parsed, rootKey, nil
}

func (c *Client) fetchFileResponse(ctx context.Context, downloadID string) (fileResponse, error) {
	rawResp, err := c.apiRequest(ctx, fileRequest{
		Action: "g",
		Public: downloadID,
	}, nil)
	if err != nil {
		return fileResponse{}, err
	}
	var fr fileResponse
	if err := json.Unmarshal(rawResp, &fr); err != nil {
		return fileResponse{}, err
	}
	return fr, nil
}

func (c *Client) fetchFolderResponse(ctx context.Context, downloadID string) (folderResponse, *apiNode, error) {
	rawResp, err := c.apiRequest(ctx, folderRequest{
		Action: "f",
		C:      1,
		CA:     1,
		R:      1,
	}, map[string]string{
		"n": downloadID,
	})
	if err != nil {
		return folderResponse{}, nil, err
	}
	var fr folderResponse
	if err := json.Unmarshal(rawResp, &fr); err != nil {
		return folderResponse{}, nil, err
	}
	if len(fr.F) == 0 {
		return folderResponse{}, nil, errors.New("mega: empty folder response")
	}
	rootFolder := findRootFolderNode(fr.F)
	if rootFolder == nil {
		return folderResponse{}, nil, errors.New("mega: root folder node not found in response")
	}
	return fr, rootFolder, nil
}

func (c *Client) LoadPublicNode(ctx context.Context, rawLink string) (*Node, error) {
	parsed, rootKey, err := parsePublicLink(rawLink)
	if err != nil {
		return nil, err
	}

	if !parsed.Directory {
		fr, err := c.fetchFileResponse(ctx, parsed.DownloadID)
		if err != nil {
			return nil, err
		}
		name, ok := decryptNodeAttributes(rootKey, fr.AT)
		if !ok {
			return nil, ErrBadKey
		}
		return &Node{
			DownloadID: [2]string{"", parsed.DownloadID},
			Name:       name,
			Size:       fr.S,
			Directory:  false,
		}, nil
	}

	fr, rootFolder, err := c.fetchFolderResponse(ctx, parsed.DownloadID)
	if err != nil {
		return nil, err
	}

	if len(rootKey) < 16 {
		return nil, fmt.Errorf("%w: invalid folder key length", ErrBadKey)
	}
	folderBlock, err := aes.NewCipher(rootKey[:16])
	if err != nil {
		return nil, err
	}

	rootName, ok := decryptNodeNameWithBlock(folderBlock, rootFolder.K, rootFolder.A)
	if !ok {
		return nil, ErrBadKey
	}

	rootNode := &Node{
		Handle:     rootFolder.H,
		DownloadID: [2]string{"", parsed.DownloadID},
		Name:       rootName,
		Size:       rootFolder.S,
		Directory:  true,
	}

	nodesByHandle := make(map[string]*Node, len(fr.F))
	nodesByHandle[rootFolder.H] = rootNode

	for i := range fr.F {
		f := &fr.F[i]
		if f == rootFolder {
			continue
		}
		name, ok := decryptNodeNameWithBlock(folderBlock, f.K, f.A)
		if !ok {
			slog.Debug("mega: failed to decrypt child node name", "folderId", parsed.DownloadID, "handle", f.H)
		}
		nodesByHandle[f.H] = &Node{
			Handle:     f.H,
			DownloadID: [2]string{parsed.DownloadID, f.H},
			Name:       name,
			Size:       f.S,
			Directory:  f.T != 0,
		}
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
			return nil, ErrNodeNotFound
		}
		return target, nil
	}

	return rootNode, nil
}

func findRootFolderNode(nodes []apiNode) *apiNode {
	for i := range nodes {
		n := &nodes[i]
		if n.K == "" {
			continue
		}
		for part := range strings.SplitSeq(n.K, "/") {
			if handle, _, ok := strings.Cut(part, ":"); ok && handle == n.H {
				return n
			}
		}
	}
	return nil
}

func folderHasFile(nodes []apiNode, rootHandle string) bool {
	children := make(map[string][]int)
	for i := range nodes {
		if nodes[i].H == rootHandle {
			continue
		}
		children[nodes[i].P] = append(children[nodes[i].P], i)
	}

	stack := []string{rootHandle}
	visited := map[string]struct{}{rootHandle: {}}
	for len(stack) > 0 {
		cur := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		for _, idx := range children[cur] {
			child := &nodes[idx]
			if child.T == 0 {
				return true
			}
			if _, seen := visited[child.H]; seen {
				continue
			}
			visited[child.H] = struct{}{}
			stack = append(stack, child.H)
		}
	}
	return false
}

// CheckPublicLink verifies that a public MEGA file or folder link exists, its root
// attributes decrypt with the URL key, and any target folder contains at least one file,
// without constructing or decrypting full folder trees.
func (c *Client) CheckPublicLink(ctx context.Context, rawLink string) error {
	parsed, rootKey, err := parsePublicLink(rawLink)
	if err != nil {
		return err
	}

	if !parsed.Directory {
		fr, err := c.fetchFileResponse(ctx, parsed.DownloadID)
		if err != nil {
			return err
		}
		if _, ok := decryptNodeAttributes(rootKey, fr.AT); !ok {
			return ErrBadKey
		}
		return nil
	}

	fr, rootFolder, err := c.fetchFolderResponse(ctx, parsed.DownloadID)
	if err != nil {
		return err
	}

	if len(rootKey) < 16 {
		return fmt.Errorf("%w: invalid folder key length", ErrBadKey)
	}
	if _, ok := decryptNodeName(rootKey[:16], rootFolder.K, rootFolder.A); !ok {
		return ErrBadKey
	}

	if parsed.LoadedFile != "" {
		var target *apiNode
		for i := range fr.F {
			if fr.F[i].H == parsed.LoadedFile {
				target = &fr.F[i]
				break
			}
		}
		if target == nil {
			return ErrNodeNotFound
		}
		if target.T != 0 && !folderHasFile(fr.F, target.H) {
			return ErrEmptyFolder
		}
		return nil
	}

	if !folderHasFile(fr.F, rootFolder.H) {
		return ErrEmptyFolder
	}

	return nil
}
